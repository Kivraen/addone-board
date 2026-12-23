begin;

-- R2 (board identity), Phase A: claim with identity proof, session binding,
-- the old-board rules, registration of self-built boards and their limits.
-- Design sections 3.1, 3.2, 3.3, 3.9 ("During a claim"), 3.11, 4 and 5.
--
--   * redeem_device_claim_internal: every rule, one place. Returns jsonb
--     {status, reason, message, session_id}; never raises for a refusal.
--   * redeem_device_claim_with_identity: new device RPC, answers
--     {status, reason, message}. Raises only for malformed input.
--   * redeem_device_onboarding_claim: same signature and answer shape as
--     before (shipped firmware), now runs the internal function.
--   * bind_device_onboarding_session: the setup client records the board ID
--     it read from the board.
--
-- Order of checks (3.11): find the session by claim token in any status; the
-- idempotent repeat; expiry; everything else.
--
-- Session consumption (3.11): the new RPC marks the session failed only when
-- the caller proved it is the board: a valid proof under the board's stored
-- key, a valid proof under the key a new AK_ ID is the fingerprint of, or (an
-- old AO_ board with no identity) the board's current stored credential. The
-- old RPC consumes only for an old-board rule outcome on an AO_ board with no
-- identity. Every other refusal changes nothing and writes no event, so a
-- bystander who has the claim token cannot use the session up.
--
-- On top of that (review S1), any refusal consumes the session only when the
-- session is bound to this board ID, or its account owns the board or is its
-- reclaim account; a recovery session only for the board it names.
--
-- Known and accepted (review N4): the shipped app (v1.0.2) does not bind
-- sessions, so when such an unbound session is refused for a board someone
-- else owns, it shows no message; it waits until the session expires.

-- ---------------------------------------------------------------------------
-- Answer texts
-- ---------------------------------------------------------------------------

create or replace function public.device_claim_answer_message(p_reason text)
returns text
language sql
immutable
security definer
set search_path = public
as $$
  select case p_reason
    when 'claimed' then 'The board is set up.'
    when 'session_not_bound' then 'Waiting for the app to confirm which board is being set up.'
    when 'identity_key_required' then 'The board has to send its identity key.'
    when 'identity_proof_invalid' then 'The board could not prove its identity.'
    when 'identity_key_mismatch' then 'This board''s identity key does not match the one on record.'
    when 'session_bound_to_other_board' then 'This setup session is for a different board.'
    when 'owned_by_other_account' then 'This board belongs to another account. The owner can remove it in the app, or you can wipe the board to start fresh.'
    when 'not_registered' then 'This board is not registered.'
    when 'legacy_claim_closed' then 'This board needs current firmware. Wipe it to start fresh.'
    when 'registration_closed' then 'New boards cannot be added right now.'
    when 'registration_limit' then 'Too many new boards are being added right now. Try again tomorrow.'
    when 'account_registration_limit' then 'This account has added the maximum number of new boards for now.'
    when 'claim_limit' then 'This account has set up boards too many times today. Try again tomorrow.'
    when 'identity_revoked' then 'This board can no longer be set up. Contact support.'
    when 'firmware_too_old' then 'This board needs a firmware update before it can be set up.'
    when 'session_expired' then 'The setup session expired. Start setup again in the app.'
    when 'session_invalid' then 'The setup session is invalid or already used.'
    else 'The board could not be set up.'
  end;
$$;

revoke all on function public.device_claim_answer_message(text) from public, anon, authenticated, service_role;

-- A refusal. Marks the session failed (with the message) only when
-- p_consume; otherwise nothing changes.
create or replace function public.device_claim_refusal(
  p_session_id uuid,
  p_status text,
  p_reason text,
  p_consume boolean,
  p_message text default null,
  p_extra jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  answer_message text := coalesce(p_message, public.device_claim_answer_message(p_reason));
begin
  if p_consume and p_session_id is not null then
    update public.device_onboarding_sessions sessions
    set
      status = 'failed',
      last_error = answer_message
    where sessions.id = p_session_id
      and sessions.status in ('awaiting_ap', 'awaiting_cloud');
  end if;

  return jsonb_build_object(
    'status', p_status,
    'reason', p_reason,
    'message', answer_message,
    'session_id', p_session_id
  ) || coalesce(p_extra, '{}'::jsonb);
end;
$$;

revoke all on function public.device_claim_refusal(uuid, text, text, boolean, text, jsonb) from public, anon, authenticated, service_role;

-- A firmware version below identity_min_firmware_version. A version that
-- cannot be read counts as lower. No floor set: never below.
create or replace function public.firmware_version_below_identity_floor(p_firmware_version text)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  floor_version text := (public.device_identity_current_settings()).identity_min_firmware_version;
  comparison integer;
begin
  if nullif(trim(coalesce(floor_version, '')), '') is null then
    return false;
  end if;

  comparison := public.compare_firmware_versions(p_firmware_version, floor_version);
  return comparison is null or comparison < 0;
end;
$$;

revoke all on function public.firmware_version_below_identity_floor(text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- redeem_device_claim_internal
-- ---------------------------------------------------------------------------

create or replace function public.redeem_device_claim_internal(
  p_via_identity boolean,
  p_claim_token text,
  p_hardware_uid text,
  p_device_auth_token text,
  p_reset_epoch bigint,
  p_identity_alg text,
  p_identity_key text,
  p_identity_proof text,
  p_hardware_profile text,
  p_firmware_version text,
  p_name text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.device_identity_settings := public.device_identity_current_settings();
  current_session public.device_onboarding_sessions;
  target_device public.devices;
  claimed_device public.devices;
  target_identity public.device_identities;
  device_found boolean := false;
  identity_found boolean := false;
  uid text := p_hardware_uid;
  uid_is_fingerprint boolean := public.device_identity_uid_is_fingerprint_form(p_hardware_uid);
  reset_epoch bigint := greatest(coalesce(p_reset_epoch, 0), 0);
  supplied_token_hash text;
  stored_token_hash text;
  supplied_key bytea := public.device_identity_key_from_hex(p_identity_key);
  owner_user_id uuid;
  claimant uuid;
  proof_ok boolean := false;
  caller_is_board boolean := false;
  -- A refusal may use up the session only when the session is bound to
  -- this board, or the session's account owns the board or may reclaim it.
  -- Otherwise anyone holding a sniffed claim token could burn a stranger's
  -- open session by sending a refusal-provoking claim.
  may_consume boolean := false;
  registering boolean := false;
  enrol_supplied_key boolean := false;
  replace_stored_key boolean := false;
  should_store_token boolean := false;
  becomes_new_owner boolean := false;
  claimant_created_at timestamptz;
  global_count integer;
  claim_error text;
  debug_extra jsonb := '{}'::jsonb;
begin
  if p_device_auth_token is not null then
    supplied_token_hash := public.hash_claim_token(p_device_auth_token);
  end if;

  -- (1) The session, in any status.
  select *
  into current_session
  from public.device_onboarding_sessions sessions
  where sessions.claim_token_hash = public.hash_claim_token(p_claim_token)
  for update;

  if not found then
    return public.device_claim_refusal(null, 'expired', 'session_invalid', false);
  end if;

  claimant := current_session.user_id;

  if uid is not null then
    select *
    into target_device
    from public.devices devices
    where devices.hardware_uid = uid
    for update;
    device_found := found;
  end if;

  if device_found then
    select *
    into target_identity
    from public.device_identities identities
    where identities.device_id = target_device.id
    for update;
    identity_found := found;

    stored_token_hash := public.device_auth_token_hash_for(target_device.id);

    select memberships.user_id
    into owner_user_id
    from public.device_memberships memberships
    where memberships.device_id = target_device.id
      and memberships.role = 'owner'
      and memberships.status = 'approved'
    limit 1;
  end if;

  may_consume := (current_session.bound_hardware_uid is not null and current_session.bound_hardware_uid = uid)
    or (device_found and (owner_user_id = claimant or target_device.reclaim_user_id = claimant));

  -- A recovery session belongs to the one board it names: naming another
  -- board the same account owns must not fail it.
  if current_session.flow_kind = 'recovery'
     and current_session.expected_device_id is not null
     and not (device_found and target_device.id = current_session.expected_device_id) then
    may_consume := false;
  end if;

  -- (2) Idempotent repeat: answered even after the session's expiry time,
  -- and nothing changes.
  if current_session.status = 'claimed'
     and device_found
     and current_session.device_id = target_device.id
     and supplied_token_hash is not null
     and stored_token_hash = supplied_token_hash then
    -- The old RPC carries no proof, so it is answered only for a board that
    -- has no identity (as its first claim was); otherwise it falls through
    -- to the refusals below.
    if not p_via_identity and not identity_found and not uid_is_fingerprint then
      return jsonb_build_object('status', 'claimed', 'reason', null,
        'message', public.device_claim_answer_message('claimed'), 'session_id', current_session.id);
    end if;

    if not p_via_identity then
      proof_ok := false;
    elsif identity_found then
      proof_ok := public.device_claim_proof_is_valid(target_identity.proof_key, uid, p_claim_token, p_device_auth_token, reset_epoch, p_identity_proof);
    elsif supplied_key is not null then
      proof_ok := public.device_claim_proof_is_valid(supplied_key, uid, p_claim_token, p_device_auth_token, reset_epoch, p_identity_proof);
    end if;

    if proof_ok then
      return jsonb_build_object('status', 'claimed', 'reason', null,
        'message', public.device_claim_answer_message('claimed'), 'session_id', current_session.id);
    end if;
  end if;

  -- (3) Expiry. A session that is no longer open is never reopened.
  if current_session.status not in ('awaiting_ap', 'awaiting_cloud') then
    return public.device_claim_refusal(current_session.id, 'expired', 'session_invalid', false);
  end if;

  if current_session.expires_at <= now() then
    update public.device_onboarding_sessions sessions
    set
      status = 'expired',
      last_error = coalesce(sessions.last_error, 'Session expired before the claim was redeemed.')
    where sessions.id = current_session.id;

    return public.device_claim_refusal(current_session.id, 'expired', 'session_expired', false);
  end if;

  -- (4) Everything else.

  -- A recovery session works only on the board it names. Treated as a
  -- binding: the new RPC leaves the session alone. The old RPC keeps R1's
  -- behaviour (the session fails) only for an AO_ board with no identity.
  if current_session.flow_kind = 'recovery'
     and current_session.expected_device_id is not null
     and (not device_found or target_device.id <> current_session.expected_device_id) then
    return public.device_claim_refusal(
      current_session.id,
      'rejected',
      'session_bound_to_other_board',
      (not p_via_identity) and device_found and not identity_found and not uid_is_fingerprint and may_consume,
      case when not p_via_identity then 'Recovery only works on the current device. Use onboarding for replacement hardware.' end
    );
  end if;

  if current_session.bound_hardware_uid is not null
     and current_session.bound_hardware_uid is distinct from uid then
    return public.device_claim_refusal(current_session.id, 'rejected', 'session_bound_to_other_board', false);
  end if;

  if not p_via_identity then
    -- ---------------------------------------------------------------
    -- Old RPC: only AO_ boards that have no identity (section 5).
    -- ---------------------------------------------------------------
    if not device_found then
      return public.device_claim_refusal(current_session.id, 'failed', 'not_registered', false);
    end if;

    if uid_is_fingerprint or identity_found then
      return public.device_claim_refusal(current_session.id, 'rejected', 'identity_proof_invalid', false);
    end if;

    if owner_user_id is not null and owner_user_id <> claimant then
      return public.device_claim_refusal(current_session.id, 'failed', 'owned_by_other_account', may_consume);
    end if;

    if owner_user_id is null
       and target_device.reclaim_user_id is distinct from claimant
       and not settings.legacy_ownerless_claim_enabled then
      return public.device_claim_refusal(current_session.id, 'failed', 'legacy_claim_closed', may_consume);
    end if;

    -- R1's credential rule (20261212100000:1050-1100), unchanged.
    if stored_token_hash is not null and supplied_token_hash is distinct from stored_token_hash then
      if supplied_token_hash is null or owner_user_id is distinct from claimant then
        return public.device_claim_refusal(
          current_session.id,
          'failed',
          case when owner_user_id is not null then 'owned_by_other_account' else 'legacy_claim_closed' end,
          may_consume,
          case
            when owner_user_id is not null then
              'This board is still linked to an earlier setup. Remove it from the account it belongs to, or factory reset it while it is online, then run setup again.'
            when target_device.account_removal_state = 'pending_device_reset' then
              'This board is still being released from its previous account. Connect it to Wi-Fi so it can finish its reset, or try setup again in a few days.'
            else
              'This board was reset while it was offline, so AddOne no longer recognises it. It is not linked to any account. It has to be registered again before it can be set up.'
          end
        );
      end if;

      should_store_token := true;
    elsif stored_token_hash is null and supplied_token_hash is not null then
      should_store_token := true;
    end if;
  else
    -- ---------------------------------------------------------------
    -- New RPC: the identity proof decides who the caller is.
    -- ---------------------------------------------------------------
    if identity_found then
      if supplied_key is not null and supplied_key <> target_identity.proof_key then
        -- Repair of a wrong key on an old board (3.9): the approved owner's
        -- session, the board's current credential, and a valid proof under
        -- the key supplied.
        if target_identity.uid_kind = 'legacy_mac'
           and target_identity.revoked_at is null
           and owner_user_id = claimant
           and stored_token_hash is not null
           and stored_token_hash = supplied_token_hash
           and public.device_claim_proof_is_valid(supplied_key, uid, p_claim_token, p_device_auth_token, reset_epoch, p_identity_proof) then
          replace_stored_key := true;
          proof_ok := true;
        else
          return public.device_claim_refusal(current_session.id, 'rejected', 'identity_key_mismatch', false);
        end if;
      else
        proof_ok := public.device_claim_proof_is_valid(target_identity.proof_key, uid, p_claim_token, p_device_auth_token, reset_epoch, p_identity_proof);
      end if;

      if not proof_ok then
        if settings.debug_proof_echo then
          debug_extra := jsonb_build_object('claim_msg_sha256',
            public.device_claim_message_sha256(uid, p_claim_token, p_device_auth_token, reset_epoch));
        end if;
        return public.device_claim_refusal(current_session.id, 'rejected', 'identity_proof_invalid', false, null, debug_extra);
      end if;

      caller_is_board := true;

      if target_identity.revoked_at is not null then
        return public.device_claim_refusal(current_session.id, 'failed', 'identity_revoked', caller_is_board and may_consume);
      end if;
    elsif device_found then
      -- An existing board with no identity.
      if uid_is_fingerprint then
        return public.device_claim_refusal(current_session.id, 'failed', 'not_registered', false);
      end if;

      if supplied_key is null then
        return public.device_claim_refusal(current_session.id, 'retry', 'identity_key_required', false);
      end if;

      if not public.device_claim_proof_is_valid(supplied_key, uid, p_claim_token, p_device_auth_token, reset_epoch, p_identity_proof) then
        if settings.debug_proof_echo then
          debug_extra := jsonb_build_object('claim_msg_sha256',
            public.device_claim_message_sha256(uid, p_claim_token, p_device_auth_token, reset_epoch));
        end if;
        return public.device_claim_refusal(current_session.id, 'rejected', 'identity_proof_invalid', false, null, debug_extra);
      end if;

      -- The supplied key is not tied to an AO_ ID, so only the board's
      -- current credential shows the caller is the board.
      caller_is_board := stored_token_hash is not null and stored_token_hash = supplied_token_hash;
    else
      -- No device row: only a self-built board can register itself.
      if not uid_is_fingerprint then
        return public.device_claim_refusal(current_session.id, 'failed', 'not_registered', false);
      end if;

      if supplied_key is null then
        return public.device_claim_refusal(current_session.id, 'retry', 'identity_key_required', false);
      end if;

      if public.device_identity_uid_for_key(supplied_key) is distinct from uid
         or not public.device_claim_proof_is_valid(supplied_key, uid, p_claim_token, p_device_auth_token, reset_epoch, p_identity_proof) then
        if settings.debug_proof_echo then
          debug_extra := jsonb_build_object('claim_msg_sha256',
            public.device_claim_message_sha256(uid, p_claim_token, p_device_auth_token, reset_epoch));
        end if;
        return public.device_claim_refusal(current_session.id, 'rejected', 'identity_proof_invalid', false, null, debug_extra);
      end if;

      caller_is_board := true;
      registering := true;
    end if;

    if public.firmware_version_below_identity_floor(p_firmware_version) then
      return public.device_claim_refusal(current_session.id, 'failed', 'firmware_too_old', caller_is_board and may_consume);
    end if;

    if registering then
      if current_session.bound_hardware_uid is null then
        return public.device_claim_refusal(current_session.id, 'retry', 'session_not_bound', false);
      end if;

      if not settings.self_registration_enabled then
        return public.device_claim_refusal(current_session.id, 'failed', 'registration_closed', may_consume);
      end if;

      becomes_new_owner := true;
    else
      if owner_user_id is not null and owner_user_id <> claimant then
        return public.device_claim_refusal(current_session.id, 'failed', 'owned_by_other_account', caller_is_board and may_consume);
      end if;

      if owner_user_id is null then
        becomes_new_owner := true;

        if identity_found then
          -- A new owner of a board with an identity needs a session bound
          -- to it, unless it is the account that removed the board.
          if target_device.reclaim_user_id is distinct from claimant
             and current_session.bound_hardware_uid is null then
            return public.device_claim_refusal(current_session.id, 'retry', 'session_not_bound', false);
          end if;
        else
          if target_device.reclaim_user_id is distinct from claimant
             and not settings.legacy_ownerless_claim_enabled then
            return public.device_claim_refusal(current_session.id, 'failed', 'legacy_claim_closed', caller_is_board and may_consume);
          end if;

          -- R1's credential rule for a board nobody owns.
          if stored_token_hash is not null and stored_token_hash is distinct from supplied_token_hash then
            return public.device_claim_refusal(current_session.id, 'failed', 'legacy_claim_closed', false);
          end if;
        end if;
      elsif not identity_found then
        -- The approved owner's own board, no identity yet. The key is
        -- enrolled in this call (3.9, "During a claim") only when the caller
        -- presents the credential already stored for the board, so it is
        -- provably the board that was already there. A claim that installs a
        -- new credential keeps R1's rule (the owner's session may install
        -- it) but enrols nothing: a sniffed claim token must not let a
        -- stranger pin their own key to the owner's board.
        -- And only once that credential is old enough
        -- (enrolment_min_token_age_hours): a credential that a racing
        -- stranger installed on the owner's session is replaced at the
        -- owner's next setup, long before then. Too new: nothing is
        -- enrolled, the claim itself goes ahead.
        enrol_supplied_key := caller_is_board
          and public.device_auth_token_is_aged_for_enrolment(target_device.id);
      end if;
    end if;

    -- Limits, by account, counting successes only.
    perform pg_advisory_xact_lock(hashtextextended('addone.device-claim.' || claimant::text, 0));

    if registering and (
      select count(*)
      from public.device_identity_events events
      where events.user_id = claimant
        and events.kind = 'registered'
        and events.created_at > now() - interval '30 days'
    ) >= settings.max_registrations_per_account_30d then
      return public.device_claim_refusal(current_session.id, 'failed', 'account_registration_limit', may_consume);
    end if;

    if becomes_new_owner and (
      select count(*)
      from public.device_memberships memberships
      where memberships.user_id = claimant
        and memberships.role = 'owner'
        and memberships.status = 'approved'
    ) >= settings.max_owned_devices_per_account then
      return public.device_claim_refusal(current_session.id, 'failed', 'account_registration_limit', caller_is_board and may_consume);
    end if;

    if (
      select count(*)
      from public.device_identity_events events
      where events.user_id = claimant
        and events.kind = 'claim'
        and events.created_at > now() - interval '24 hours'
    ) >= settings.max_claims_per_account_24h then
      return public.device_claim_refusal(current_session.id, 'failed', 'claim_limit', caller_is_board and may_consume);
    end if;

    if registering then
      -- One fixed key serialises the global count with the insert.
      perform pg_advisory_xact_lock(7262021301);

      select users.created_at
      into claimant_created_at
      from auth.users users
      where users.id = claimant;

      select count(*)
      into global_count
      from public.device_identity_events events
      where events.kind = 'registered'
        and events.created_at > now() - interval '24 hours';

      if global_count >= settings.global_registration_cap_24h
         and not (
           claimant_created_at is not null
           and claimant_created_at < now() - make_interval(days => settings.global_cap_exempt_account_age_days)
         ) then
        if not exists (
          select 1
          from public.device_identity_events events
          where events.kind = 'global_cap'
            and events.created_at > now() - interval '24 hours'
        ) then
          perform public.record_device_identity_event('global_cap', null, null, null);
        end if;

        return public.device_claim_refusal(current_session.id, 'failed', 'registration_limit', may_consume);
      end if;

      insert into public.devices (
        hardware_uid,
        hardware_profile,
        name,
        firmware_version,
        account_removal_state
      )
      values (
        uid,
        coalesce(p_hardware_profile, current_session.hardware_profile_hint, 'addone-v1'),
        coalesce(p_name, 'AddOne'),
        coalesce(p_firmware_version, 'unknown'),
        'active'
      )
      returning * into target_device;

      insert into public.device_identities (device_id, proof_alg, proof_key, uid_kind, origin)
      values (target_device.id, 'hmac-sha256-v1', supplied_key, 'fingerprint', 'self_registered');

      perform public.record_device_identity_event('registered', target_device.id, uid, claimant);

      if global_count + 1 >= settings.global_registration_alert_24h
         and not exists (
           select 1
           from public.device_identity_events events
           where events.kind = 'global_alert'
             and events.created_at > now() - interval '24 hours'
         ) then
        perform public.record_device_identity_event('global_alert', null, null, null);
      end if;
    end if;

    -- The proof shows it is the same board, so the credential it presents
    -- replaces whatever is stored.
    should_store_token := stored_token_hash is distinct from supplied_token_hash;
  end if;

  -- ---------------------------------------------------------------------
  -- Claim
  -- ---------------------------------------------------------------------
  begin
    claimed_device := public.claim_device_for_user(
      p_owner_user_id => claimant,
      p_hardware_uid => uid,
      p_name => p_name,
      p_hardware_profile => coalesce(p_hardware_profile, current_session.hardware_profile_hint),
      p_firmware_version => p_firmware_version,
      p_reset_epoch => reset_epoch
    );
  exception
    when raise_exception then
      claim_error := sqlerrm;

      if claim_error <> 'Device is already claimed by another owner.' then
        raise;
      end if;

      return public.device_claim_refusal(
        current_session.id, 'failed', 'owned_by_other_account',
        case when p_via_identity then caller_is_board and may_consume else may_consume end
      );
  end;

  update public.devices devices
  set
    timezone = coalesce(current_session.bootstrap_timezone, devices.timezone),
    day_reset_time = coalesce(current_session.bootstrap_day_reset_time, devices.day_reset_time)
  where devices.id = claimed_device.id
  returning * into claimed_device;

  if replace_stored_key then
    update public.device_identities identities
    set
      proof_key = supplied_key,
      origin = 'legacy_replaced'
    where identities.device_id = claimed_device.id;

    perform public.record_device_identity_event('key_replaced', claimed_device.id, uid, claimant);
  end if;

  if enrol_supplied_key then
    insert into public.device_identities (device_id, proof_alg, proof_key, uid_kind, origin)
    values (
      claimed_device.id,
      'hmac-sha256-v1',
      supplied_key,
      case when public.device_identity_uid_for_key(supplied_key) = uid then 'fingerprint' else 'legacy_mac' end,
      'legacy_claim_enrolled'
    );

    perform public.record_device_identity_event('enrolled', claimed_device.id, uid, claimant);
  end if;

  if should_store_token then
    -- A newly registered credential never inherits a broker password issued
    -- under the previous one.
    perform public.revoke_device_mqtt_credentials(claimed_device.id);
    perform public.store_device_auth_token_hash(claimed_device.id, supplied_token_hash);
  end if;

  update public.device_onboarding_sessions sessions
  set
    device_id = claimed_device.id,
    status = 'claimed',
    waiting_for_device_at = coalesce(sessions.waiting_for_device_at, now()),
    claimed_at = now(),
    last_error = null
  where sessions.id = current_session.id;

  perform public.record_device_identity_event('claim', claimed_device.id, uid, claimant);

  return jsonb_build_object(
    'status', 'claimed',
    'reason', null,
    'message', public.device_claim_answer_message('claimed'),
    'session_id', current_session.id
  );
end;
$$;

revoke all on function public.redeem_device_claim_internal(boolean, text, text, text, bigint, text, text, text, text, text, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- redeem_device_claim_with_identity (new device RPC)
-- ---------------------------------------------------------------------------

create or replace function public.redeem_device_claim_with_identity(
  p_claim_token text,
  p_hardware_uid text,
  p_device_auth_token text,
  p_reset_epoch bigint default 0,
  p_identity_alg text default null,
  p_identity_key text default null,
  p_identity_proof text default null,
  p_hardware_profile text default null,
  p_firmware_version text default null,
  p_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_profile text := nullif(trim(coalesce(p_hardware_profile, '')), '');
  normalized_firmware text := nullif(trim(coalesce(p_firmware_version, '')), '');
  normalized_name text := nullif(trim(coalesce(p_name, '')), '');
  answer jsonb;
begin
  -- Malformed input raises (HTTP 400) with a fixed message that never
  -- repeats the value. Values are rejected, never trimmed.
  if not public.device_identity_clean_token(p_claim_token) then
    raise exception 'claim_token is malformed.' using errcode = '22023';
  end if;

  if not public.device_identity_uid_is_wellformed(p_hardware_uid) then
    raise exception 'hardware_uid is malformed.' using errcode = '22023';
  end if;

  if not public.device_identity_clean_token(p_device_auth_token) then
    raise exception 'device_auth_token is malformed.' using errcode = '22023';
  end if;

  if p_reset_epoch is null or p_reset_epoch < 0 or p_reset_epoch > 4294967295 then
    raise exception 'reset_epoch is out of range.' using errcode = '22023';
  end if;

  if p_identity_alg is not null and p_identity_alg <> 'hmac-sha256-v1' then
    raise exception 'identity_alg is not supported.' using errcode = '22023';
  end if;

  if p_identity_key is not null and public.device_identity_key_from_hex(p_identity_key) is null then
    raise exception 'identity_key must be 64 lower-case hex characters.' using errcode = '22023';
  end if;

  if p_identity_proof is null or p_identity_proof !~ '^[0-9a-f]{64}$' then
    raise exception 'identity_proof must be 64 lower-case hex characters.' using errcode = '22023';
  end if;

  if length(normalized_profile) > 64 or length(normalized_firmware) > 64 or length(normalized_name) > 120 then
    raise exception 'hardware_profile, firmware_version or name is too long.' using errcode = '22023';
  end if;

  answer := public.redeem_device_claim_internal(
    true,
    p_claim_token,
    p_hardware_uid,
    p_device_auth_token,
    p_reset_epoch,
    p_identity_alg,
    p_identity_key,
    p_identity_proof,
    normalized_profile,
    normalized_firmware,
    normalized_name
  );

  return answer - 'session_id';
end;
$$;

comment on function public.redeem_device_claim_with_identity(text, text, text, bigint, text, text, text, text, text, text) is
  'R2 device RPC. Claim with the board''s identity proof (scheme hmac-sha256-v1). Answers {status, reason, message}; see Docs/plans/r2-board-identity-design.md 3.11. Raises only for malformed input.';

revoke all on function public.redeem_device_claim_with_identity(text, text, text, bigint, text, text, text, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.redeem_device_claim_with_identity(text, text, text, bigint, text, text, text, text, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- redeem_device_onboarding_claim (shipped firmware): same signature, same
-- answer shape. A second overload would make the firmware's call ambiguous
-- to PostgREST, so this is a body change only.
-- ---------------------------------------------------------------------------

create or replace function public.redeem_device_onboarding_claim(
  p_claim_token text,
  p_hardware_uid text,
  p_hardware_profile text default null,
  p_firmware_version text default null,
  p_name text default null,
  p_device_auth_token text default null,
  p_reset_epoch bigint default 0
)
returns public.device_onboarding_sessions
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_token text := nullif(trim(coalesce(p_claim_token, '')), '');
  answer jsonb;
  current_session public.device_onboarding_sessions;
begin
  if normalized_token is null then
    raise exception 'Claim token is required.';
  end if;

  answer := public.redeem_device_claim_internal(
    false,
    normalized_token,
    nullif(trim(coalesce(p_hardware_uid, '')), ''),
    nullif(trim(coalesce(p_device_auth_token, '')), ''),
    p_reset_epoch,
    null,
    null,
    null,
    nullif(trim(coalesce(p_hardware_profile, '')), ''),
    nullif(trim(coalesce(p_firmware_version, '')), ''),
    nullif(trim(coalesce(p_name, '')), '')
  );

  if answer ->> 'reason' = 'session_invalid' then
    raise exception 'Onboarding session is invalid or already used.';
  end if;

  select *
  into current_session
  from public.device_onboarding_sessions sessions
  where sessions.id = (answer ->> 'session_id')::uuid;

  return current_session;
end;
$$;

revoke all on function public.redeem_device_onboarding_claim(text, text, text, text, text, text, bigint) from public, anon, authenticated, service_role;
grant execute on function public.redeem_device_onboarding_claim(text, text, text, text, text, text, bigint) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- bind_device_onboarding_session (app)
-- ---------------------------------------------------------------------------

create or replace function public.bind_device_onboarding_session(
  p_session_id uuid,
  p_hardware_uid text
)
returns public.device_onboarding_sessions
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
  current_session public.device_onboarding_sessions;
begin
  if current_user_id is null then
    raise exception 'Authentication required.';
  end if;

  if not public.device_identity_uid_is_wellformed(p_hardware_uid) then
    raise exception 'hardware_uid is malformed.' using errcode = '22023';
  end if;

  select *
  into current_session
  from public.device_onboarding_sessions sessions
  where sessions.id = p_session_id
    and sessions.user_id = current_user_id
  for update;

  if not found then
    raise exception 'Onboarding session not found.';
  end if;

  if current_session.status not in ('awaiting_ap', 'awaiting_cloud')
     or current_session.expires_at <= now() then
    raise exception 'Onboarding session is no longer active.';
  end if;

  if current_session.bound_hardware_uid is not null then
    if current_session.bound_hardware_uid = p_hardware_uid then
      return current_session;
    end if;

    raise exception 'Onboarding session is already bound to another board.';
  end if;

  update public.device_onboarding_sessions sessions
  set
    bound_hardware_uid = p_hardware_uid,
    bound_at = now()
  where sessions.id = current_session.id
  returning * into current_session;

  return current_session;
end;
$$;

revoke all on function public.bind_device_onboarding_session(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.bind_device_onboarding_session(uuid, text) to authenticated;

commit;
