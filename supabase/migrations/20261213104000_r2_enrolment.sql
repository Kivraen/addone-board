begin;

-- R2 (board identity), Phase A: an old board enrols its key after an update
-- over the air (design 3.9). The board authenticates with its operating
-- token, the only credential it has.
--
-- Answers (jsonb {status, reason, message}):
--   enrolled                          key stored, or the same key again
--   rejected / identity_key_mismatch  a different key is on record; one
--                                     'conflict' event the first time
--   rejected / no_owner               the board has no approved owner
--   rejected / identity_revoked       the identity on record was revoked
-- Authentication errors raise as every device RPC does.

create or replace function public.enroll_device_identity(
  p_hardware_uid text,
  p_device_auth_token text,
  p_identity_alg text,
  p_identity_key text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  authenticated_device public.devices;
  existing_identity public.device_identities;
  supplied_key bytea := public.device_identity_key_from_hex(p_identity_key);
  owner_user_id uuid;
begin
  if p_identity_alg is null or p_identity_alg <> 'hmac-sha256-v1' then
    raise exception 'identity_alg is not supported.' using errcode = '22023';
  end if;

  if supplied_key is null then
    raise exception 'identity_key must be 64 lower-case hex characters.' using errcode = '22023';
  end if;

  authenticated_device := public.authenticate_device(p_hardware_uid, p_device_auth_token);

  select *
  into existing_identity
  from public.device_identities identities
  where identities.device_id = authenticated_device.id
  for update;

  if found then
    if existing_identity.revoked_at is not null then
      return jsonb_build_object('status', 'rejected', 'reason', 'identity_revoked',
        'message', 'This board''s identity was revoked.');
    end if;

    if existing_identity.proof_key = supplied_key then
      return jsonb_build_object('status', 'enrolled', 'reason', null,
        'message', 'The board''s identity is on record.');
    end if;

    select memberships.user_id
    into owner_user_id
    from public.device_memberships memberships
    where memberships.device_id = authenticated_device.id
      and memberships.role = 'owner'
      and memberships.status = 'approved'
    limit 1;

    if not exists (
      select 1
      from public.device_identity_events events
      where events.device_id = authenticated_device.id
        and events.kind = 'conflict'
        and events.created_at >= existing_identity.updated_at
    ) then
      perform public.record_device_identity_event('conflict', authenticated_device.id, authenticated_device.hardware_uid, owner_user_id);
    end if;

    return jsonb_build_object('status', 'rejected', 'reason', 'identity_key_mismatch',
      'message', 'A different identity key is on record for this board.');
  end if;

  select memberships.user_id
  into owner_user_id
  from public.device_memberships memberships
  where memberships.device_id = authenticated_device.id
    and memberships.role = 'owner'
    and memberships.status = 'approved'
  limit 1;

  if owner_user_id is null then
    return jsonb_build_object('status', 'rejected', 'reason', 'no_owner',
      'message', 'The board has to be set up before it can enrol its identity.');
  end if;

  -- The credential must have been on record long enough (setting
  -- enrolment_min_token_age_hours, default 24). A credential that a racing
  -- stranger installed on the owner's setup session is replaced by the
  -- owner's next setup long before then. Too new: nothing is stored.
  if not public.device_auth_token_is_aged_for_enrolment(authenticated_device.id) then
    return jsonb_build_object('status', 'retry', 'reason', 'token_too_new',
      'message', 'The board''s credential is too new to enrol its identity. Try again later.');
  end if;

  insert into public.device_identities (device_id, proof_alg, proof_key, uid_kind, origin)
  values (
    authenticated_device.id,
    'hmac-sha256-v1',
    supplied_key,
    case when public.device_identity_uid_for_key(supplied_key) = authenticated_device.hardware_uid then 'fingerprint' else 'legacy_mac' end,
    'legacy_enrolled'
  );

  perform public.record_device_identity_event('enrolled', authenticated_device.id, authenticated_device.hardware_uid, owner_user_id);

  return jsonb_build_object('status', 'enrolled', 'reason', null,
    'message', 'The board''s identity is on record.');
end;
$$;

comment on function public.enroll_device_identity(text, text, text, text) is
  'R2 device RPC. An old (AO_) board that updated over the air enrols its proof key under its operating token. Needs an approved owner. Answers {status, reason, message}.';

revoke all on function public.enroll_device_identity(text, text, text, text) from public, anon, authenticated, service_role;
grant execute on function public.enroll_device_identity(text, text, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- forget_device_identity_from_app (owner, app)
-- ---------------------------------------------------------------------------
--
-- The way out of a squatted key on an old board. Someone who sniffed the
-- owner's claim token can install their own credential with the shipped RPC
-- (R1's rule lets the owner's session do that) and then enrol their own key;
-- the real board is then answered identity_key_mismatch, and the repair path
-- needs the stored credential it no longer has. The approved owner can drop
-- the key on record; the board is then an old board with no identity again
-- and the normal rules apply (re-setup installs its credential, and it can
-- enrol its own key).
--
-- Only legacy_mac identities that are not revoked: a fingerprint identity
-- is the board's ID, and its way out is a wipe (new key, new ID); a revoked
-- identity stays revoked (operator decision). Also clears the stored
-- operating credential and revokes the broker login, as a reported factory
-- reset does, so whoever holds the current credential cannot enrol again;
-- the owner's next setup installs the real board's credential. Never
-- touches memberships. Writes one key_forgotten event.

create or replace function public.forget_device_identity_from_app(p_device_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  caller uuid := auth.uid();
  target_identity public.device_identities;
  target_uid text;
begin
  if caller is null or p_device_id is null then
    raise exception 'Only the board''s owner can do this.' using errcode = '42501';
  end if;

  if not exists (
    select 1
    from public.device_memberships memberships
    where memberships.device_id = p_device_id
      and memberships.user_id = caller
      and memberships.role = 'owner'
      and memberships.status = 'approved'
  ) then
    raise exception 'Only the board''s owner can do this.' using errcode = '42501';
  end if;

  select *
  into target_identity
  from public.device_identities identities
  where identities.device_id = p_device_id
  for update;

  if not found then
    return jsonb_build_object('status', 'forgotten', 'reason', 'no_identity',
      'message', 'The board has no identity on record.');
  end if;

  if target_identity.revoked_at is not null then
    return jsonb_build_object('status', 'rejected', 'reason', 'identity_revoked',
      'message', 'This board''s identity was blocked by AddOne support and cannot be removed.');
  end if;

  if target_identity.uid_kind <> 'legacy_mac' then
    return jsonb_build_object('status', 'rejected', 'reason', 'fingerprint_identity',
      'message', 'This board''s identity cannot be forgotten. Wipe the board to give it a new one.');
  end if;

  select devices.hardware_uid into target_uid from public.devices devices where devices.id = p_device_id;

  delete from public.device_identities identities where identities.device_id = p_device_id;

  perform public.revoke_device_mqtt_credentials(p_device_id);
  perform public.store_device_auth_token_hash(p_device_id, null);

  perform public.record_device_identity_event('key_forgotten', p_device_id, target_uid, caller);

  return jsonb_build_object('status', 'forgotten', 'reason', null,
    'message', 'The board''s identity was removed. Set the board up again to enrol it.');
end;
$$;

comment on function public.forget_device_identity_from_app(uuid) is
  'R2 owner RPC. Drops a legacy_mac identity (e.g. a key squatted through a sniffed claim token) and clears the board''s stored credential and broker login, so the board is a no-identity AO_ board awaiting setup. Fingerprint and revoked identities are refused. Never touches memberships.';

revoke all on function public.forget_device_identity_from_app(uuid) from public, anon, authenticated, service_role;
grant execute on function public.forget_device_identity_from_app(uuid) to authenticated;

commit;
