-- Board modes (recipes), cloud part 4 of 5: choosing a mode from the app.
--
-- Both functions keep their signatures and grants (create or replace).
--
-- update_active_habit_metadata_from_app(p_device_id, p_habit_name,
--   p_daily_minimum, p_weekly_target, p_settings_patch)
-- is also the setup page's and the app's onboarding habit step.
--   * p_weekly_target null: Simple. Allowed only when the board reports a
--     recipe engine (devices.recipe_engine >= 1), otherwise
--     'This board needs a firmware update before it can use Simple.'
--     The remembered goal (devices.weekly_target) stays as it is.
--   * p_weekly_target 1..7: the goal number. The mode stays what it is,
--     unless p_settings_patch.recipe_id says otherwise. This is what keeps
--     an old app (which always sends 1..7) from turning a Simple board back
--     into Weekly goal when it only renames the habit. In Simple the number
--     is the remembered goal.
--   * p_settings_patch.recipe_id: optional, 'simple' or 'weekly_goal'. The
--     new app sends 'weekly_goal' to switch a Simple board to Goal.
--     'simple' with a number is Simple with that remembered goal. The key is
--     never forwarded to the board.
--   * A mode change sets the habit's recipe, writes the goal timeline from
--     this week (null for Simple, the number for Weekly goal; recorded days
--     are kept) and queues apply_board_recipe. A goal change in Weekly goal
--     keeps today's path (apply_device_settings with weekly_target). A goal
--     change in Simple is sent as apply_board_recipe (week goals stay 0).
--   * The answer keeps every key it had and adds recipe_id and
--     recipe_command_id. weekly_target in the answer is the goal number
--     (the remembered one in Simple), never null.
--
-- reset_device_history_from_app(p_device_id, p_habit_name, p_daily_minimum,
--   p_weekly_target, p_request_id) ("start a new habit"):
--   * p_weekly_target null: the new habit is Simple (recipe engine needed, as
--     above); 1..7: Weekly goal with that goal. A new habit is a new choice,
--     so the number picks Weekly goal here.
--   * The board gets reset_history as before (with the remembered goal); the
--     recipe follows from the first snapshot of the new habit
--     (reconciliation in upload_device_runtime_snapshot), so it carries the
--     board's new revision.

begin;

create or replace function public.update_active_habit_metadata_from_app(
  p_device_id uuid,
  p_habit_name text,
  p_daily_minimum text,
  p_weekly_target integer,
  p_settings_patch jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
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
  normalized_settings_patch jsonb := coalesce(p_settings_patch, '{}'::jsonb);
  previous_device_name text;
  previous_weekly_target integer;
  queued_command public.device_commands;
  settings_payload jsonb := '{}'::jsonb;
  intended_timezone text;
  intended_day_reset_time time;
  raw_day_reset_time text;
  -- Board modes.
  requested_recipe_id text := null;
  current_recipe jsonb;
  current_recipe_id text;
  wanted_recipe_id text;
  remembered_weekly_target integer;
  mode_changed boolean := false;
  recipe_command public.device_commands;
  recipe_command_id uuid := null;
  v_recipe_requested_at timestamptz;
  era_exists boolean := false;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can update habit metadata for this device.';
  end if;

  if p_weekly_target is not null and (p_weekly_target < 1 or p_weekly_target > 7) then
    raise exception 'Weekly target must be between 1 and 7.';
  end if;

  if jsonb_typeof(normalized_settings_patch) <> 'object' then
    raise exception 'settings_patch must be a JSON object.';
  end if;

  if normalized_settings_patch ? 'palette_custom'
    and jsonb_typeof(normalized_settings_patch -> 'palette_custom') <> 'object'
  then
    raise exception 'settings_patch.palette_custom must be a JSON object.';
  end if;

  if normalized_settings_patch ? 'recipe_id' then
    if jsonb_typeof(normalized_settings_patch -> 'recipe_id') <> 'string'
      or (normalized_settings_patch ->> 'recipe_id') not in ('simple', 'weekly_goal')
    then
      raise exception 'settings_patch.recipe_id must be simple or weekly_goal.';
    end if;
    requested_recipe_id := normalized_settings_patch ->> 'recipe_id';
  end if;

  if p_weekly_target is null then
    if requested_recipe_id = 'weekly_goal' then
      raise exception 'Weekly target must be between 1 and 7.';
    end if;
    requested_recipe_id := 'simple';
  end if;

  normalized_settings_patch :=
    normalized_settings_patch
    - 'name'
    - 'weekly_target'
    - 'weekly_target_effective_week_start'
    - 'recipe_id'
    - 'recipe'
    - 'recipe_caps'
    - 'anchor_date';
  settings_payload := normalized_settings_patch;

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

  if requested_recipe_id = 'simple' and coalesce(target_device.recipe_engine, 0) < 1 then
    raise exception 'This board needs a firmware update before it can use Simple.';
  end if;

  intended_timezone := coalesce(
    nullif(btrim(settings_payload ->> 'timezone'), ''),
    target_device.timezone,
    'UTC'
  );
  raw_day_reset_time := nullif(btrim(settings_payload ->> 'day_reset_time'), '');

  begin
    if raw_day_reset_time is null then
      intended_day_reset_time := coalesce(target_device.day_reset_time, '00:00:00'::time);
    else
      intended_day_reset_time := raw_day_reset_time::time;
    end if;
  exception
    when invalid_datetime_format or datetime_field_overflow then
      intended_day_reset_time := coalesce(target_device.day_reset_time, '00:00:00'::time);
  end;

  previous_device_name := nullif(trim(coalesce(target_device.name, '')), '');
  previous_weekly_target := greatest(1, least(coalesce(target_device.weekly_target, 1), 7));
  remembered_weekly_target := coalesce(p_weekly_target, previous_weekly_target);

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
    habit_eras.habit_started_on_local,
    habit_eras.recipe,
    habit_eras.recipe_requested_at,
    true
  into
    current_era_weekly_target,
    current_habit_started_on_local,
    current_recipe,
    v_recipe_requested_at,
    era_exists
  from public.board_habit_eras habit_eras
  where habit_eras.board_id = target_device.board_id
    and habit_eras.history_era = active_history_era;

  era_exists := coalesce(era_exists, false);
  current_recipe_id := coalesce(current_recipe ->> 'id', public.default_board_recipe() ->> 'id');
  wanted_recipe_id := coalesce(requested_recipe_id, current_recipe_id);
  -- A board without a recipe engine can only be Weekly goal: a carried-over
  -- Simple choice is not enforced on it, and nothing is sent but settings.
  mode_changed := wanted_recipe_id is distinct from current_recipe_id;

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
      intended_timezone,
      intended_day_reset_time
    );
  end if;

  current_week_start := public.history_week_start(
    public.logical_local_date_for_timestamp(
      now(),
      intended_timezone,
      intended_day_reset_time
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
    current_era_weekly_target := remembered_weekly_target;
  end if;

  if mode_changed or not era_exists then
    v_recipe_requested_at := now();
  end if;

  update public.devices devices
  set
    name = normalized_habit_name,
    weekly_target = remembered_weekly_target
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
    ended_at,
    recipe,
    recipe_requested_at
  )
  values (
    target_device.board_id,
    active_history_era,
    normalized_habit_name,
    normalized_daily_minimum,
    current_era_weekly_target,
    current_history_era_started_at,
    current_habit_started_on_local,
    null,
    public.board_recipe_for_id(wanted_recipe_id),
    v_recipe_requested_at
  )
  on conflict (board_id, history_era)
  do update
  set
    habit_name = excluded.habit_name,
    daily_minimum = excluded.daily_minimum,
    weekly_target = excluded.weekly_target,
    started_at = excluded.started_at,
    habit_started_on_local = coalesce(public.board_habit_eras.habit_started_on_local, excluded.habit_started_on_local),
    ended_at = null,
    recipe = excluded.recipe,
    recipe_requested_at = excluded.recipe_requested_at;

  -- The anchor the board will be sent (the stored start date wins).
  current_habit_started_on_local := public.board_habit_era_anchor_date(target_device.board_id, active_history_era, p_device_id);

  if not current_era_has_recorded_days then
    perform public.persist_visible_week_targets_for_history_era(
      target_device.board_id,
      active_history_era,
      current_week_start,
      to_jsonb(array_fill(case when wanted_recipe_id = 'simple' then 0 else remembered_weekly_target end, array[21])),
      remembered_weekly_target
    );
  elsif mode_changed then
    -- From this week on: no goal (Simple) or the goal (Weekly goal). Earlier
    -- weeks and every recorded day stay as they are.
    delete from public.board_weekly_target_changes changes
    where changes.board_id = target_device.board_id
      and changes.history_era = active_history_era
      and changes.effective_week_start > current_week_start;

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
      case when wanted_recipe_id = 'simple' then null else remembered_weekly_target end
    )
    on conflict (board_id, history_era, effective_week_start)
    do update
    set
      weekly_target = excluded.weekly_target,
      updated_at = now();
  elsif wanted_recipe_id = 'weekly_goal' and previous_weekly_target is distinct from remembered_weekly_target then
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
      remembered_weekly_target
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

  -- The goal number travels with apply_device_settings in Weekly goal (and to
  -- a board without a recipe engine), with apply_board_recipe otherwise.
  if previous_weekly_target is distinct from remembered_weekly_target
    and (coalesce(target_device.recipe_engine, 0) < 1 or (wanted_recipe_id = 'weekly_goal' and not mode_changed))
  then
    settings_payload := settings_payload || jsonb_build_object(
      'weekly_target', remembered_weekly_target,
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

  if coalesce(target_device.recipe_engine, 0) >= 1
    and (
      mode_changed
      or (wanted_recipe_id = 'simple' and previous_weekly_target is distinct from remembered_weekly_target)
    )
  then
    -- A newer choice replaces one the board has not picked up yet.
    update public.device_commands commands
    set
      status = 'cancelled',
      last_error = 'Superseded by a newer recipe request.'
    where commands.device_id = p_device_id
      and commands.status = 'queued'
      and commands.kind = 'apply_board_recipe';

    if not mode_changed then
      -- Same recipe, new remembered goal: a fresh request key for this send.
      v_recipe_requested_at := clock_timestamp();
      update public.board_habit_eras eras
      set recipe_requested_at = v_recipe_requested_at
      where eras.board_id = target_device.board_id
        and eras.history_era = active_history_era;
    end if;

    recipe_command := public.queue_device_command(
      p_device_id => p_device_id,
      p_kind => 'apply_board_recipe',
      p_payload => jsonb_build_object(
        'recipe', public.board_recipe_for_id(wanted_recipe_id),
        'anchor_date', current_habit_started_on_local,
        'weekly_target', remembered_weekly_target,
        'effective_week_start', current_week_start,
        'base_revision', target_device.last_runtime_revision
      ),
      -- The key carries the stored start, not the clamped anchor (third
      -- review), so the reconciliation finds this same choice.
      p_request_key => public.board_recipe_request_key(
        p_device_id,
        active_history_era,
        wanted_recipe_id,
        public.board_habit_era_start_date(target_device.board_id, active_history_era, p_device_id),
        v_recipe_requested_at,
        current_habit_started_on_local < public.board_habit_era_start_date(target_device.board_id, active_history_era, p_device_id)
      )
    );

    recipe_command_id := recipe_command.id;
  end if;

  return jsonb_build_object(
    'command_id', command_id,
    'current_week_start', current_week_start,
    'daily_minimum', normalized_daily_minimum,
    'device_id', target_device.id,
    'habit_name', normalized_habit_name,
    'habit_started_on_local', current_habit_started_on_local,
    'history_era', active_history_era,
    'recipe_command_id', recipe_command_id,
    'recipe_id', wanted_recipe_id,
    'status', command_status,
    'weekly_target', remembered_weekly_target
  );
end;
$function$;

create or replace function public.reset_device_history_from_app(
  p_device_id uuid,
  p_habit_name text,
  p_daily_minimum text,
  p_weekly_target integer,
  p_request_id uuid default gen_random_uuid()
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  target_device public.devices;
  next_history_era integer;
  next_history_era_started_at timestamptz;
  next_habit_started_on_local date;
  queued_command public.device_commands;
  normalized_habit_name text := coalesce(nullif(btrim(coalesce(p_habit_name, '')), ''), 'Habit Name');
  normalized_daily_minimum text := nullif(btrim(coalesce(p_daily_minimum, '')), '');
  wanted_recipe_id text := case when p_weekly_target is null then 'simple' else 'weekly_goal' end;
  remembered_weekly_target integer;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can reset history for this device.';
  end if;

  if p_weekly_target is not null and (p_weekly_target < 1 or p_weekly_target > 7) then
    raise exception 'Weekly target must be between 1 and 7.';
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
    raise exception 'Device is missing its board.';
  end if;

  if wanted_recipe_id = 'simple' and coalesce(target_device.recipe_engine, 0) < 1 then
    raise exception 'This board needs a firmware update before it can use Simple.';
  end if;

  remembered_weekly_target := coalesce(p_weekly_target, greatest(1, least(coalesce(target_device.weekly_target, 1), 7)));

  update public.boards boards
  set
    active_history_era = boards.active_history_era + 1,
    history_era_started_at = now()
  where boards.id = target_device.board_id
  returning boards.active_history_era, boards.history_era_started_at
  into next_history_era, next_history_era_started_at;

  update public.board_habit_eras eras
  set ended_at = coalesce(eras.ended_at, next_history_era_started_at)
  where eras.board_id = target_device.board_id
    and eras.history_era = greatest(next_history_era - 1, 1)
    and eras.ended_at is null;

  update public.devices devices
  set
    recovery_state = 'recovering',
    name = normalized_habit_name,
    weekly_target = remembered_weekly_target
  where devices.id = p_device_id
  returning * into target_device;

  next_habit_started_on_local := public.logical_local_date_for_timestamp(
    next_history_era_started_at,
    target_device.timezone,
    target_device.day_reset_time
  );

  insert into public.board_habit_eras (
    board_id,
    history_era,
    habit_name,
    daily_minimum,
    weekly_target,
    started_at,
    habit_started_on_local,
    ended_at,
    recipe,
    recipe_requested_at
  )
  values (
    target_device.board_id,
    next_history_era,
    normalized_habit_name,
    normalized_daily_minimum,
    remembered_weekly_target,
    next_history_era_started_at,
    next_habit_started_on_local,
    null,
    public.board_recipe_for_id(wanted_recipe_id),
    next_history_era_started_at
  )
  on conflict (board_id, history_era)
  do update
  set
    habit_name = excluded.habit_name,
    daily_minimum = excluded.daily_minimum,
    weekly_target = excluded.weekly_target,
    started_at = excluded.started_at,
    habit_started_on_local = excluded.habit_started_on_local,
    ended_at = null,
    recipe = excluded.recipe,
    recipe_requested_at = excluded.recipe_requested_at;

  if wanted_recipe_id = 'simple' then
    -- No goal from the habit's first week on.
    insert into public.board_weekly_target_changes (board_id, history_era, effective_week_start, weekly_target)
    values (
      target_device.board_id,
      next_history_era,
      public.history_week_start(next_habit_started_on_local, target_device.week_start),
      null
    )
    on conflict (board_id, history_era, effective_week_start)
    do update set weekly_target = null, updated_at = now();
  end if;

  queued_command := public.queue_device_command(
    p_device_id => p_device_id,
    p_kind => 'reset_history',
    p_payload => jsonb_build_object(
      'base_revision', target_device.last_runtime_revision,
      'history_era', next_history_era,
      'name', normalized_habit_name,
      'weekly_target', remembered_weekly_target
    ),
    p_request_key => coalesce(p_request_id::text, gen_random_uuid()::text)
  );

  return jsonb_build_object(
    'command_id', queued_command.id,
    'history_era', next_history_era,
    'recipe_id', wanted_recipe_id,
    'status', queued_command.status
  );
end;
$function$;

commit;
