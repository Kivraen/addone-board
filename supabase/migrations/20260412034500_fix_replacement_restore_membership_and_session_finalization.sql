begin;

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
$$;

insert into public.device_memberships (
  device_id,
  user_id,
  role,
  status,
  approved_by_user_id,
  approved_at
)
select
  devices.id,
  boards.owner_user_id,
  'owner',
  'approved',
  boards.owner_user_id,
  now()
from public.devices devices
join public.boards boards
  on boards.id = devices.board_id
left join public.device_memberships memberships
  on memberships.device_id = devices.id
 and memberships.user_id = boards.owner_user_id
where devices.board_id is not null
  and (
    memberships.device_id is null
    or memberships.status <> 'approved'
  )
on conflict (device_id, user_id) do update
set
  role = 'owner',
  status = 'approved',
  approved_by_user_id = coalesce(public.device_memberships.approved_by_user_id, excluded.approved_by_user_id),
  approved_at = coalesce(public.device_memberships.approved_at, excluded.approved_at);

commit;
