begin;

create or replace function public.board_days_json_is_valid(
  p_board_days jsonb
)
returns boolean
language sql
immutable
as $$
  select
    jsonb_typeof(p_board_days) = 'array'
    and jsonb_array_length(p_board_days) = 21
    and not exists (
      select 1
      from jsonb_array_elements(p_board_days) as week_entry(value)
      where jsonb_typeof(week_entry.value) <> 'array'
        or jsonb_array_length(week_entry.value) <> 7
        or exists (
          select 1
          from jsonb_array_elements(week_entry.value) as day_entry(value)
          where jsonb_typeof(day_entry.value) <> 'boolean'
        )
    )
$$;

create or replace function public.queue_friend_celebration_from_device(
  p_hardware_uid text,
  p_device_auth_token text,
  p_source_local_date date,
  p_current_week_start date,
  p_today_row integer,
  p_weekly_target integer,
  p_board_days jsonb,
  p_palette_preset text,
  p_palette_custom jsonb default '{}'::jsonb,
  p_emitted_at text default null,
  p_week_targets jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  authenticated_device public.devices;
  active_history_era integer := 1;
  recipient record;
  expires_at timestamptz := now() + interval '60 seconds';
  emitted_at_text text := nullif(trim(coalesce(p_emitted_at, '')), '');
  emitted_at_key text := coalesce(emitted_at_text, to_char(timezone('UTC', now()), 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));
  expires_at_text text := to_char(timezone('UTC', expires_at), 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  normalized_week_targets jsonb := p_week_targets;
  current_habit_started_on_local date;
  queued_count integer := 0;
  command_request_key text;
begin
  if p_source_local_date is null then
    raise exception 'Source local date is required.';
  end if;

  if p_current_week_start is null then
    raise exception 'current_week_start is required.';
  end if;

  if p_today_row is null or p_today_row < 0 or p_today_row > 6 then
    raise exception 'today_row must be between 0 and 6.';
  end if;

  if p_weekly_target is null or p_weekly_target < 1 or p_weekly_target > 7 then
    raise exception 'weekly_target must be between 1 and 7.';
  end if;

  if jsonb_typeof(coalesce(p_palette_custom, '{}'::jsonb)) <> 'object' then
    raise exception 'palette_custom must be a JSON object.';
  end if;

  if not public.board_days_json_is_valid(p_board_days) then
    raise exception 'board_days must be a 21x7 boolean matrix.';
  end if;

  if not public.week_targets_json_is_valid(normalized_week_targets) then
    raise exception 'week_targets must be a 21-entry array of weekly targets between 1 and 7.';
  end if;

  authenticated_device := public.authenticate_device(p_hardware_uid, p_device_auth_token);
  active_history_era := coalesce(public.device_active_history_era(authenticated_device.id), 1);

  select habit_eras.habit_started_on_local
  into current_habit_started_on_local
  from public.board_habit_eras habit_eras
  where habit_eras.board_id = authenticated_device.board_id
    and habit_eras.history_era = active_history_era
  limit 1;

  if current_habit_started_on_local is null then
    current_habit_started_on_local := public.logical_local_date_for_timestamp(
      authenticated_device.created_at,
      authenticated_device.timezone,
      authenticated_device.day_reset_time
    );
  end if;

  for recipient in
    select distinct
      recipient_devices.id as recipient_device_id,
      coalesce(viewers.celebration_transition, 'column_wipe') as celebration_transition,
      coalesce(viewers.celebration_transition_speed, 'balanced') as celebration_transition_speed,
      coalesce(viewers.celebration_dwell_seconds, 15) as celebration_dwell_seconds
    from public.device_memberships viewers
    join public.device_memberships recipient_owners
      on recipient_owners.user_id = viewers.user_id
     and recipient_owners.role = 'owner'
     and recipient_owners.status = 'approved'
    join public.devices recipient_devices
      on recipient_devices.id = recipient_owners.device_id
    where viewers.device_id = authenticated_device.id
      and viewers.role = 'viewer'
      and viewers.status = 'approved'
      and viewers.celebration_enabled = true
      and recipient_devices.id <> authenticated_device.id
      and recipient_devices.last_seen_at >= now() - interval '2 minutes'
  loop
    command_request_key := format(
      'friend-celebration:%s:%s:%s:%s',
      recipient.recipient_device_id,
      authenticated_device.id,
      p_source_local_date::text,
      emitted_at_key
    );

    update public.device_commands commands
    set
      status = 'cancelled',
      last_error = 'Superseded by a newer friend celebration.'
    where commands.device_id = recipient.recipient_device_id
      and commands.status in ('queued', 'delivered')
      and commands.kind = 'play_friend_celebration';

    perform public.queue_device_command(
      p_device_id => recipient.recipient_device_id,
      p_kind => 'play_friend_celebration',
      p_payload => jsonb_strip_nulls(
        jsonb_build_object(
          'source_device_id', authenticated_device.id,
          'source_local_date', p_source_local_date::text,
          'expires_at', expires_at_text,
          'current_week_start', p_current_week_start::text,
          'today_row', p_today_row,
          'weekly_target', p_weekly_target,
          'week_targets', normalized_week_targets,
          'habit_started_on_local', current_habit_started_on_local,
          'board_days', p_board_days,
          'palette_preset', coalesce(nullif(trim(coalesce(p_palette_preset, '')), ''), 'classic'),
          'palette_custom', coalesce(p_palette_custom, '{}'::jsonb),
          'emitted_at', emitted_at_key,
          'transition_style', recipient.celebration_transition,
          'transition_speed', recipient.celebration_transition_speed,
          'dwell_seconds', recipient.celebration_dwell_seconds
        )
      ),
      p_request_key => command_request_key
    );

    queued_count := queued_count + 1;
  end loop;

  update public.devices devices
  set
    last_seen_at = now(),
    last_sync_at = now()
  where devices.id = authenticated_device.id;

  return jsonb_build_object(
    'queued_count', queued_count,
    'expires_at', expires_at_text
  );
end;
$$;

commit;
