begin;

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
  recipient record;
  expires_at timestamptz := now() + interval '60 seconds';
  emitted_at_text text := nullif(trim(coalesce(p_emitted_at, '')), '');
  expires_at_text text := to_char(timezone('UTC', expires_at), 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  normalized_week_targets jsonb := p_week_targets;
  current_habit_started_on_local date;
  queued_count integer := 0;
  command_request_key text;
  queued_command public.device_commands;
begin
  if p_source_local_date is null then
    raise exception 'Source local date is required.';
  end if;

  if p_today_row is null or p_today_row < 0 or p_today_row > 6 then
    raise exception 'today_row must be between 0 and 6.';
  end if;

  if p_weekly_target is null or p_weekly_target < 1 or p_weekly_target > 7 then
    raise exception 'weekly_target must be between 1 and 7.';
  end if;

  if p_board_days is null or jsonb_typeof(p_board_days) <> 'array' then
    raise exception 'board_days must be a JSON array.';
  end if;

  if not public.week_targets_json_is_valid(normalized_week_targets) then
    raise exception 'week_targets must be a 21-entry array of weekly targets between 1 and 7.';
  end if;

  authenticated_device := public.authenticate_device(p_hardware_uid, p_device_auth_token);

  select habit_eras.habit_started_on_local
  into current_habit_started_on_local
  from public.board_habit_eras habit_eras
  where habit_eras.board_id = authenticated_device.board_id
    and habit_eras.history_era = authenticated_device.active_history_era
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
      'friend-celebration:%s:%s:%s',
      recipient.recipient_device_id,
      authenticated_device.id,
      p_source_local_date::text
    );

    select *
    into queued_command
    from public.device_commands commands
    where commands.request_key = command_request_key;

    if found then
      queued_count := queued_count + 1;
      continue;
    end if;

    update public.device_commands commands
    set
      status = 'cancelled',
      last_error = 'Superseded by a newer friend celebration.'
    where commands.device_id = recipient.recipient_device_id
      and commands.status in ('queued', 'delivered')
      and commands.kind = 'play_friend_celebration';

    begin
      insert into public.device_commands (
        device_id,
        kind,
        payload,
        requested_by_user_id,
        request_key
      )
      values (
        recipient.recipient_device_id,
        'play_friend_celebration',
        jsonb_strip_nulls(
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
            'emitted_at', coalesce(emitted_at_text, to_char(timezone('UTC', now()), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
            'transition_style', recipient.celebration_transition,
            'transition_speed', recipient.celebration_transition_speed,
            'dwell_seconds', recipient.celebration_dwell_seconds
          )
        ),
        null,
        command_request_key
      )
      returning * into queued_command;
    exception
      when unique_violation then
        select *
        into queued_command
        from public.device_commands commands
        where commands.request_key = command_request_key;
    end;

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
