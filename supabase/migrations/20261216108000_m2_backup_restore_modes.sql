-- Board modes, follow-ups part 4: backup and restore.
--
-- * board_backup_is_valid(board_days, today_row, settings, week_targets)
--   (same signature, grants): week targets 0..7 (0 = no goal). Backups of a
--   Simple board are listed and restorable again.
-- * board_backup_modes_are_valid(settings, day_log): settings.recipe and
--   settings.anchor_date when present, and the day log. Backups already
--   store the day log (column day_log) and the board's recipe and anchor
--   (settings.recipe, settings.anchor_date, written by the snapshot).
-- * restore_board_backup_to_device, restore_owned_board_to_device_from_app
--   (and restore_current_board_to_device_from_app through it), same
--   signatures and grants; restore_board_snapshot_to_device_from_app gains
--   p_day_log jsonb default null at the end (dropped and recreated, grants
--   as before: anon, authenticated, service_role). Each sets the restored
--   habit's recipe (from the backup or snapshot settings, else the habit's)
--   and sends restore_board_backup with recipe, anchor_date and day_log to a
--   board with a recipe engine. A board without one gets a Weekly-goal
--   payload: week targets 1..7 (0 -> the board's remembered goal), settings
--   without recipe keys, no recipe, anchor_date or day_log.
-- * restore_owned_board_to_device_from_app builds the day log from the
--   cloud's days (board_day_log_from_states) and week targets with 0 for
--   weeks without a goal.

begin;

drop function if exists public.restore_board_snapshot_to_device_from_app(uuid, uuid, jsonb, date, integer, jsonb, bigint, uuid, jsonb, date);

create or replace function public.board_backup_is_valid(p_board_days jsonb, p_today_row integer, p_settings jsonb DEFAULT '{}'::jsonb, p_week_targets jsonb DEFAULT NULL::jsonb)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select
    jsonb_typeof(p_board_days) = 'array'
    and jsonb_array_length(p_board_days) = 21
    and not exists (
      select 1
      from jsonb_array_elements(p_board_days) as week(value)
      where case
        when jsonb_typeof(week.value) <> 'array' then true
        when jsonb_array_length(week.value) <> 7 then true
        else exists(
          select 1
          from jsonb_array_elements(week.value) as day(value)
          where jsonb_typeof(day.value) <> 'boolean'
        )
      end
    )
    and p_today_row between 0 and 6
    and jsonb_typeof(coalesce(p_settings, '{}'::jsonb)) = 'object'
    and public.runtime_week_targets_json_is_valid(p_week_targets)
$function$;

create or replace function public.board_backup_modes_are_valid(p_settings jsonb, p_day_log jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select
    (
      coalesce(p_settings, '{}'::jsonb) -> 'recipe' is null
      or public.board_recipe_is_valid(p_settings -> 'recipe')
    )
    and (
      coalesce(p_settings, '{}'::jsonb) -> 'anchor_date' is null
      or (
        jsonb_typeof(p_settings -> 'anchor_date') = 'string'
        and (p_settings ->> 'anchor_date') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        and to_char(to_date(p_settings ->> 'anchor_date', 'YYYY-MM-DD'), 'YYYY-MM-DD') = p_settings ->> 'anchor_date'
      )
    )
    and public.day_log_json_is_valid(p_day_log)
$$;

-- The restore_board_backup payload for the board that receives it. A board
-- with a recipe engine gets recipe, anchor_date and day_log. A board without
-- one gets what it understands: week targets 1..7 (0, no goal, becomes the
-- remembered goal) and settings without the recipe keys.
create or replace function public.board_restore_payload_for_device(
  p_payload jsonb,
  p_recipe_engine integer,
  p_recipe jsonb,
  p_anchor_date date,
  p_day_log jsonb,
  p_remembered_weekly_target integer
)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select case
    when coalesce(p_recipe_engine, 0) >= 1 then
      -- Not stripped as a whole: the recipe's own "goal": null stays.
      p_payload
      || jsonb_strip_nulls(jsonb_build_object('anchor_date', p_anchor_date, 'day_log', p_day_log))
      || case when p_recipe is not null then jsonb_build_object('recipe', p_recipe) else '{}'::jsonb end
    else
      jsonb_strip_nulls(
        p_payload
        || jsonb_build_object(
          'week_targets', public.board_week_targets_for_engine(p_payload -> 'week_targets', 0, p_remembered_weekly_target),
          'settings', coalesce(p_payload -> 'settings', '{}'::jsonb) - 'recipe' - 'recipe_caps' - 'anchor_date' - 'recipe_fallback'
        )
      )
  end
$$;

-- The restored habit takes the restored recipe (when there is one). A board
-- without a recipe engine is brought to Weekly goal by its next snapshot.
create or replace function public.board_restore_set_era_recipe(p_board_id uuid, p_history_era integer, p_recipe jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  update public.board_habit_eras eras
  set
    recipe = p_recipe,
    recipe_requested_at = clock_timestamp()
  where p_recipe is not null
    and public.board_recipe_is_valid(p_recipe)
    and eras.board_id = p_board_id
    and eras.history_era = p_history_era
    and eras.recipe is distinct from p_recipe
$$;

create or replace function public.board_settings_anchor_date(p_settings jsonb)
returns date
language sql
immutable
set search_path = public
as $$
  select case
    when (p_settings ->> 'anchor_date') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then (p_settings ->> 'anchor_date')::date
  end
$$;

revoke all on function public.board_backup_modes_are_valid(jsonb, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.board_restore_payload_for_device(jsonb, integer, jsonb, date, jsonb, integer) from public, anon, authenticated, service_role;
revoke all on function public.board_restore_set_era_recipe(uuid, integer, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.board_settings_anchor_date(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.board_backup_modes_are_valid(jsonb, jsonb) to public, anon, authenticated, service_role;
grant execute on function public.board_restore_payload_for_device(jsonb, integer, jsonb, date, jsonb, integer) to service_role;
grant execute on function public.board_restore_set_era_recipe(uuid, integer, jsonb) to service_role;
grant execute on function public.board_settings_anchor_date(jsonb) to service_role;

create or replace function public.restore_board_backup_to_device(p_backup_id uuid, p_device_id uuid, p_request_id uuid DEFAULT gen_random_uuid())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  queued_command public.device_commands;
  target_device public.devices;
  target_backup public.board_backups;
  target_habit_era public.board_habit_eras;
  previous_board_id uuid;
  restored_recipe jsonb;
  restored_anchor date;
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

  if not public.board_backup_modes_are_valid(target_backup.settings, target_backup.day_log) then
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

  -- Board modes: the backup's recipe (the board's, when it sent one) and
  -- anchor, else the habit's.
  restored_recipe := case
    when public.board_recipe_is_valid(target_backup.settings -> 'recipe') then target_backup.settings -> 'recipe'
    else target_habit_era.recipe
  end;
  restored_anchor := coalesce(
    public.board_settings_anchor_date(target_backup.settings),
    public.board_habit_era_anchor_date(target_backup.board_id, target_backup.history_era, target_device.id)
  );
  perform public.board_restore_set_era_recipe(target_backup.board_id, target_backup.history_era, restored_recipe);

  queued_command := public.queue_device_command(
    p_device_id => p_device_id,
    p_kind => 'restore_board_backup',
    p_payload => public.board_restore_payload_for_device(jsonb_strip_nulls(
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
    ), target_device.recipe_engine, restored_recipe, restored_anchor, target_backup.day_log, target_device.weekly_target),
    p_request_key => coalesce(p_request_id::text, gen_random_uuid()::text)
  );

  return jsonb_build_object(
    'board_id', target_backup.board_id,
    'command_id', queued_command.id,
    'status', queued_command.status
  );
end;
$function$;

create function public.restore_board_snapshot_to_device_from_app(p_device_id uuid, p_board_id uuid, p_board_days jsonb, p_current_week_start date, p_today_row integer, p_settings jsonb, p_source_snapshot_revision bigint DEFAULT 0, p_request_id uuid DEFAULT gen_random_uuid(), p_week_targets jsonb DEFAULT NULL::jsonb, p_habit_started_on_local date DEFAULT NULL::date, p_day_log jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  target_device public.devices;
  target_board public.boards;
  target_habit_era public.board_habit_eras;
  queued_command public.device_commands;
  previous_board_id uuid;
  normalized_day_log jsonb := case when jsonb_typeof(p_day_log) = 'null' then null else p_day_log end;
  restored_recipe jsonb;
  restored_anchor date;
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

  if not public.board_backup_modes_are_valid(p_settings, normalized_day_log)
    or (
      normalized_day_log is not null
      and (normalized_day_log ->> 'end')::date is distinct from p_current_week_start + p_today_row
    )
  then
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

  restored_recipe := case
    when public.board_recipe_is_valid(p_settings -> 'recipe') then p_settings -> 'recipe'
    else target_habit_era.recipe
  end;
  restored_anchor := coalesce(
    public.board_settings_anchor_date(p_settings),
    public.board_habit_era_anchor_date(target_board.id, coalesce(target_board.active_history_era, 1), target_device.id)
  );
  perform public.board_restore_set_era_recipe(target_board.id, coalesce(target_board.active_history_era, 1), restored_recipe);

  queued_command := public.queue_device_command(
    p_device_id => p_device_id,
    p_kind => 'restore_board_backup',
    p_payload => public.board_restore_payload_for_device(jsonb_strip_nulls(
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
    ), target_device.recipe_engine, restored_recipe, restored_anchor, normalized_day_log, target_device.weekly_target),
    p_request_key => coalesce(p_request_id::text, gen_random_uuid()::text)
  );

  return jsonb_build_object(
    'board_id', target_board.id,
    'command_id', queued_command.id,
    'status', queued_command.status
  );
end;
$function$;

create or replace function public.restore_owned_board_to_device_from_app(p_target_device_id uuid, p_source_board_id uuid DEFAULT NULL::uuid, p_request_id uuid DEFAULT gen_random_uuid())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  restored_anchor date;
  restored_day_log jsonb;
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
           -- Board modes: 0 for a week with no goal (Simple).
           coalesce(public.resolve_board_goal_for_week(
             source_board.id,
             coalesce(source_board.active_history_era, 1),
             current_week_start - (week_offsets.week_index * 7),
             case
               when source_habit_era.recipe ->> 'id' = 'simple' then null
               else greatest(1, least(coalesce(source_habit_era.weekly_target, source_truth_device.weekly_target, 1), 7))
             end
           ), 0)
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

  restored_day_log := public.board_day_log_from_states(
    source_truth_device.id,
    coalesce(source_board.active_history_era, 1),
    logical_today
  );
  restored_anchor := least(
    public.board_habit_era_anchor_date(source_board.id, coalesce(source_board.active_history_era, 1), source_truth_device.id),
    logical_today
  );

  queued_command := public.queue_device_command(
    p_device_id => target_device.id,
    p_kind => 'restore_board_backup',
    p_payload => public.board_restore_payload_for_device(jsonb_strip_nulls(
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
    ), target_device.recipe_engine, source_habit_era.recipe, restored_anchor, restored_day_log, target_device.weekly_target),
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

revoke all on function public.restore_board_snapshot_to_device_from_app(uuid, uuid, jsonb, date, integer, jsonb, bigint, uuid, jsonb, date, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.restore_board_snapshot_to_device_from_app(uuid, uuid, jsonb, date, integer, jsonb, bigint, uuid, jsonb, date, jsonb) to anon, authenticated, service_role;

commit;
