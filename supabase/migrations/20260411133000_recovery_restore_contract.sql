begin;

alter table public.device_onboarding_sessions
  add column if not exists flow_kind text not null default 'onboarding';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'device_onboarding_sessions_flow_kind_check'
      and conrelid = 'public.device_onboarding_sessions'::regclass
  ) then
    alter table public.device_onboarding_sessions
      add constraint device_onboarding_sessions_flow_kind_check
      check (flow_kind in ('onboarding', 'recovery'));
  end if;
end
$$;

create index if not exists device_onboarding_sessions_user_flow_status_idx
  on public.device_onboarding_sessions (user_id, flow_kind, status, created_at desc);

update public.device_onboarding_sessions sessions
set flow_kind = 'recovery'
where sessions.flow_kind = 'onboarding'
  and sessions.status = 'claimed'
  and sessions.finalized_at is null
  and sessions.device_id is not null
  and exists (
    select 1
    from public.devices devices
    join public.device_memberships memberships
      on memberships.device_id = devices.id
     and memberships.user_id = sessions.user_id
     and memberships.role = 'owner'
     and memberships.status = 'approved'
    where devices.id = sessions.device_id
      and devices.recovery_state = 'recovering'
  );

drop function if exists public.create_device_onboarding_session(text, text, time);
drop function if exists public.create_device_onboarding_session(text, text, time, text);

create or replace function public.create_device_onboarding_session(
  p_hardware_profile_hint text default null,
  p_bootstrap_timezone text default null,
  p_bootstrap_day_reset_time time default '00:00:00',
  p_flow_kind text default 'onboarding'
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
  normalized_flow_kind text := case
    when nullif(trim(coalesce(p_flow_kind, '')), '') = 'recovery' then 'recovery'
    else 'onboarding'
  end;
begin
  if current_user_id is null then
    raise exception 'Authentication required.';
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
    flow_kind
  )
  values (
    current_user_id,
    nullif(trim(coalesce(p_hardware_profile_hint, '')), ''),
    public.hash_claim_token(claim_token),
    upper(substr(claim_token, 1, 6)),
    normalized_bootstrap_timezone,
    coalesce(p_bootstrap_day_reset_time, '00:00:00'::time),
    normalized_flow_kind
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

create or replace function public.restore_board_snapshot_to_device_from_app(
  p_device_id uuid,
  p_board_id uuid,
  p_board_days jsonb,
  p_current_week_start date,
  p_today_row integer,
  p_settings jsonb,
  p_source_snapshot_revision bigint default 0,
  p_request_id uuid default gen_random_uuid(),
  p_week_targets jsonb default null,
  p_habit_started_on_local date default null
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
  queued_command public.device_commands;
  previous_board_id uuid;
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

  select *
  into target_board
  from public.boards boards
  where boards.id = p_board_id
    and boards.owner_user_id = auth.uid()
  for update;

  if not found then
    raise exception 'Board not found.';
  end if;

  if not public.board_backup_is_valid(p_board_days, p_today_row, p_settings, p_week_targets) then
    raise exception 'The provided board snapshot is invalid.';
  end if;

  select *
  into target_habit_era
  from public.board_habit_eras eras
  where eras.board_id = target_board.id
    and eras.history_era = coalesce(target_board.active_history_era, 1);

  previous_board_id := target_device.board_id;

  update public.devices devices
  set board_id = null
  where devices.board_id = target_board.id
    and devices.id <> target_device.id;

  update public.devices devices
  set
    board_id = target_board.id,
    recovery_state = 'recovering'
  where devices.id = target_device.id
  returning * into target_device;

  if previous_board_id is not null and previous_board_id <> target_board.id then
    perform public.archive_board_if_orphaned(previous_board_id);
  end if;

  update public.boards boards
  set archived_at = null
  where boards.id = target_board.id;

  queued_command := public.queue_device_command(
    p_device_id => p_device_id,
    p_kind => 'restore_board_backup',
    p_payload => jsonb_strip_nulls(
      jsonb_build_object(
        'board_id', target_board.id,
        'board_days', p_board_days,
        'current_week_start', p_current_week_start,
        'today_row', p_today_row,
        'week_targets', p_week_targets,
        'settings', coalesce(p_settings, '{}'::jsonb),
        'history_era', coalesce(target_board.active_history_era, 1),
        'habit_started_on_local', coalesce(p_habit_started_on_local, target_habit_era.habit_started_on_local),
        'source_snapshot_revision', greatest(coalesce(p_source_snapshot_revision, 0), 0)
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
      'weekly_target', greatest(1, least(coalesce(target_device.weekly_target, target_habit_era.weekly_target, 1), 7))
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

create or replace function public.restore_board_backup_to_device(
  p_backup_id uuid,
  p_device_id uuid,
  p_request_id uuid default gen_random_uuid()
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  queued_command public.device_commands;
  target_device public.devices;
  target_backup public.board_backups;
  target_habit_era public.board_habit_eras;
  previous_board_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can restore a board backup to this device.';
  end if;

  select *
  into target_device
  from public.devices devices
  where devices.id = p_device_id
  for update;

  if not found then
    raise exception 'Device not found.';
  end if;

  select *
  into target_backup
  from public.board_backups backups
  where backups.id = p_backup_id
  for update;

  if not found then
    raise exception 'Board backup not found.';
  end if;

  if not exists (
    select 1
    from public.boards boards
    where boards.id = target_backup.board_id
      and boards.owner_user_id = auth.uid()
      and boards.active_history_era = target_backup.history_era
  ) then
    raise exception 'You do not have access to that board backup.';
  end if;

  if not public.board_backup_is_valid(target_backup.board_days, target_backup.today_row, target_backup.settings, target_backup.week_targets) then
    raise exception 'The requested board backup is invalid.';
  end if;

  select *
  into target_habit_era
  from public.board_habit_eras eras
  where eras.board_id = target_backup.board_id
    and eras.history_era = target_backup.history_era;

  previous_board_id := target_device.board_id;

  update public.devices devices
  set board_id = null
  where devices.board_id = target_backup.board_id
    and devices.id <> target_device.id;

  update public.devices devices
  set
    board_id = target_backup.board_id,
    recovery_state = 'recovering'
  where devices.id = target_device.id
  returning * into target_device;

  if previous_board_id is not null and previous_board_id <> target_backup.board_id then
    perform public.archive_board_if_orphaned(previous_board_id);
  end if;

  update public.boards boards
  set archived_at = null
  where boards.id = target_backup.board_id;

  queued_command := public.queue_device_command(
    p_device_id => p_device_id,
    p_kind => 'restore_board_backup',
    p_payload => jsonb_strip_nulls(
      jsonb_build_object(
        'backup_id', target_backup.id,
        'board_id', target_backup.board_id,
        'board_days', target_backup.board_days,
        'current_week_start', target_backup.current_week_start,
        'today_row', target_backup.today_row,
        'week_targets', target_backup.week_targets,
        'settings', target_backup.settings,
        'history_era', target_backup.history_era,
        'habit_started_on_local', target_habit_era.habit_started_on_local,
        'source_snapshot_revision', target_backup.source_snapshot_revision
      )
    ),
    p_request_key => coalesce(p_request_id::text, gen_random_uuid()::text)
  );

  return jsonb_build_object(
    'board_id', target_backup.board_id,
    'command_id', queued_command.id,
    'status', queued_command.status
  );
end;
$$;

revoke all on function public.create_device_onboarding_session(text, text, time, text) from public;
grant execute on function public.create_device_onboarding_session(text, text, time, text) to authenticated;

revoke all on function public.restore_board_snapshot_to_device_from_app(uuid, uuid, jsonb, date, integer, jsonb, bigint, uuid, jsonb, date) from public;
grant execute on function public.restore_board_snapshot_to_device_from_app(uuid, uuid, jsonb, date, integer, jsonb, bigint, uuid, jsonb, date) to authenticated;

revoke all on function public.restore_current_board_to_device_from_app(uuid, uuid) from public;
grant execute on function public.restore_current_board_to_device_from_app(uuid, uuid) to authenticated;

commit;
