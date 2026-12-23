begin;

-- R2 Phase B (broker hardening), database part.
-- Design: Docs/plans/r2-board-identity-design.md, section 3.10 and the [B]
-- items of section 6. Broker and sync service: deploy/beta-vps/.
--
--   * device_identity_events: new columns holder_changed and mqtt_username,
--     new kinds broker_issue and broker_revoke.
--   * device_identity_settings: max_broker_issues_per_device_24h (10),
--     max_broker_issues_per_account_24h (10) and
--     max_broker_issues_per_owned_board_24h (5).
--   * device_commands: a client insert (anon or authenticated) always records
--     requested_by_user_id = auth.uid(); the gateway's per-account fairness
--     reads that column, so no account can spend another's budget.
--   * revoke_device_mqtt_credentials(uuid, boolean) replaces the one-argument
--     form, which is dropped. It writes one broker_revoke event when it
--     actually removes a password. p_holder_changed (3.10 item 2):
--       false: a factory reset report on an owned board; a claim by the
--              account that already owns the board; a first claim (no
--              owner yet, for example right after registration);
--       true:  removal, account deletion, operator release (all three run
--              finalize_device_account_removal), the source board of a
--              replacement restore, and forget_device_identity_from_app
--              (the owner evicts a key someone else may have installed,
--              together with any broker password issued under it).
--     The broker sync service restarts the broker only for a holder-changed
--     revocation whose session kick failed; a same-holder one never does.
--   * Every caller is re-created with only its revoke call changed. Bodies
--     are otherwise identical to:
--       report_device_factory_reset            20261212100000:328-375
--       finalize_device_account_removal        20261213102000:224-315
--       restore_owned_board_to_device_from_app 20261213102000:321-648
--       redeem_device_claim_internal           20261213103000:136-676
--       forget_device_identity_from_app        20261213104000:146-205
--   * issue_device_mqtt_credentials (same signature and grants): at most 10
--     new passwords per board, and 10 + 5 per owned board per owning account
--     (max_broker_issues_per_account_24h, max_broker_issues_per_owned_board_24h),
--     in any 24 hours, counting passwords actually created (broker_issue events). Returning
--     an existing password, and a refused call, count nothing. Over a limit
--     it raises the same error as a board with no broker login yet,
--     'broker_login_unavailable' (P0001), so firmware that knows that error
--     waits an hour before asking again; the hint says which limit
--     ('broker_issue_limit:device' or 'broker_issue_limit:account').
--   * list_broker_revocations_since(timestamptz): service role only. The
--     sync service reads the class of each revocation from it.
--
-- broker_login_for_self_registered_enabled stays false. Turning it on is the
-- last deploy step (deploy/beta-vps/README.md, "Phase B deploy").

-- ---------------------------------------------------------------------------
-- Events and settings
-- ---------------------------------------------------------------------------

alter table public.device_identity_events
  add column if not exists holder_changed boolean,
  add column if not exists mqtt_username text;

alter table public.device_identity_events
  drop constraint if exists device_identity_events_mqtt_username_check;
alter table public.device_identity_events
  add constraint device_identity_events_mqtt_username_check
  check (mqtt_username is null or length(mqtt_username) <= 128);

alter table public.device_identity_events
  drop constraint if exists device_identity_events_kind_check;
alter table public.device_identity_events
  add constraint device_identity_events_kind_check check (kind in (
    'registered', 'claim', 'enrolled', 'conflict', 'key_replaced',
    'revoked', 'released', 'global_alert', 'global_cap', 'key_forgotten',
    'broker_issue', 'broker_revoke'
  ));

comment on column public.device_identity_events.holder_changed is
  'Phase B. broker_revoke only: true when whoever held the board may have changed (removal, account deletion, operator release, replacement restore source, forgotten identity); false for a reset report on an owned board, a claim by its owner, or a first claim of a board with no owner.';
comment on column public.device_identity_events.mqtt_username is
  'Phase B. broker_issue and broker_revoke only: the broker username (never the password).';

alter table public.device_identity_settings
  add column if not exists max_broker_issues_per_device_24h integer not null default 10
    check (max_broker_issues_per_device_24h >= 0),
  add column if not exists max_broker_issues_per_account_24h integer not null default 10
    check (max_broker_issues_per_account_24h >= 0),
  add column if not exists max_broker_issues_per_owned_board_24h integer not null default 5
    check (max_broker_issues_per_owned_board_24h >= 0);

comment on column public.device_identity_settings.max_broker_issues_per_account_24h is
  'Phase B. Base of the per-account broker login limit: an account may have this many plus max_broker_issues_per_owned_board_24h for each board it owns created in any 24 hours.';
comment on column public.device_identity_settings.max_broker_issues_per_owned_board_24h is
  'Phase B. Added to the per-account broker login limit for each board the account owns (approved owner membership).';

-- Internal writer for the two broker event kinds.
create or replace function public.record_broker_credential_event(
  p_kind text,
  p_device_id uuid,
  p_hardware_uid text,
  p_user_id uuid,
  p_holder_changed boolean,
  p_mqtt_username text
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.device_identity_events (kind, device_id, hardware_uid, user_id, holder_changed, mqtt_username)
  values (p_kind, p_device_id, p_hardware_uid, p_user_id, p_holder_changed, p_mqtt_username);
$$;

revoke all on function public.record_broker_credential_event(text, uuid, text, uuid, boolean, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- revoke_device_mqtt_credentials(uuid, boolean)
-- ---------------------------------------------------------------------------

create or replace function public.revoke_device_mqtt_credentials(
  p_device_id uuid,
  p_holder_changed boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  removed_credential public.device_mqtt_credentials;
  owner_user_id uuid;
begin
  if p_device_id is null then
    return;
  end if;

  delete from public.device_mqtt_credentials credentials
  where credentials.device_id = p_device_id
  returning * into removed_credential;

  -- No password, no revocation: nothing for the broker to do, no event.
  if not found then
    return;
  end if;

  select memberships.user_id
  into owner_user_id
  from public.device_memberships memberships
  where memberships.device_id = p_device_id
    and memberships.role = 'owner'
    and memberships.status = 'approved'
  limit 1;

  -- An unknown class is treated as a change of holder: the broker then
  -- kicks the old session and, if the kick fails, restarts as a backstop.
  perform public.record_broker_credential_event(
    'broker_revoke',
    p_device_id,
    (select devices.hardware_uid from public.devices devices where devices.id = p_device_id),
    owner_user_id,
    coalesce(p_holder_changed, true),
    removed_credential.mqtt_username
  );
end;
$$;

comment on function public.revoke_device_mqtt_credentials(uuid, boolean) is
  'Phase B internal helper. Deletes the board''s broker password and writes one broker_revoke event with its class (p_holder_changed; null counts as true). Replaces the one-argument form.';

revoke all on function public.revoke_device_mqtt_credentials(uuid, boolean) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Callers, each with only its revoke call changed
-- ---------------------------------------------------------------------------

-- report_device_factory_reset (from 20261212100000)

create or replace function public.report_device_factory_reset(
  p_hardware_uid text,
  p_device_auth_token text,
  p_reset_epoch bigint default 0
)
returns public.devices
language plpgsql
security definer
set search_path = public
as $$
declare
  authenticated_device public.devices;
  next_reset_epoch bigint := greatest(coalesce(p_reset_epoch, 0), 0);
begin
  authenticated_device := public.authenticate_device(p_hardware_uid, p_device_auth_token);

  -- The board wipes its stored broker password right after this call, so the
  -- old one must stop working for anyone who copied it off the board earlier.
  -- Phase B: a reset report on an owned board is a same-holder revocation.
  -- One that completes a pending removal (or comes from a board with no
  -- owner) is a change of holder.
  perform public.revoke_device_mqtt_credentials(
    authenticated_device.id,
    coalesce(
      authenticated_device.account_removal_state = 'pending_device_reset'
      or not exists (
        select 1
        from public.device_memberships memberships
        where memberships.device_id = authenticated_device.id
          and memberships.role = 'owner'
          and memberships.status = 'approved'
      ),
      true
    )
  );

  update public.devices devices
  set
    reset_epoch = greatest(devices.reset_epoch, next_reset_epoch),
    last_factory_reset_at = now(),
    last_seen_at = now(),
    last_sync_at = now(),
    recovery_state = case
      when devices.account_removal_state = 'pending_device_reset' then devices.recovery_state
      else 'needs_recovery'
    end
  where devices.id = authenticated_device.id
  returning * into authenticated_device;

  -- The board generates a new credential after the wipe. Clearing the stored
  -- hash lets the next claim register it (kept from migration 20260420010000).
  perform public.store_device_auth_token_hash(authenticated_device.id, null);

  if authenticated_device.account_removal_state = 'pending_device_reset' then
    authenticated_device := public.finalize_device_account_removal(
      p_device_id => authenticated_device.id,
      p_actor_user_id => null,
      p_completion => 'device_confirmed'
    );
  end if;

  return authenticated_device;
end;
$$;

-- finalize_device_account_removal (from 20261213102000)

create or replace function public.finalize_device_account_removal(
  p_device_id uuid,
  p_actor_user_id uuid default null,
  p_completion public.device_account_removal_completion default 'account_only'
)
returns public.devices
language plpgsql
security definer
set search_path = public
as $$
declare
  target_device public.devices;
  previous_board_id uuid;
  effective_mode public.device_account_removal_mode;
  approved_owner_user_id uuid;
begin
  select *
  into target_device
  from public.devices devices
  where devices.id = p_device_id
  for update;

  if not found then
    raise exception 'Device not found.';
  end if;

  previous_board_id := target_device.board_id;
  effective_mode := coalesce(
    target_device.account_removal_mode,
    case
      when p_completion = 'account_only' then 'account_only_remove'::public.device_account_removal_mode
      else 'remote_reset_remove'::public.device_account_removal_mode
    end
  );

  -- R2: the account that may take the board back is the approved owner
  -- found here, before memberships are revoked. Never p_actor_user_id (null
  -- when the board's reset report completes a removal), never a revoked
  -- membership, whatever the removal mode. Account deletion revokes the
  -- user's membership before calling this, so the column stays null there.
  select memberships.user_id
  into approved_owner_user_id
  from public.device_memberships memberships
  where memberships.device_id = target_device.id
    and memberships.role = 'owner'
    and memberships.status = 'approved'
  limit 1;

  update public.device_memberships memberships
  set
    status = 'revoked',
    approved_at = coalesce(memberships.approved_at, now()),
    approved_by_user_id = coalesce(memberships.approved_by_user_id, p_actor_user_id)
  where memberships.device_id = target_device.id
    and memberships.status = 'approved';

  update public.device_share_requests requests
  set
    status = 'cancelled',
    responded_at = coalesce(requests.responded_at, now()),
    approved_by_user_id = coalesce(requests.approved_by_user_id, p_actor_user_id)
  where requests.device_id = target_device.id
    and requests.status = 'pending';

  update public.device_share_codes share_codes
  set
    is_active = false,
    expires_at = coalesce(share_codes.expires_at, now())
  where share_codes.device_id = target_device.id;

  -- Phase B: removal, account deletion and operator release all end here.
  perform public.revoke_device_mqtt_credentials(target_device.id, true);
  perform public.store_device_auth_token_hash(target_device.id, null);

  update public.devices devices
  set
    board_id = null,
    recovery_state = 'needs_recovery',
    account_removal_state = 'removed',
    account_removal_mode = effective_mode,
    account_removal_requested_at = coalesce(devices.account_removal_requested_at, now()),
    account_removal_deadline_at = null,
    account_removal_completed_at = now(),
    account_removal_completion = p_completion,
    reclaim_user_id = approved_owner_user_id
  where devices.id = target_device.id
  returning * into target_device;

  perform public.archive_board_if_orphaned(previous_board_id);

  return target_device;
end;
$$;

-- restore_owned_board_to_device_from_app (from 20261213102000)

create or replace function public.restore_owned_board_to_device_from_app(p_target_device_id uuid, p_source_board_id uuid DEFAULT NULL::uuid, p_request_id uuid DEFAULT gen_random_uuid())
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  target_device public.devices;
  source_board public.boards;
  source_truth_device public.devices;
  source_habit_era public.board_habit_eras;
  queued_command public.device_commands;
  previous_target_board_id uuid;
  resolved_source_board_id uuid;
  source_device_ids uuid[] := '{}'::uuid[];
  logical_today date;
  current_week_start date;
  today_row integer;
  board_days jsonb;
  visible_week_targets jsonb;
  settings_payload jsonb;
  is_replacement_restore boolean := false;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if not public.is_device_owner(p_target_device_id) then
    raise exception 'Only the owner can restore a board to this device.';
  end if;

  select *
  into target_device
  from public.devices devices
  where devices.id = p_target_device_id
  for update;

  if not found then
    raise exception 'Device not found.';
  end if;

  resolved_source_board_id := coalesce(p_source_board_id, target_device.board_id);
  if resolved_source_board_id is null then
    raise exception 'No source board was provided for restore.';
  end if;

  select *
  into source_board
  from public.boards boards
  where boards.id = resolved_source_board_id
    and boards.owner_user_id = auth.uid()
  for update;

  if not found then
    raise exception 'Source board not found.';
  end if;

  select *
  into source_truth_device
  from public.devices devices
  where devices.board_id = source_board.id
  order by
    case when devices.id = target_device.id then 0 else 1 end,
    greatest(
      coalesce(extract(epoch from devices.last_snapshot_at), 0),
      coalesce(extract(epoch from devices.last_seen_at), 0),
      coalesce(extract(epoch from devices.last_sync_at), 0)
    ) desc,
    devices.updated_at desc
  limit 1
  for update;

  if not found then
    raise exception 'The source board is not attached to a device.';
  end if;

  is_replacement_restore := source_truth_device.id <> target_device.id;

  select *
  into source_habit_era
  from public.board_habit_eras eras
  where eras.board_id = source_board.id
    and eras.history_era = coalesce(source_board.active_history_era, 1);

  if not found then
    raise exception 'The source board is missing its active habit history.';
  end if;

  select coalesce(array_agg(devices.id), '{}'::uuid[])
  into source_device_ids
  from public.devices devices
  where devices.board_id = source_board.id
    and devices.id <> target_device.id;

  previous_target_board_id := target_device.board_id;

  logical_today := public.logical_local_date_for_timestamp(
    now(),
    target_device.timezone,
    target_device.day_reset_time
  );
  current_week_start := public.history_week_start(logical_today, target_device.week_start);
  today_row := greatest(0, least(6, (logical_today - current_week_start)));

  select jsonb_agg(week_payload.days order by week_payload.week_index)
  into board_days
  from (
    select
      week_offsets.week_index,
      jsonb_agg(coalesce(states.is_done, false) order by day_offsets.day_index) as days
    from generate_series(0, 20) as week_offsets(week_index)
    cross join generate_series(0, 6) as day_offsets(day_index)
    left join public.device_day_states states
      on states.device_id = source_truth_device.id
     and states.history_era = coalesce(source_board.active_history_era, 1)
     and states.local_date = (
       current_week_start
       - (week_offsets.week_index * 7)
       + day_offsets.day_index
     )
    group by week_offsets.week_index
  ) as week_payload;

  select jsonb_agg(
           public.resolve_board_weekly_target_for_week(
             source_board.id,
             coalesce(source_board.active_history_era, 1),
             current_week_start - (week_offsets.week_index * 7),
             coalesce(source_habit_era.weekly_target, source_truth_device.weekly_target)
           )
           order by week_offsets.week_index
         )
  into visible_week_targets
  from generate_series(0, 20) as week_offsets(week_index);

  settings_payload := jsonb_strip_nulls(
    jsonb_build_object(
      'ambient_auto', source_truth_device.ambient_auto,
      'brightness', source_truth_device.brightness,
      'day_reset_time', target_device.day_reset_time,
      'name', coalesce(source_habit_era.habit_name, source_truth_device.name),
      'palette_custom', coalesce(source_truth_device.palette_custom, '{}'::jsonb),
      'palette_preset', source_truth_device.palette_preset,
      'reward_enabled', source_truth_device.reward_enabled,
      'reward_trigger', source_truth_device.reward_trigger,
      'reward_type', source_truth_device.reward_type,
      'timezone', target_device.timezone,
      'weekly_target', greatest(1, least(coalesce(source_habit_era.weekly_target, source_truth_device.weekly_target, 1), 7))
    )
  );

  insert into public.device_memberships (
    device_id,
    user_id,
    role,
    status,
    approved_by_user_id,
    approved_at
  )
  values (
    target_device.id,
    source_board.owner_user_id,
    'owner',
    'approved',
    source_board.owner_user_id,
    now()
  )
  on conflict (device_id, user_id) do update
  set
    role = 'owner',
    status = 'approved',
    approved_by_user_id = coalesce(public.device_memberships.approved_by_user_id, excluded.approved_by_user_id),
    approved_at = coalesce(public.device_memberships.approved_at, excluded.approved_at);

  if coalesce(array_length(source_device_ids, 1), 0) > 0 then
    insert into public.device_memberships (
      device_id,
      user_id,
      role,
      status,
      approved_by_user_id,
      approved_at,
      reminder_enabled,
      reminder_time,
      celebration_enabled,
      celebration_transition,
      celebration_transition_speed,
      celebration_dwell_seconds
    )
    select
      target_device.id,
      memberships.user_id,
      memberships.role,
      memberships.status,
      coalesce(memberships.approved_by_user_id, auth.uid()),
      coalesce(memberships.approved_at, now()),
      memberships.reminder_enabled,
      memberships.reminder_time,
      memberships.celebration_enabled,
      memberships.celebration_transition,
      memberships.celebration_transition_speed,
      memberships.celebration_dwell_seconds
    from public.device_memberships memberships
    where memberships.device_id = any(source_device_ids)
      and memberships.status = 'approved'
    on conflict (device_id, user_id) do update
    set
      role = excluded.role,
      status = 'approved',
      approved_by_user_id = excluded.approved_by_user_id,
      approved_at = coalesce(public.device_memberships.approved_at, excluded.approved_at),
      reminder_enabled = excluded.reminder_enabled,
      reminder_time = excluded.reminder_time,
      celebration_enabled = excluded.celebration_enabled,
      celebration_transition = excluded.celebration_transition,
      celebration_transition_speed = excluded.celebration_transition_speed,
      celebration_dwell_seconds = excluded.celebration_dwell_seconds;

    update public.device_memberships memberships
    set
      status = 'revoked',
      approved_by_user_id = coalesce(memberships.approved_by_user_id, auth.uid()),
      approved_at = coalesce(memberships.approved_at, now())
    where memberships.device_id = any(source_device_ids)
      and memberships.status = 'approved';

    update public.device_share_requests requests
    set
      status = 'cancelled',
      responded_at = coalesce(requests.responded_at, now()),
      approved_by_user_id = coalesce(requests.approved_by_user_id, auth.uid())
    where requests.device_id = any(source_device_ids)
      and requests.status = 'pending';

    update public.device_share_codes share_codes
    set
      is_active = false,
      expires_at = coalesce(share_codes.expires_at, now())
    where share_codes.device_id = any(source_device_ids);

    update public.device_commands commands
    set
      status = 'cancelled',
      last_error = 'Invalidated by a replacement-device restore.'
    where commands.device_id = any(source_device_ids)
      and commands.status in ('queued', 'delivered');

    update public.devices devices
    set
      board_id = null,
      recovery_state = 'needs_recovery',
      -- R2: the source board is left with no owner. The owner who moved
      -- their history off it may add it back on shipped firmware.
      reclaim_user_id = auth.uid(),
      last_runtime_revision = 0,
      last_snapshot_at = null,
      last_snapshot_hash = null
    where devices.id = any(source_device_ids);

    -- R1: the credential now lives in public.device_auth_tokens. A detached
    -- source device loses both its cloud credential and its broker password.
    delete from public.device_auth_tokens tokens
    where tokens.device_id = any(source_device_ids);

    -- Phase B: the source board leaves its owner, a change of holder.
    perform public.revoke_device_mqtt_credentials(source_device_id, true)
    from unnest(source_device_ids) as source_device_id;
  end if;

  update public.devices devices
  set
    board_id = source_board.id,
    recovery_state = 'recovering',
    name = coalesce(source_habit_era.habit_name, source_truth_device.name, devices.name),
    weekly_target = greatest(1, least(coalesce(source_habit_era.weekly_target, source_truth_device.weekly_target, devices.weekly_target, 1), 7)),
    palette_preset = coalesce(source_truth_device.palette_preset, devices.palette_preset),
    palette_custom = coalesce(source_truth_device.palette_custom, devices.palette_custom),
    reward_enabled = coalesce(source_truth_device.reward_enabled, devices.reward_enabled),
    reward_trigger = coalesce(source_truth_device.reward_trigger, devices.reward_trigger),
    reward_type = coalesce(source_truth_device.reward_type, devices.reward_type),
    brightness = coalesce(source_truth_device.brightness, devices.brightness),
    ambient_auto = coalesce(source_truth_device.ambient_auto, devices.ambient_auto)
  where devices.id = target_device.id
  returning * into target_device;

  if previous_target_board_id is not null and previous_target_board_id <> source_board.id then
    perform public.archive_board_if_orphaned(previous_target_board_id);
  end if;

  update public.boards boards
  set archived_at = null
  where boards.id = source_board.id;

  queued_command := public.queue_device_command(
    p_device_id => target_device.id,
    p_kind => 'restore_board_backup',
    p_payload => jsonb_strip_nulls(
      jsonb_build_object(
        'board_id', source_board.id,
        'board_days', coalesce(board_days, '[]'::jsonb),
        'current_week_start', current_week_start,
        'today_row', today_row,
        'week_targets', visible_week_targets,
        'settings', settings_payload,
        'history_era', coalesce(source_board.active_history_era, 1),
        'habit_started_on_local', source_habit_era.habit_started_on_local,
        'source_snapshot_revision', greatest(coalesce(source_truth_device.last_runtime_revision, 0), 0)
      )
    ),
    p_request_key => coalesce(p_request_id::text, gen_random_uuid()::text)
  );

  if is_replacement_restore then
    update public.device_onboarding_sessions sessions
    set finalized_at = coalesce(sessions.finalized_at, now())
    where sessions.user_id = auth.uid()
      and sessions.device_id = target_device.id
      and sessions.status = 'claimed'
      and sessions.flow_kind = 'onboarding'
      and sessions.finalized_at is null;
  end if;

  return jsonb_build_object(
    'board_id', source_board.id,
    'command_id', queued_command.id,
    'status', queued_command.status
  );
end;
$function$;

-- redeem_device_claim_internal (from 20261213103000)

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
    -- Phase B: same holder when the claimant already owned the board or it
    -- had no owner (first claim). The ownership rule refuses any other
    -- case above; the expression stays correct if that ever changes.
    perform public.revoke_device_mqtt_credentials(
      claimed_device.id,
      owner_user_id is not null and owner_user_id is distinct from claimant
    );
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

-- forget_device_identity_from_app (from 20261213104000)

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

  -- Phase B: counted as a change of holder. Whoever installed the key may
  -- also hold the broker password issued under it.
  perform public.revoke_device_mqtt_credentials(p_device_id, true);
  perform public.store_device_auth_token_hash(p_device_id, null);

  perform public.record_device_identity_event('key_forgotten', p_device_id, target_uid, caller);

  return jsonb_build_object('status', 'forgotten', 'reason', null,
    'message', 'The board''s identity was removed. Set the board up again to enrol it.');
end;
$$;


-- ---------------------------------------------------------------------------
-- issue_device_mqtt_credentials: issue limits (body otherwise identical to
-- 20261213107000:15-83)
-- ---------------------------------------------------------------------------

create or replace function public.issue_device_mqtt_credentials(
  p_hardware_uid text,
  p_device_auth_token text
)
returns table (
  mqtt_username text,
  mqtt_password text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  authenticated_device public.devices;
  issued_credential public.device_mqtt_credentials;
  board_identity public.device_identities;
  settings public.device_identity_settings;
  owning_user_id uuid;
  recent_issue_count integer;
  owned_board_count integer;
begin
  authenticated_device := public.authenticate_device(p_hardware_uid, p_device_auth_token);

  -- R2: no broker login for a self-built board until the broker question is
  -- settled (R4). Such a board keeps working over HTTPS and fetches commands
  -- on the 5-second poll. A revoked identity never gets a login. Every other
  -- board (no identity, or an enrolled legacy_mac identity) is unaffected.
  -- Existing logins are not touched; this only stops new ones being issued.
  select *
  into board_identity
  from public.device_identities identities
  where identities.device_id = authenticated_device.id;

  if found and (
    board_identity.revoked_at is not null
    or (
      board_identity.uid_kind = 'fingerprint'
      and not (public.device_identity_current_settings()).broker_login_for_self_registered_enabled
    )
  ) then
    raise exception 'broker_login_unavailable'
      using detail = 'This board has no broker login yet. It keeps working over HTTPS and polls for commands.';
  end if;

  select *
  into issued_credential
  from public.device_mqtt_credentials credentials
  where credentials.device_id = authenticated_device.id
  for update;

  if not found then
    -- Phase B: issue limits. Only this branch creates a password, so only
    -- it is counted and limited; handing back an existing password is free.
    settings := public.device_identity_current_settings();

    select memberships.user_id
    into owning_user_id
    from public.device_memberships memberships
    where memberships.device_id = authenticated_device.id
      and memberships.role = 'owner'
      and memberships.status = 'approved'
    limit 1;

    -- One account's boards are counted one at a time, so parallel requests
    -- from several of its boards cannot all pass the account count.
    if owning_user_id is not null then
      perform pg_advisory_xact_lock(hashtextextended('addone.broker_issue.account:' || owning_user_id::text, 0));
    end if;

    select count(*)
    into recent_issue_count
    from public.device_identity_events events
    where events.device_id = authenticated_device.id
      and events.kind = 'broker_issue'
      and events.created_at > now() - interval '24 hours';

    if recent_issue_count >= settings.max_broker_issues_per_device_24h then
      raise exception 'broker_login_unavailable'
        using detail = 'Too many new broker logins for this board today. It keeps working over HTTPS and polls for commands.',
              hint = 'broker_issue_limit:device';
    end if;

    if owning_user_id is not null then
      select count(*)
      into recent_issue_count
      from public.device_identity_events events
      where events.user_id = owning_user_id
        and events.kind = 'broker_issue'
        and events.created_at > now() - interval '24 hours';

      select count(*)
      into owned_board_count
      from public.device_memberships memberships
      where memberships.user_id = owning_user_id
        and memberships.role = 'owner'
        and memberships.status = 'approved';

      if recent_issue_count >= settings.max_broker_issues_per_account_24h
          + settings.max_broker_issues_per_owned_board_24h * owned_board_count then
        raise exception 'broker_login_unavailable'
          using detail = 'Too many new broker logins for this account today. The board keeps working over HTTPS and polls for commands.',
                hint = 'broker_issue_limit:account';
      end if;
    end if;

    insert into public.device_mqtt_credentials (
      device_id,
      mqtt_username,
      mqtt_password
    )
    values (
      authenticated_device.id,
      authenticated_device.hardware_uid,
      encode(extensions.gen_random_bytes(24), 'hex')
    )
    returning * into issued_credential;

    perform public.record_broker_credential_event(
      'broker_issue',
      authenticated_device.id,
      authenticated_device.hardware_uid,
      owning_user_id,
      null,
      issued_credential.mqtt_username
    );
  elsif issued_credential.mqtt_username <> authenticated_device.hardware_uid then
    update public.device_mqtt_credentials credentials
    set mqtt_username = authenticated_device.hardware_uid
    where credentials.device_id = authenticated_device.id
    returning * into issued_credential;
  end if;

  return query
  select issued_credential.mqtt_username, issued_credential.mqtt_password;
end;
$$;

-- ---------------------------------------------------------------------------
-- list_broker_revocations_since (service role only)
-- ---------------------------------------------------------------------------

create or replace function public.list_broker_revocations_since(p_after timestamptz)
returns table (
  mqtt_username text,
  holder_changed boolean,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  -- Newest first, at most 10000 rows, never further back than 7 days. A
  -- null p_after means the last hour.
  select
    events.mqtt_username,
    coalesce(events.holder_changed, true) as holder_changed,
    events.created_at
  from public.device_identity_events events
  where events.kind = 'broker_revoke'
    and events.mqtt_username is not null
    and events.created_at > greatest(coalesce(p_after, now() - interval '1 hour'), now() - interval '7 days')
  order by events.created_at desc, events.id desc
  limit 10000;
$$;

comment on function public.list_broker_revocations_since(timestamptz) is
  'Phase B. Service role only. Broker password revocations after p_after (newest first, at most 7 days back): username, class (holder_changed) and time. Read by deploy/beta-vps/mosquitto/watch-passwords.mjs.';

revoke all on function public.list_broker_revocations_since(timestamptz) from public, anon, authenticated;
grant execute on function public.list_broker_revocations_since(timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- device_commands: requested_by_user_id is the caller for client inserts
-- ---------------------------------------------------------------------------
-- Body from 20261213109000; only the requested_by_user_id line is new. The
-- app's RPCs already insert auth.uid() (or null for a board's anon call), so
-- forcing it changes nothing for them; a direct insert under the owner
-- policy can no longer name another account. Service-role and other
-- non-client inserts are untouched.

create or replace function public.enforce_device_command_payload_limit()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  max_pending_per_device constant integer := 32;
  max_requested_per_device_per_hour constant integer := 120;
  request_role text := coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
    nullif(current_setting('request.jwt.claim.role', true), '')
  );
  for_client boolean;
begin
  if octet_length(new.payload::text) > 12000 then
    raise exception 'Device command payload is too large.'
      using errcode = '22001';
  end if;

  if tg_op = 'INSERT' then
    if current_user in ('anon', 'authenticated') then
      new.requested_at := now();
    end if;

    for_client := current_user in ('anon', 'authenticated')
      or coalesce(request_role, '') in ('anon', 'authenticated');

    if not for_client then
      return new;
    end if;

    -- Phase B: the gateway's per-account fairness keys on this column.
    new.requested_by_user_id := auth.uid();

    perform pg_advisory_xact_lock(hashtextextended('addone.device-commands.' || new.device_id::text, 0));

    if new.kind in ('factory_reset', 'enter_wifi_recovery') then
      if exists (
        select 1
        from public.device_commands commands
        where commands.device_id = new.device_id
          and commands.kind = new.kind
          and commands.status in ('queued', 'delivered')
          and commands.requested_at > now() - interval '15 minutes'
      ) then
        raise exception 'This request is already on its way to this board.';
      end if;
    elsif (
      select count(*)
      from public.device_commands commands
      where commands.device_id = new.device_id
        and commands.status in ('queued', 'delivered')
        and commands.requested_at > now() - interval '24 hours'
    ) >= max_pending_per_device then
      raise exception 'This board already has too many commands waiting. Try again once it has caught up.';
    end if;

    if (
      select count(*)
      from public.device_commands commands
      where commands.device_id = new.device_id
        and commands.status <> 'cancelled'
        and commands.requested_at > now() - interval '1 hour'
    ) >= max_requested_per_device_per_hour then
      raise exception 'Too many commands were sent to this board in the last hour. Try again later.';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_device_command_payload_limit() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The one-argument form is gone: every caller above passes a class.
-- ---------------------------------------------------------------------------

drop function if exists public.revoke_device_mqtt_credentials(uuid);

commit;
