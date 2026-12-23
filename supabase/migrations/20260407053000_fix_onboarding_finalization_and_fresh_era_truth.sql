begin;

alter table public.device_onboarding_sessions
  add column if not exists finalized_at timestamptz;

create index if not exists device_onboarding_sessions_user_claimed_unfinalized_idx
  on public.device_onboarding_sessions (user_id, status, finalized_at, created_at desc);

update public.device_onboarding_sessions sessions
set finalized_at = coalesce(sessions.finalized_at, sessions.updated_at, sessions.claimed_at, sessions.created_at, now())
where sessions.status = 'claimed'
  and sessions.finalized_at is null
  and coalesce(sessions.claimed_at, sessions.created_at) < now() - interval '5 minutes';

create or replace function public.complete_device_onboarding_session(
  p_session_id uuid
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

  select *
  into current_session
  from public.device_onboarding_sessions sessions
  where sessions.id = p_session_id
    and sessions.user_id = current_user_id
  for update;

  if not found then
    raise exception 'Onboarding session not found.';
  end if;

  if current_session.status <> 'claimed' then
    raise exception 'Only claimed onboarding sessions can be finalized.';
  end if;

  update public.device_onboarding_sessions sessions
  set finalized_at = coalesce(sessions.finalized_at, now())
  where sessions.id = current_session.id
  returning * into current_session;

  return current_session;
end;
$$;

revoke all on function public.complete_device_onboarding_session(uuid) from public;
grant execute on function public.complete_device_onboarding_session(uuid) to authenticated;

create or replace function public.update_active_habit_metadata_from_app(
  p_device_id uuid,
  p_habit_name text,
  p_daily_minimum text,
  p_weekly_target integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  target_device public.devices;
  active_history_era integer;
  current_history_era_started_at timestamptz;
  current_habit_started_on_local date;
  current_week_start date;
  current_era_weekly_target integer;
  current_era_has_recorded_days boolean := false;
  command_id uuid := null;
  command_status text := null;
  normalized_habit_name text := coalesce(nullif(btrim(coalesce(p_habit_name, '')), ''), 'Habit Name');
  normalized_daily_minimum text := nullif(btrim(coalesce(p_daily_minimum, '')), '');
  previous_device_name text;
  previous_weekly_target integer;
  queued_command public.device_commands;
  settings_payload jsonb := '{}'::jsonb;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can update habit metadata for this device.';
  end if;

  if p_weekly_target is null or p_weekly_target < 1 or p_weekly_target > 7 then
    raise exception 'Weekly target must be between 1 and 7.';
  end if;

  select devices.*
  into target_device
  from public.devices devices
  where devices.id = p_device_id
  for update;

  if not found then
    raise exception 'Device not found.';
  end if;

  if target_device.board_id is null then
    raise exception 'Device is missing its board.';
  end if;

  previous_device_name := nullif(trim(coalesce(target_device.name, '')), '');
  previous_weekly_target := greatest(1, least(coalesce(target_device.weekly_target, 1), 7));

  select
    coalesce(boards.active_history_era, 1),
    coalesce(boards.history_era_started_at, target_device.created_at, now())
  into
    active_history_era,
    current_history_era_started_at
  from public.boards boards
  where boards.id = target_device.board_id;

  if not found then
    active_history_era := 1;
    current_history_era_started_at := coalesce(target_device.created_at, now());
  end if;

  select
    habit_eras.weekly_target,
    habit_eras.habit_started_on_local
  into
    current_era_weekly_target,
    current_habit_started_on_local
  from public.board_habit_eras habit_eras
  where habit_eras.board_id = target_device.board_id
    and habit_eras.history_era = active_history_era;

  current_era_weekly_target := greatest(
    1,
    least(
      coalesce(current_era_weekly_target, previous_weekly_target, 1),
      7
    )
  );

  if current_habit_started_on_local is null then
    current_habit_started_on_local := public.logical_local_date_for_timestamp(
      current_history_era_started_at,
      target_device.timezone,
      target_device.day_reset_time
    );
  end if;

  current_week_start := public.history_week_start(
    public.logical_local_date_for_timestamp(
      now(),
      target_device.timezone,
      target_device.day_reset_time
    ),
    target_device.week_start
  );

  select exists (
    select 1
    from public.device_day_states states
    where states.device_id = p_device_id
      and states.history_era = active_history_era
  )
  into current_era_has_recorded_days;

  if not current_era_has_recorded_days then
    current_era_weekly_target := p_weekly_target;
  end if;

  update public.devices devices
  set
    name = normalized_habit_name,
    weekly_target = p_weekly_target
  where devices.id = p_device_id
  returning * into target_device;

  insert into public.board_habit_eras (
    board_id,
    history_era,
    habit_name,
    daily_minimum,
    weekly_target,
    started_at,
    habit_started_on_local,
    ended_at
  )
  values (
    target_device.board_id,
    active_history_era,
    normalized_habit_name,
    normalized_daily_minimum,
    current_era_weekly_target,
    current_history_era_started_at,
    current_habit_started_on_local,
    null
  )
  on conflict (board_id, history_era)
  do update
  set
    habit_name = excluded.habit_name,
    daily_minimum = excluded.daily_minimum,
    weekly_target = excluded.weekly_target,
    started_at = excluded.started_at,
    habit_started_on_local = coalesce(public.board_habit_eras.habit_started_on_local, excluded.habit_started_on_local),
    ended_at = null;

  if not current_era_has_recorded_days then
    perform public.persist_visible_week_targets_for_history_era(
      target_device.board_id,
      active_history_era,
      current_week_start,
      to_jsonb(array_fill(p_weekly_target, array[21])),
      p_weekly_target
    );
  elsif previous_weekly_target is distinct from p_weekly_target then
    insert into public.board_weekly_target_changes (
      board_id,
      history_era,
      effective_week_start,
      weekly_target
    )
    values (
      target_device.board_id,
      active_history_era,
      current_week_start,
      p_weekly_target
    )
    on conflict (board_id, history_era, effective_week_start)
    do update
    set
      weekly_target = excluded.weekly_target,
      updated_at = now();
  end if;

  if coalesce(previous_device_name, 'AddOne') is distinct from normalized_habit_name then
    settings_payload := settings_payload || jsonb_build_object('name', normalized_habit_name);
  end if;

  if previous_weekly_target is distinct from p_weekly_target then
    settings_payload := settings_payload || jsonb_build_object(
      'weekly_target', p_weekly_target,
      'weekly_target_effective_week_start', current_week_start
    );
  end if;

  if settings_payload <> '{}'::jsonb then
    queued_command := public.queue_device_command(
      p_device_id => p_device_id,
      p_kind => 'apply_device_settings',
      p_payload => settings_payload
    );

    command_id := queued_command.id;
    command_status := queued_command.status;
  end if;

  return jsonb_build_object(
    'command_id', command_id,
    'current_week_start', current_week_start,
    'daily_minimum', normalized_daily_minimum,
    'device_id', target_device.id,
    'habit_name', normalized_habit_name,
    'habit_started_on_local', current_habit_started_on_local,
    'history_era', active_history_era,
    'status', command_status,
    'weekly_target', p_weekly_target
  );
end;
$$;

commit;
