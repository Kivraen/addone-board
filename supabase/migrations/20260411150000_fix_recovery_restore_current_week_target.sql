create or replace function public.restore_current_board_to_device_from_app(
  p_device_id uuid,
  p_request_id uuid default gen_random_uuid()
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  target_device public.devices;
  target_board public.boards;
  target_habit_era public.board_habit_eras;
  logical_today date;
  current_week_start date;
  today_row integer;
  board_days jsonb;
  current_weekly_target integer;
  visible_week_targets jsonb;
  settings_payload jsonb;
  queued_command public.device_commands;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can restore a board to this device.';
  end if;

  select *
  into target_device
  from public.devices devices
  where devices.id = p_device_id
  for update;

  if not found then
    raise exception 'Device not found.';
  end if;

  if target_device.board_id is null then
    raise exception 'Device is not attached to a board.';
  end if;

  select *
  into target_board
  from public.boards boards
  where boards.id = target_device.board_id
    and boards.owner_user_id = auth.uid()
  for update;

  if not found then
    raise exception 'Board not found.';
  end if;

  select *
  into target_habit_era
  from public.board_habit_eras eras
  where eras.board_id = target_board.id
    and eras.history_era = coalesce(target_board.active_history_era, 1);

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
      on states.device_id = target_device.id
     and states.history_era = coalesce(target_board.active_history_era, 1)
     and states.local_date = (
       current_week_start
       - (week_offsets.week_index * 7)
       + day_offsets.day_index
     )
    group by week_offsets.week_index
  ) as week_payload;

  current_weekly_target := public.resolve_board_weekly_target_for_week(
    target_board.id,
    coalesce(target_board.active_history_era, 1),
    current_week_start,
    coalesce(target_habit_era.weekly_target, target_device.weekly_target)
  );

  select jsonb_agg(
           public.resolve_board_weekly_target_for_week(
             target_board.id,
             coalesce(target_board.active_history_era, 1),
             current_week_start - (week_offsets.week_index * 7),
             coalesce(target_habit_era.weekly_target, target_device.weekly_target)
           )
           order by week_offsets.week_index
         )
  into visible_week_targets
  from generate_series(0, 20) as week_offsets(week_index);

  settings_payload := jsonb_strip_nulls(
    jsonb_build_object(
      'ambient_auto', target_device.ambient_auto,
      'brightness', target_device.brightness,
      'day_reset_time', target_device.day_reset_time,
      'name', coalesce(target_habit_era.habit_name, target_device.name),
      'palette_custom', coalesce(target_device.palette_custom, '{}'::jsonb),
      'palette_preset', target_device.palette_preset,
      'reward_enabled', target_device.reward_enabled,
      'reward_trigger', target_device.reward_trigger,
      'reward_type', target_device.reward_type,
      'timezone', target_device.timezone,
      'weekly_target', greatest(1, least(coalesce(current_weekly_target, target_habit_era.weekly_target, target_device.weekly_target, 1), 7))
    )
  );

  queued_command := public.queue_device_command(
    p_device_id => p_device_id,
    p_kind => 'restore_board_backup',
    p_payload => jsonb_strip_nulls(
      jsonb_build_object(
        'board_id', target_board.id,
        'board_days', coalesce(board_days, '[]'::jsonb),
        'current_week_start', current_week_start,
        'today_row', today_row,
        'week_targets', visible_week_targets,
        'settings', settings_payload,
        'history_era', coalesce(target_board.active_history_era, 1),
        'habit_started_on_local', target_habit_era.habit_started_on_local,
        'source_snapshot_revision', greatest(coalesce(target_device.last_runtime_revision, 0), 0)
      )
    ),
    p_request_key => coalesce(p_request_id::text, gen_random_uuid()::text)
  );

  return jsonb_build_object(
    'board_id', target_board.id,
    'command_id', queued_command.id,
    'status', queued_command.status
  );
end;
$$;
