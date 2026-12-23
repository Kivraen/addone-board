begin;

-- R2 (board identity), Phase A: the ownership rule and reclaim_user_id.
-- Design sections 2 ("Ownership is separate from identity"), 3.4, 3.6.
--
--   * claim_device_for_user (same signature): the cross-owner transfer after
--     a reported reset is removed; a successful claim clears reclaim_user_id.
--     Body otherwise identical to 20261212100000.
--   * finalize_device_account_removal: records the approved owner, read
--     before memberships are revoked, in reclaim_user_id. Body otherwise
--     identical to 20261212100000.
--
--   * restore_owned_board_to_device_from_app: a replacement restore sets
--     reclaim_user_id = auth.uid() on the source device it leaves ownerless,
--     so the owner can add it back with shipped firmware. Body otherwise
--     identical to 20261212100000:622.
--
-- Checked, unchanged: the account deletion functions in
-- 20261212104000 (hold/finalize/scrub/process) never touch
-- device_identities. There is no function named
-- detach_devices_for_account_deletion; the design's name refers to those.

-- ---------------------------------------------------------------------------
-- claim_device_for_user
-- ---------------------------------------------------------------------------

create or replace function public.claim_device_for_user(p_owner_user_id uuid, p_hardware_uid text, p_name text DEFAULT NULL::text, p_hardware_profile text DEFAULT NULL::text, p_firmware_version text DEFAULT NULL::text, p_reset_epoch bigint DEFAULT 0)
 returns public.devices
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  normalized_hardware_uid text := nullif(trim(p_hardware_uid), '');
  normalized_name text := nullif(trim(coalesce(p_name, '')), '');
  normalized_profile text := nullif(trim(coalesce(p_hardware_profile, '')), '');
  normalized_firmware text := nullif(trim(coalesce(p_firmware_version, '')), '');
  requested_reset_epoch bigint := greatest(coalesce(p_reset_epoch, 0), 0);
  claimed_device public.devices;
  current_owner_user_id uuid;
  previous_board_id uuid;
  target_board_id uuid;
  target_history_era integer := 1;
  reported_same_owner_reset_recovery boolean := false;
  same_owner_reset_recovery boolean := false;
  has_recovery_backup boolean := false;
  should_reset_runtime_state boolean := false;
begin
  if p_owner_user_id is null then
    raise exception 'Owner user is required.';
  end if;

  if normalized_hardware_uid is null then
    raise exception 'Hardware UID is required.';
  end if;

  select *
  into claimed_device
  from public.devices devices
  where devices.hardware_uid = normalized_hardware_uid
  for update;

  if not found then
    raise exception 'Device is not registered for beta setup.';
  end if;

  previous_board_id := claimed_device.board_id;

  select memberships.user_id
  into current_owner_user_id
  from public.device_memberships memberships
  where memberships.device_id = claimed_device.id
    and memberships.role = 'owner'
    and memberships.status = 'approved'
  limit 1;

  reported_same_owner_reset_recovery :=
    requested_reset_epoch = claimed_device.reset_epoch
    and current_owner_user_id = p_owner_user_id
    and claimed_device.recovery_state = 'needs_recovery'
    and claimed_device.last_factory_reset_at is not null;

  -- R2 ownership rule: a device with an approved owner never gets a
  -- different owner, whatever the caller proves. The reset-window transfer
  -- (20261212100000:437-442, :456-492) is gone.
  if current_owner_user_id is not null
     and current_owner_user_id <> p_owner_user_id then
    raise exception 'Device is already claimed by another owner.';
  end if;

  same_owner_reset_recovery :=
    (requested_reset_epoch > claimed_device.reset_epoch or reported_same_owner_reset_recovery)
    and current_owner_user_id = p_owner_user_id;

  if current_owner_user_id is null then
    target_board_id := public.create_board_for_owner(p_owner_user_id);
  else
    target_board_id := coalesce(
      claimed_device.board_id,
      public.create_board_for_owner(p_owner_user_id)
    );
  end if;

  should_reset_runtime_state :=
    previous_board_id is distinct from target_board_id
    or requested_reset_epoch > claimed_device.reset_epoch
    or reported_same_owner_reset_recovery;

  if previous_board_id is distinct from target_board_id then
    target_history_era := public.next_device_history_era(claimed_device.id);

    update public.boards boards
    set
      active_history_era = target_history_era,
      history_era_started_at = now()
    where boards.id = target_board_id
    returning coalesce(boards.active_history_era, 1) into target_history_era;
  else
    select coalesce(boards.active_history_era, 1)
    into target_history_era
    from public.boards boards
    where boards.id = target_board_id;
  end if;

  has_recovery_backup :=
    same_owner_reset_recovery
    and public.board_has_valid_backup(target_board_id, target_history_era);

  if should_reset_runtime_state then
    update public.device_commands commands
    set
      status = 'cancelled',
      last_error = 'Invalidated by a fresh device claim.'
    where commands.device_id = claimed_device.id
      and commands.status in ('queued', 'delivered');
  end if;

  update public.devices devices
  set
    board_id = target_board_id,
    reset_epoch = greatest(devices.reset_epoch, requested_reset_epoch),
    name = coalesce(normalized_name, devices.name),
    hardware_profile = coalesce(normalized_profile, devices.hardware_profile),
    firmware_version = coalesce(normalized_firmware, devices.firmware_version),
    last_runtime_revision = case
      when should_reset_runtime_state then 0
      else coalesce(devices.last_runtime_revision, 0)
    end,
    last_seen_at = now(),
    last_factory_reset_at = case
      when requested_reset_epoch > devices.reset_epoch then now()
      else devices.last_factory_reset_at
    end,
    last_snapshot_at = case
      when should_reset_runtime_state then null
      else devices.last_snapshot_at
    end,
    last_snapshot_hash = case
      when should_reset_runtime_state then null
      else devices.last_snapshot_hash
    end,
    last_sync_at = now(),
    recovery_state = case
      when same_owner_reset_recovery and has_recovery_backup then 'recovering'::public.device_recovery_state
      when previous_board_id is distinct from target_board_id then 'ready'::public.device_recovery_state
      when requested_reset_epoch > devices.reset_epoch then 'ready'::public.device_recovery_state
      when reported_same_owner_reset_recovery and not has_recovery_backup then 'ready'::public.device_recovery_state
      else coalesce(devices.recovery_state, 'ready'::public.device_recovery_state)
    end,
    account_removal_state = 'active',
    account_removal_mode = null,
    account_removal_requested_at = null,
    account_removal_deadline_at = null,
    account_removal_completed_at = null,
    account_removal_completion = null,
    reclaim_user_id = null
  where devices.id = claimed_device.id
  returning * into claimed_device;

  if previous_board_id is not null and previous_board_id <> target_board_id then
    perform public.archive_board_if_orphaned(previous_board_id);
  end if;

  insert into public.device_memberships (
    device_id,
    user_id,
    role,
    status,
    approved_by_user_id,
    approved_at
  )
  values (
    claimed_device.id,
    p_owner_user_id,
    'owner',
    'approved',
    p_owner_user_id,
    now()
  )
  on conflict (device_id, user_id) do update
  set
    role = 'owner',
    status = 'approved',
    approved_by_user_id = excluded.approved_by_user_id,
    approved_at = coalesce(public.device_memberships.approved_at, excluded.approved_at);

  insert into public.device_share_codes (device_id, code, created_by_user_id, is_active, expires_at)
  values (claimed_device.id, public.generate_share_code(), p_owner_user_id, true, null)
  on conflict (device_id) do update
  set
    code = public.generate_share_code(),
    is_active = true,
    expires_at = null,
    created_by_user_id = excluded.created_by_user_id;

  return claimed_device;
end;
$function$;

-- ---------------------------------------------------------------------------
-- finalize_device_account_removal
-- ---------------------------------------------------------------------------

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

  perform public.revoke_device_mqtt_credentials(target_device.id);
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

-- ---------------------------------------------------------------------------
-- restore_owned_board_to_device_from_app
-- ---------------------------------------------------------------------------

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

    perform public.revoke_device_mqtt_credentials(source_device_id)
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

commit;
