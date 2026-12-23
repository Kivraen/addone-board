-- Board modes (recipes), cloud part 3 of 5: the board's snapshot.
--
-- upload_device_runtime_snapshot gains p_day_log jsonb default null. The old
-- function is dropped and the new one created in the same transaction, so
-- there is never an overload; the grants are re-applied exactly as they were
-- (PUBLIC, anon, authenticated, service_role).
--
-- Unchanged for a board on old firmware (no day_log, no recipe keys, week
-- targets 1..7): the same checks, the same rows, the same answer. The only
-- difference is that devices.recipe_engine is set to 0 and devices.recipe_id
-- to weekly_goal, which is what such a board is.
--
-- New:
--   * day_log ({"end","n":168,"bits"}) is checked (day_log_json_is_valid; end
--     must be current_week_start + today_row, the board's logical today) and
--     stored on the snapshot and the backup. With a day log, the day states
--     of its 168-day window (end - 167 .. end) are rewritten from it instead
--     of from board_days, and the days after end in the current week are
--     cleared.
--   * week_targets may hold 0 (no goal that week); the timeline stores null.
--   * settings.recipe (board_recipe_is_valid) -> devices.recipe_id,
--     settings.recipe_caps (integer 0..255) -> devices.recipe_engine,
--     settings.anchor_date (YYYY-MM-DD) is checked. A bad value refuses the
--     snapshot.
--   * Reconciliation: when the habit's wanted recipe (board_habit_eras.recipe)
--     differs from the confirmed one (or, in Simple, the anchor differs) and
--     the board has a recipe engine, one apply_board_recipe is queued, keyed
--     by board_recipe_request_key so the same choice is never queued twice.

begin;

drop function if exists public.upload_device_runtime_snapshot(text, text, bigint, date, integer, jsonb, jsonb, jsonb, text, timestamptz);

create function public.upload_device_runtime_snapshot(
  p_hardware_uid text,
  p_device_auth_token text,
  p_revision bigint,
  p_current_week_start date,
  p_today_row integer,
  p_board_days jsonb,
  p_settings jsonb default '{}'::jsonb,
  p_week_targets jsonb default null::jsonb,
  p_board_hash text default null::text,
  p_generated_at timestamptz default now(),
  p_day_log jsonb default null::jsonb
)
returns public.device_runtime_snapshots
language plpgsql
security definer
set search_path = public
as $function$
declare
  active_history_era integer := 1;
  authenticated_device public.devices;
  current_era_weekly_target integer;
  day_index integer;
  desired_state boolean;
  local_date date;
  normalized_hash text := nullif(trim(coalesce(p_board_hash, '')), '');
  normalized_settings jsonb := coalesce(p_settings, '{}'::jsonb);
  normalized_week_targets jsonb := p_week_targets;
  normalized_day_log jsonb := case when jsonb_typeof(p_day_log) = 'null' then null else p_day_log end;
  next_ambient_auto boolean := case when normalized_settings ? 'ambient_auto' then (normalized_settings ->> 'ambient_auto')::boolean else null end;
  next_brightness smallint := nullif(trim(coalesce(normalized_settings ->> 'brightness', '')), '')::smallint;
  next_day_reset_time time := nullif(trim(coalesce(normalized_settings ->> 'day_reset_time', '')), '')::time;
  next_name text := nullif(trim(coalesce(normalized_settings ->> 'name', '')), '');
  next_palette_custom jsonb := case
    when normalized_settings ? 'palette_custom' and jsonb_typeof(normalized_settings -> 'palette_custom') = 'object'
      then normalized_settings -> 'palette_custom'
    else null
  end;
  next_palette_preset text := nullif(trim(coalesce(normalized_settings ->> 'palette_preset', '')), '');
  next_reward_enabled boolean := case when normalized_settings ? 'reward_enabled' then (normalized_settings ->> 'reward_enabled')::boolean else null end;
  next_reward_trigger public.device_reward_trigger := nullif(trim(coalesce(normalized_settings ->> 'reward_trigger', '')), '')::public.device_reward_trigger;
  next_reward_type public.device_reward_type := nullif(trim(coalesce(normalized_settings ->> 'reward_type', '')), '')::public.device_reward_type;
  next_timezone text := nullif(trim(coalesce(normalized_settings ->> 'timezone', '')), '');
  next_weekly_target smallint := nullif(trim(coalesce(normalized_settings ->> 'weekly_target', '')), '')::smallint;
  oldest_visible date;
  should_commit_history boolean := true;
  snapshot_row public.device_runtime_snapshots;
  visible_until date;
  week_entry jsonb;
  week_index integer;
  -- Board modes.
  confirmed_recipe_id text := null;
  confirmed_recipe_engine smallint := 0;
  confirmed_anchor_date date := null;
  day_log_end date;
  day_log_bytes bytea;
  era_recipe jsonb;
  era_recipe_requested_at timestamptz;
  era_anchor_date date;
  wanted_recipe_id text;
  recipe_request_key text;
  -- R1 limits. A real settings object from the firmware is under 800 bytes
  -- (buildSettingsJson serializes into a 768-byte document), so 8 KB leaves
  -- ten times the headroom. Only the newest snapshot is ever read back, so 50
  -- rows per board is ample.
  max_settings_bytes constant integer := 8192;
  max_snapshots_per_device constant integer := 50;
begin
  -- Community second review, N1: the board's clock cannot put a snapshot in
  -- the future (it would pass every truth boundary and stamp the device's
  -- last_snapshot_at ahead of now).
  p_generated_at := least(coalesce(p_generated_at, now()), now());

  if jsonb_typeof(normalized_settings) = 'null' then
    normalized_settings := '{}'::jsonb;
  end if;

  if jsonb_typeof(normalized_settings) <> 'object' then
    raise exception 'settings must be a JSON object.';
  end if;

  if octet_length(normalized_settings::text) > max_settings_bytes then
    raise exception 'settings is too large.';
  end if;

  if public.board_days_json_is_valid(p_board_days) is not true then
    raise exception 'board_days must be a 21x7 boolean matrix.';
  end if;

  -- The firmware only uploads once its clock is at or after 2020-01-01 UTC
  -- (TimeService::saneUtc_), so the earliest week it can report starts on
  -- Monday 2019-12-30. The floor sits below that so no real board is refused.
  if p_current_week_start < date '2019-12-01' or p_current_week_start > timezone('UTC', now())::date + 7 then
    raise exception 'current_week_start is out of range.';
  end if;

  if normalized_hash is not null and length(normalized_hash) > 128 then
    raise exception 'board_hash is too long.';
  end if;

  -- A timezone the server does not recognise is ignored, not stored: it is
  -- dropped from the device row and from the stored settings, so the app
  -- never has to render a board with a zone it cannot resolve.
  if next_timezone is not null and not public.is_valid_device_timezone(next_timezone) then
    next_timezone := null;
    normalized_settings := normalized_settings - 'timezone';
  end if;

  if p_revision < 0 then
    raise exception 'Snapshot revision must be non-negative.';
  end if;

  if p_current_week_start is null then
    raise exception 'Current week start is required.';
  end if;

  if p_today_row < 0 or p_today_row > 6 then
    raise exception 'today_row must be between 0 and 6.';
  end if;

  if normalized_settings ? 'palette_custom' and jsonb_typeof(normalized_settings -> 'palette_custom') <> 'object' then
    raise exception 'palette_custom must be a JSON object when provided.';
  end if;

  if jsonb_typeof(p_board_days) <> 'array' or jsonb_array_length(p_board_days) <> 21 then
    raise exception 'board_days must be a 21-column JSON array.';
  end if;

  if not public.runtime_week_targets_json_is_valid(normalized_week_targets) then
    raise exception 'week_targets must be a 21-entry array of weekly targets between 0 and 7.';
  end if;

  for week_entry in
    select value
    from jsonb_array_elements(p_board_days)
  loop
    if jsonb_typeof(week_entry) <> 'array' or jsonb_array_length(week_entry) <> 7 then
      raise exception 'Each board_days week entry must be a 7-row JSON array.';
    end if;
  end loop;

  -- Board modes: day log and recipe settings. Checked before the board is
  -- authenticated, like every other shape check.
  if not public.day_log_json_is_valid(normalized_day_log) then
    raise exception 'day_log must be {"end":"YYYY-MM-DD","n":168,"bits":"<42 lowercase hex characters>"}.';
  end if;

  if normalized_day_log is not null then
    day_log_end := (normalized_day_log ->> 'end')::date;
    if day_log_end <> p_current_week_start + p_today_row then
      raise exception 'day_log end must be the board''s today (current_week_start + today_row).';
    end if;
    day_log_bytes := decode(normalized_day_log ->> 'bits', 'hex');
  end if;

  if normalized_settings ? 'recipe' then
    if not public.board_recipe_is_valid(normalized_settings -> 'recipe') then
      raise exception 'settings.recipe is not a supported recipe.';
    end if;
    confirmed_recipe_id := normalized_settings -> 'recipe' ->> 'id';
  end if;

  if normalized_settings ? 'recipe_caps' then
    if jsonb_typeof(normalized_settings -> 'recipe_caps') <> 'number'
      or (normalized_settings ->> 'recipe_caps') !~ '^\d{1,3}$'
      or (normalized_settings ->> 'recipe_caps')::integer > 255
    then
      raise exception 'settings.recipe_caps must be an integer between 0 and 255.';
    end if;
    confirmed_recipe_engine := (normalized_settings ->> 'recipe_caps')::smallint;
  end if;

  if normalized_settings ? 'anchor_date' then
    if jsonb_typeof(normalized_settings -> 'anchor_date') <> 'string'
      or (normalized_settings ->> 'anchor_date') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    then
      raise exception 'settings.anchor_date must be a YYYY-MM-DD date.';
    end if;
    begin
      confirmed_anchor_date := (normalized_settings ->> 'anchor_date')::date;
    exception when others then
      raise exception 'settings.anchor_date must be a YYYY-MM-DD date.';
    end;
  end if;

  if normalized_settings ? 'recipe_fallback' and jsonb_typeof(normalized_settings -> 'recipe_fallback') <> 'boolean' then
    raise exception 'settings.recipe_fallback must be true or false.';
  end if;

  -- Firmware without recipes sends none of these keys: it is engine 0 and
  -- can only be Weekly goal.
  if not (normalized_settings ? 'recipe_caps') then
    confirmed_recipe_engine := 0;
    if not (normalized_settings ? 'recipe') then
      confirmed_recipe_id := 'weekly_goal';
    end if;
  end if;

  authenticated_device := public.authenticate_device(p_hardware_uid, p_device_auth_token);
  active_history_era := coalesce(public.device_active_history_era(authenticated_device.id), 1);
  should_commit_history := authenticated_device.recovery_state <> 'recovering';

  select habit_eras.weekly_target
  into current_era_weekly_target
  from public.board_habit_eras habit_eras
  where habit_eras.board_id = authenticated_device.board_id
    and habit_eras.history_era = active_history_era;

  current_era_weekly_target := greatest(
    1,
    least(
      coalesce(current_era_weekly_target, authenticated_device.weekly_target, 1),
      7
    )
  );

  if normalized_hash is null then
    normalized_hash := md5(
      p_board_days::text || normalized_settings::text || coalesce(normalized_week_targets::text, 'null')
      || case when normalized_day_log is null then '' else normalized_day_log::text end
    );
  end if;

  if p_revision < coalesce(authenticated_device.last_runtime_revision, 0) then
    select *
    into snapshot_row
    from public.device_runtime_snapshots snapshots
    where snapshots.device_id = authenticated_device.id
    order by snapshots.revision desc, snapshots.created_at desc
    limit 1;

    if found then
      return snapshot_row;
    end if;
  end if;

  insert into public.device_runtime_snapshots as snapshots (
    device_id,
    history_era,
    revision,
    current_week_start,
    today_row,
    board_days,
    week_targets,
    settings,
    board_hash,
    generated_at,
    day_log
  )
  values (
    authenticated_device.id,
    active_history_era,
    p_revision,
    p_current_week_start,
    p_today_row,
    p_board_days,
    normalized_week_targets,
    normalized_settings,
    normalized_hash,
    p_generated_at,
    normalized_day_log
  )
  on conflict (device_id, revision) do update
  set
    history_era = excluded.history_era,
    current_week_start = excluded.current_week_start,
    today_row = excluded.today_row,
    board_days = excluded.board_days,
    week_targets = excluded.week_targets,
    settings = excluded.settings,
    board_hash = excluded.board_hash,
    generated_at = greatest(snapshots.generated_at, excluded.generated_at),
    day_log = excluded.day_log
  returning * into snapshot_row;

  -- Keep the row just written plus the newest (max - 1) others for this board.
  delete from public.device_runtime_snapshots stale
  where stale.device_id = authenticated_device.id
    and stale.id <> snapshot_row.id
    and stale.id not in (
      select recent.id
      from public.device_runtime_snapshots recent
      where recent.device_id = authenticated_device.id
        and recent.id <> snapshot_row.id
      order by recent.created_at desc, recent.revision desc
      limit max_snapshots_per_device - 1
    );

  if should_commit_history and normalized_day_log is null then
    -- Old shape: exactly as before.
    oldest_visible := p_current_week_start - 140;
    visible_until := p_current_week_start + 6;

    delete from public.device_day_states states
    where states.device_id = authenticated_device.id
      and states.history_era = active_history_era
      and states.local_date between oldest_visible and visible_until;

    for week_index in 0..20 loop
      for day_index in 0..6 loop
        local_date := p_current_week_start - (week_index * 7) + day_index;
        desired_state := coalesce((p_board_days -> week_index ->> day_index)::boolean, false);

        insert into public.device_day_states (
          device_id,
          history_era,
          local_date,
          is_done,
          effective_at,
          updated_from,
          updated_by_user_id
        )
        values (
          authenticated_device.id,
          active_history_era,
          local_date,
          desired_state,
          p_generated_at,
          'device',
          null
        );
      end loop;
    end loop;
  elsif should_commit_history then
    -- Day log: its 168 dated days are the truth for end - 167 .. end. Days
    -- after end in the current week have not happened; their rows go.
    delete from public.device_day_states states
    where states.device_id = authenticated_device.id
      and states.history_era = active_history_era
      and states.local_date between day_log_end - 167 and greatest(day_log_end, p_current_week_start + 6);

    insert into public.device_day_states (
      device_id,
      history_era,
      local_date,
      is_done,
      effective_at,
      updated_from,
      updated_by_user_id
    )
    select
      authenticated_device.id,
      active_history_era,
      day_log_end - offsets.bit_index,
      (get_byte(day_log_bytes, offsets.bit_index / 8) & (1 << (offsets.bit_index % 8))) <> 0,
      p_generated_at,
      'device',
      null
    from generate_series(0, 167) as offsets(bit_index);
  end if;

  if should_commit_history and authenticated_device.board_id is not null and normalized_week_targets is not null then
    perform public.persist_visible_week_targets_for_history_era(
      authenticated_device.board_id,
      active_history_era,
      p_current_week_start,
      normalized_week_targets,
      current_era_weekly_target
    );
  end if;

  update public.devices devices
  set
    name = coalesce(next_name, devices.name),
    timezone = coalesce(next_timezone, devices.timezone),
    day_reset_time = coalesce(next_day_reset_time, devices.day_reset_time),
    weekly_target = coalesce(next_weekly_target, devices.weekly_target),
    palette_preset = coalesce(next_palette_preset, devices.palette_preset),
    palette_custom = coalesce(next_palette_custom, devices.palette_custom),
    reward_enabled = coalesce(next_reward_enabled, devices.reward_enabled),
    reward_type = coalesce(next_reward_type, devices.reward_type),
    reward_trigger = coalesce(next_reward_trigger, devices.reward_trigger),
    brightness = coalesce(next_brightness, devices.brightness),
    ambient_auto = coalesce(next_ambient_auto, devices.ambient_auto),
    recipe_id = coalesce(confirmed_recipe_id, devices.recipe_id),
    recipe_engine = confirmed_recipe_engine,
    last_runtime_revision = greatest(coalesce(devices.last_runtime_revision, 0), p_revision),
    last_seen_at = now(),
    last_snapshot_at = p_generated_at,
    last_snapshot_hash = normalized_hash,
    last_sync_at = now()
  where devices.id = authenticated_device.id
  returning * into authenticated_device;

  if should_commit_history and authenticated_device.board_id is not null then
    insert into public.board_backups as backups (
      board_id,
      history_era,
      backup_day,
      board_days,
      week_targets,
      current_week_start,
      today_row,
      settings,
      source_device_id,
      source_snapshot_revision,
      source_snapshot_hash,
      backed_up_at,
      day_log
    )
    values (
      authenticated_device.board_id,
      active_history_era,
      timezone('utc', p_generated_at)::date,
      p_board_days,
      normalized_week_targets,
      p_current_week_start,
      p_today_row,
      normalized_settings,
      authenticated_device.id,
      p_revision,
      normalized_hash,
      p_generated_at,
      normalized_day_log
    )
    on conflict (board_id, history_era, backup_day) do update
    set
      board_days = excluded.board_days,
      week_targets = excluded.week_targets,
      current_week_start = excluded.current_week_start,
      today_row = excluded.today_row,
      settings = excluded.settings,
      source_device_id = excluded.source_device_id,
      source_snapshot_revision = excluded.source_snapshot_revision,
      source_snapshot_hash = excluded.source_snapshot_hash,
      backed_up_at = excluded.backed_up_at,
      day_log = excluded.day_log,
      updated_at = now();

    delete from public.board_backups backups
    where backups.board_id = authenticated_device.board_id
      and backups.history_era = active_history_era
      and backups.id not in (
        select recent.id
        from public.board_backups recent
        where recent.board_id = authenticated_device.board_id
          and recent.history_era = active_history_era
        order by recent.backed_up_at desc, recent.created_at desc
        limit 21
      );
  end if;

  -- Reconciliation: bring the board to the recipe its owner chose. Only for
  -- a board with a recipe engine, in normal operation, and at most once per
  -- choice (the request key). A board that refuses the recipe is not asked
  -- again until the owner chooses again.
  if should_commit_history
    and authenticated_device.board_id is not null
    and authenticated_device.recipe_engine >= 1
    and authenticated_device.recovery_state = 'ready'
    and authenticated_device.account_removal_state = 'active'
  then
    select eras.recipe, eras.recipe_requested_at
    into era_recipe, era_recipe_requested_at
    from public.board_habit_eras eras
    where eras.board_id = authenticated_device.board_id
      and eras.history_era = active_history_era;

    if found then
      wanted_recipe_id := era_recipe ->> 'id';
      era_anchor_date := public.board_habit_era_anchor_date(authenticated_device.board_id, active_history_era, authenticated_device.id);

      if wanted_recipe_id is distinct from authenticated_device.recipe_id
        or (
          wanted_recipe_id = 'simple'
          and confirmed_anchor_date is not null
          and era_anchor_date is not null
          and confirmed_anchor_date <> era_anchor_date
        )
      then
        if not exists (
          select 1
          from public.device_commands commands
          where commands.device_id = authenticated_device.id
            and commands.kind = 'apply_board_recipe'
            and commands.status in ('queued', 'delivered')
        ) then
          recipe_request_key := public.board_recipe_request_key(
            authenticated_device.id,
            active_history_era,
            wanted_recipe_id,
            era_anchor_date,
            era_recipe_requested_at
          );

          insert into public.device_commands (device_id, kind, payload, requested_by_user_id, request_key)
          values (
            authenticated_device.id,
            'apply_board_recipe',
            jsonb_build_object(
              'recipe', era_recipe,
              'anchor_date', era_anchor_date,
              'weekly_target', greatest(1, least(coalesce(authenticated_device.weekly_target, 1), 7)),
              'effective_week_start', p_current_week_start,
              'base_revision', greatest(coalesce(authenticated_device.last_runtime_revision, 0), p_revision)
            ),
            null,
            recipe_request_key
          )
          on conflict (request_key) do nothing;
        end if;
      end if;
    end if;
  end if;

  return snapshot_row;
end;
$function$;

revoke all on function public.upload_device_runtime_snapshot(text, text, bigint, date, integer, jsonb, jsonb, jsonb, text, timestamptz, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.upload_device_runtime_snapshot(text, text, bigint, date, integer, jsonb, jsonb, jsonb, text, timestamptz, jsonb) to public, anon, authenticated, service_role;

commit;
