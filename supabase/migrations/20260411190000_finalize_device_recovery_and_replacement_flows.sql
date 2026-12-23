begin;

alter table public.device_onboarding_sessions
  add column if not exists expected_device_id uuid references public.devices(id) on delete set null;

update public.device_onboarding_sessions sessions
set expected_device_id = sessions.device_id
where sessions.flow_kind = 'recovery'
  and sessions.expected_device_id is null
  and sessions.device_id is not null;

drop function if exists public.create_device_onboarding_session(text, text, time, text);
drop function if exists public.create_device_onboarding_session(text, text, time, text, uuid);

create or replace function public.create_device_onboarding_session(
  p_hardware_profile_hint text default null,
  p_bootstrap_timezone text default null,
  p_bootstrap_day_reset_time time default '00:00:00',
  p_flow_kind text default 'onboarding',
  p_expected_device_id uuid default null
)
returns table (
  id uuid,
  status public.device_onboarding_status,
  claim_token text,
  expires_at timestamptz,
  created_at timestamptz,
  hardware_profile_hint text,
  flow_kind text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
  claim_token text := encode(extensions.gen_random_bytes(18), 'hex');
  new_session public.device_onboarding_sessions;
  normalized_bootstrap_timezone text := nullif(trim(coalesce(p_bootstrap_timezone, '')), '');
  normalized_expected_device_id uuid := p_expected_device_id;
  normalized_flow_kind text := case
    when nullif(trim(coalesce(p_flow_kind, '')), '') = 'recovery' then 'recovery'
    else 'onboarding'
  end;
begin
  if current_user_id is null then
    raise exception 'Authentication required.';
  end if;

  if normalized_flow_kind = 'recovery' then
    if normalized_expected_device_id is null then
      raise exception 'Recovery sessions require a target device.';
    end if;

    if not public.is_device_owner(normalized_expected_device_id) then
      raise exception 'Only the owner can recover that device.';
    end if;
  else
    normalized_expected_device_id := null;
  end if;

  update public.device_onboarding_sessions sessions
  set
    status = 'expired',
    last_error = coalesce(sessions.last_error, 'Session expired before the device completed onboarding.')
  where sessions.user_id = current_user_id
    and sessions.status in ('awaiting_ap', 'awaiting_cloud')
    and sessions.expires_at <= now();

  update public.device_onboarding_sessions sessions
  set
    status = 'cancelled',
    cancelled_at = now(),
    last_error = coalesce(sessions.last_error, 'Superseded by a newer onboarding session.')
  where sessions.user_id = current_user_id
    and sessions.status in ('awaiting_ap', 'awaiting_cloud');

  insert into public.device_onboarding_sessions (
    user_id,
    hardware_profile_hint,
    claim_token_hash,
    claim_token_prefix,
    bootstrap_timezone,
    bootstrap_day_reset_time,
    flow_kind,
    expected_device_id
  )
  values (
    current_user_id,
    nullif(trim(coalesce(p_hardware_profile_hint, '')), ''),
    public.hash_claim_token(claim_token),
    upper(substr(claim_token, 1, 6)),
    normalized_bootstrap_timezone,
    coalesce(p_bootstrap_day_reset_time, '00:00:00'::time),
    normalized_flow_kind,
    normalized_expected_device_id
  )
  returning * into new_session;

  return query
  select
    new_session.id,
    new_session.status,
    claim_token,
    new_session.expires_at,
    new_session.created_at,
    new_session.hardware_profile_hint,
    new_session.flow_kind;
end;
$$;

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
  current_session public.device_onboarding_sessions;
  claimed_device public.devices;
  expected_device public.devices;
  normalized_hardware_uid text := nullif(trim(coalesce(p_hardware_uid, '')), '');
  normalized_token text := nullif(trim(coalesce(p_claim_token, '')), '');
  normalized_device_auth_token text := nullif(trim(coalesce(p_device_auth_token, '')), '');
begin
  if normalized_token is null then
    raise exception 'Claim token is required.';
  end if;

  select *
  into current_session
  from public.device_onboarding_sessions sessions
  where sessions.claim_token_hash = public.hash_claim_token(normalized_token)
    and sessions.status in ('awaiting_ap', 'awaiting_cloud')
  for update;

  if not found then
    raise exception 'Onboarding session is invalid or already used.';
  end if;

  if current_session.expires_at <= now() then
    update public.device_onboarding_sessions sessions
    set
      status = 'expired',
      last_error = coalesce(sessions.last_error, 'Session expired before the claim was redeemed.')
    where sessions.id = current_session.id
    returning * into current_session;

    return current_session;
  end if;

  if current_session.flow_kind = 'recovery' and current_session.expected_device_id is not null then
    if normalized_hardware_uid is null then
      update public.device_onboarding_sessions sessions
      set
        status = 'failed',
        last_error = 'Recovery only works on the current device. Use onboarding for replacement hardware.'
      where sessions.id = current_session.id
      returning * into current_session;

      return current_session;
    end if;

    select *
    into expected_device
    from public.devices devices
    where devices.hardware_uid = normalized_hardware_uid
    for update;

    if not found or expected_device.id <> current_session.expected_device_id then
      update public.device_onboarding_sessions sessions
      set
        status = 'failed',
        last_error = 'Recovery only works on the current device. Use onboarding for replacement hardware.'
      where sessions.id = current_session.id
      returning * into current_session;

      return current_session;
    end if;
  end if;

  claimed_device := public.claim_device_for_user(
    p_owner_user_id => current_session.user_id,
    p_hardware_uid => p_hardware_uid,
    p_name => p_name,
    p_hardware_profile => coalesce(nullif(trim(coalesce(p_hardware_profile, '')), ''), current_session.hardware_profile_hint),
    p_firmware_version => p_firmware_version,
    p_reset_epoch => p_reset_epoch
  );

  update public.devices devices
  set
    timezone = coalesce(current_session.bootstrap_timezone, devices.timezone),
    day_reset_time = coalesce(current_session.bootstrap_day_reset_time, devices.day_reset_time)
  where devices.id = claimed_device.id
  returning * into claimed_device;

  if normalized_device_auth_token is not null then
    update public.devices devices
    set device_auth_token_hash = coalesce(devices.device_auth_token_hash, public.hash_claim_token(normalized_device_auth_token))
    where devices.id = claimed_device.id
    returning * into claimed_device;
  end if;

  update public.device_onboarding_sessions sessions
  set
    device_id = claimed_device.id,
    status = 'claimed',
    waiting_for_device_at = coalesce(sessions.waiting_for_device_at, now()),
    claimed_at = now(),
    last_error = null
  where sessions.id = current_session.id
  returning * into current_session;

  return current_session;
end;
$$;

drop function if exists public.restore_owned_board_to_device_from_app(uuid, uuid, uuid);

create or replace function public.restore_owned_board_to_device_from_app(
  p_target_device_id uuid,
  p_source_board_id uuid default null,
  p_request_id uuid default gen_random_uuid()
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
      device_auth_token_hash = null,
      recovery_state = 'needs_recovery',
      last_runtime_revision = 0,
      last_snapshot_at = null,
      last_snapshot_hash = null
    where devices.id = any(source_device_ids);
  end if;

  update public.devices devices
  set
    board_id = source_board.id,
    recovery_state = 'recovering'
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

  return jsonb_build_object(
    'board_id', source_board.id,
    'command_id', queued_command.id,
    'status', queued_command.status
  );
end;
$$;

create or replace function public.restore_current_board_to_device_from_app(
  p_device_id uuid,
  p_request_id uuid default gen_random_uuid()
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  return public.restore_owned_board_to_device_from_app(
    p_target_device_id => p_device_id,
    p_source_board_id => null,
    p_request_id => p_request_id
  );
end;
$$;

revoke all on function public.create_device_onboarding_session(text, text, time, text, uuid) from public;
grant execute on function public.create_device_onboarding_session(text, text, time, text, uuid) to authenticated;

revoke all on function public.restore_owned_board_to_device_from_app(uuid, uuid, uuid) from public;
grant execute on function public.restore_owned_board_to_device_from_app(uuid, uuid, uuid) to authenticated;

revoke all on function public.restore_current_board_to_device_from_app(uuid, uuid) from public;
grant execute on function public.restore_current_board_to_device_from_app(uuid, uuid) to authenticated;

commit;
