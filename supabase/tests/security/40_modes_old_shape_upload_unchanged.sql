-- Board modes. An upload in the old shape (no day_log, no recipe keys, week
-- targets 1..7), as every board on current firmware sends it, must behave
-- exactly as before the modes migrations.
--
-- Method: the function as it was before 20261216102000 is loaded below as
-- pg_temp.upload_old (copied verbatim from the database built up to
-- 20261215110000). Two identical boards get the same uploads, one through the
-- old function and one through the new one (as anon, the device role). Every
-- row the upload writes is then compared.
--
-- Fails if: any day state, goal timeline row, snapshot, backup, board row
-- field or answer differs, if the new function queues a command for an old
-- board (even when its owner wants Simple), or if the old 10-argument call
-- shape stops working.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.sign_in(p_user_id uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', coalesce(p_user_id::text, ''), true),
    set_config('request.jwt.claim.role', case when p_user_id is null then 'anon' else 'authenticated' end, true),
    set_config('request.jwt.claims', case when p_user_id is null then '{"role":"anon"}' else json_build_object('sub', p_user_id, 'role', 'authenticated')::text end, true);
$$;

-- The function before board modes, verbatim except for its name and
-- SECURITY DEFINER (the test runs it as postgres).
create function pg_temp.upload_old(p_hardware_uid text, p_device_auth_token text, p_revision bigint, p_current_week_start date, p_today_row integer, p_board_days jsonb, p_settings jsonb DEFAULT '{}'::jsonb, p_week_targets jsonb DEFAULT NULL::jsonb, p_board_hash text DEFAULT NULL::text, p_generated_at timestamp with time zone DEFAULT now())
 RETURNS device_runtime_snapshots
 LANGUAGE plpgsql

 SET search_path TO 'public'
AS $function$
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
  -- R1 limits. A real settings object from the firmware is under 800 bytes
  -- (buildSettingsJson serializes into a 768-byte document), so 8 KB leaves
  -- ten times the headroom. Only the newest snapshot is ever read back, so 50
  -- rows per board is ample.
  max_settings_bytes constant integer := 8192;
  max_snapshots_per_device constant integer := 50;
begin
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
  if p_current_week_start < date '2019-12-01' or p_current_week_start > current_date + 366 then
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

  if not public.week_targets_json_is_valid(normalized_week_targets) then
    raise exception 'week_targets must be a 21-entry array of weekly targets between 1 and 7.';
  end if;

  for week_entry in
    select value
    from jsonb_array_elements(p_board_days)
  loop
    if jsonb_typeof(week_entry) <> 'array' or jsonb_array_length(week_entry) <> 7 then
      raise exception 'Each board_days week entry must be a 7-row JSON array.';
    end if;
  end loop;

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
    normalized_hash := md5(p_board_days::text || normalized_settings::text || coalesce(normalized_week_targets::text, 'null'));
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
    generated_at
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
    p_generated_at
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
    generated_at = greatest(snapshots.generated_at, excluded.generated_at)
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

  if should_commit_history then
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
      backed_up_at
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
      p_generated_at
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

  return snapshot_row;
end;
$function$;

insert into auth.users (id, email, aud, role) values
  ('40000000-0000-4000-8000-00000000000a', 't40-old@example.test', 'authenticated', 'authenticated'),
  ('40000000-0000-4000-8000-00000000000b', 't40-new@example.test', 'authenticated', 'authenticated');

select id as old_device from public.register_factory_device('AO_T40_0001', 't40-old-token') \gset
select public.claim_device_for_user('40000000-0000-4000-8000-00000000000a', 'AO_T40_0001') is not null as claimed \gset
select id as new_device from public.register_factory_device('AO_T40_0002', 't40-new-token') \gset
select public.claim_device_for_user('40000000-0000-4000-8000-00000000000b', 'AO_T40_0002') is not null as claimed \gset

select board_id as old_board from public.devices where id = :'old_device' \gset
select board_id as new_board from public.devices where id = :'new_device' \gset

-- Both owners want Simple. An old board cannot do it, so nothing may be sent.
update public.board_habit_eras
set recipe = public.board_recipe_for_id('simple'), recipe_requested_at = now()
where board_id in (:'old_board', :'new_board');

select date_trunc('week', current_date)::date as week_start \gset
select (current_date - date_trunc('week', current_date)::date) as today_row \gset

select jsonb_agg(jsonb_build_array(w % 2 = 0, w % 3 = 0, true, false, w % 5 = 0, false, w = 0) order by w) as board_days_a
from generate_series(0, 20) as w \gset
select jsonb_agg(jsonb_build_array(true, w % 2 = 1, false, w % 4 = 0, true, w < 3, false) order by w) as board_days_b
from generate_series(0, 20) as w \gset
select jsonb_agg(case when w < 4 then 5 when w < 9 then 3 else 7 end order by w) as targets_a
from generate_series(0, 20) as w \gset
select jsonb_agg(case when w = 0 then 2 when w < 12 then 4 else 1 end order by w) as targets_b
from generate_series(0, 20) as w \gset
select jsonb_build_object(
  'ambient_auto', true, 'brightness', 70, 'day_reset_time', '04:00:00', 'name', 'Morning run',
  'palette_preset', 'classic', 'reward_enabled', false, 'reward_trigger', 'daily', 'reward_type', 'paint',
  'timezone', 'Europe/Kyiv', 'weekly_target', 5,
  'palette_custom', jsonb_build_object('done', '#FFFFFF', 'missed', '#101010', 'today', '#33AAFF')
) as settings_a \gset
select jsonb_build_object(
  'brightness', 40, 'name', 'Evening walk', 'timezone', 'Not/AZone', 'weekly_target', 4
) as settings_b \gset

-- The sequence of uploads, the same for both boards.
create temp table t40_calls (
  step integer primary key,
  revision bigint,
  week_start date,
  today_row integer,
  board_days jsonb,
  settings jsonb,
  week_targets jsonb,
  board_hash text,
  generated_at timestamptz
);
insert into t40_calls values
  (1, 1, :'week_start', :today_row, :'board_days_a', :'settings_a', null, null, '2026-12-10T08:00:00Z'),
  (2, 2, :'week_start', :today_row, :'board_days_b', :'settings_b', :'targets_a', null, '2026-12-10T09:00:00Z'),
  (3, 5, :'week_start', :today_row, :'board_days_a', '{}', :'targets_b', 'explicit-hash', '2026-12-11T09:00:00Z'),
  -- stale: answers the newest snapshot, writes nothing
  (4, 3, :'week_start', :today_row, :'board_days_b', :'settings_a', :'targets_a', null, '2026-12-11T10:00:00Z'),
  -- a week earlier with a new revision (a board whose clock moved back)
  (5, 6, (:'week_start')::date - 7, 6, :'board_days_b', :'settings_a', :'targets_a', null, '2026-12-12T10:00:00Z'),
  (6, 7, :'week_start', :today_row, :'board_days_b', null, :'targets_b', null, '2026-12-12T11:00:00Z');

create temp table t40_answers (side text, step integer, answer jsonb);

do $$
declare
  call record;
  answer public.device_runtime_snapshots;
begin
  for call in select * from t40_calls order by step loop
    answer := pg_temp.upload_old('AO_T40_0001', 't40-old-token', call.revision, call.week_start, call.today_row,
      call.board_days, call.settings, call.week_targets, call.board_hash, call.generated_at);
    insert into t40_answers values ('old', call.step, to_jsonb(answer) - 'id' - 'device_id' - 'created_at' - 'day_log');
  end loop;
end;
$$;

grant select on t40_calls to anon;
grant insert on t40_answers to anon;
select pg_temp.sign_in(null);
set local role anon;
do $$
declare
  call record;
  answer public.device_runtime_snapshots;
begin
  for call in select * from t40_calls order by step loop
    -- The 10 positional arguments of the old call shape.
    answer := public.upload_device_runtime_snapshot('AO_T40_0002', 't40-new-token', call.revision, call.week_start, call.today_row,
      call.board_days, call.settings, call.week_targets, call.board_hash, call.generated_at);
    insert into t40_answers values ('new', call.step, to_jsonb(answer) - 'id' - 'device_id' - 'created_at' - 'day_log');
  end loop;
end;
$$;
reset role;

-- Answers
select pg_temp.assert(
  (select count(*) from t40_answers) = 12
  and not exists (
    select 1 from t40_answers o join t40_answers n on n.step = o.step and n.side = 'new'
    where o.side = 'old' and o.answer is distinct from n.answer
  ),
  'an old-shape upload answers differently: ' || coalesce((
    select string_agg(o.step::text, ', ') from t40_answers o join t40_answers n on n.step = o.step and n.side = 'new'
    where o.side = 'old' and o.answer is distinct from n.answer), '')
);

-- Day states
select pg_temp.assert(
  (select count(*) from public.device_day_states where device_id = :'old_device') > 0
  and (
    select jsonb_agg(jsonb_build_array(history_era, local_date, is_done, effective_at, updated_from) order by history_era, local_date)
    from public.device_day_states where device_id = :'old_device'
  ) = (
    select jsonb_agg(jsonb_build_array(history_era, local_date, is_done, effective_at, updated_from) order by history_era, local_date)
    from public.device_day_states where device_id = :'new_device'
  ),
  'an old-shape upload writes different day states'
);

-- Goal timeline
select pg_temp.assert(
  (select count(*) from public.board_weekly_target_changes where board_id = :'old_board') > 0
  and (
    select jsonb_agg(jsonb_build_array(history_era, effective_week_start, weekly_target) order by history_era, effective_week_start)
    from public.board_weekly_target_changes where board_id = :'old_board'
  ) = (
    select jsonb_agg(jsonb_build_array(history_era, effective_week_start, weekly_target) order by history_era, effective_week_start)
    from public.board_weekly_target_changes where board_id = :'new_board'
  ),
  'an old-shape upload writes a different goal timeline'
);

-- Snapshots
select pg_temp.assert(
  (
    select jsonb_agg(to_jsonb(s) - 'id' - 'device_id' - 'created_at' - 'day_log' order by revision)
    from public.device_runtime_snapshots s where device_id = :'old_device'
  ) = (
    select jsonb_agg(to_jsonb(s) - 'id' - 'device_id' - 'created_at' - 'day_log' order by revision)
    from public.device_runtime_snapshots s where device_id = :'new_device'
  )
  and not exists (select 1 from public.device_runtime_snapshots where device_id = :'new_device' and day_log is not null),
  'an old-shape upload stores different snapshots'
);

-- Backups
select pg_temp.assert(
  (select count(*) from public.board_backups where board_id = :'old_board') > 0
  and (
    select jsonb_agg(to_jsonb(b) - 'id' - 'board_id' - 'source_device_id' - 'created_at' - 'updated_at' - 'day_log' order by history_era, backup_day)
    from public.board_backups b where board_id = :'old_board'
  ) = (
    select jsonb_agg(to_jsonb(b) - 'id' - 'board_id' - 'source_device_id' - 'created_at' - 'updated_at' - 'day_log' order by history_era, backup_day)
    from public.board_backups b where board_id = :'new_board'
  ),
  'an old-shape upload stores different backups'
);

-- The board row
select pg_temp.assert(
  (
    select to_jsonb(d) - 'id' - 'hardware_uid' - 'board_id' - 'created_at' - 'updated_at' - 'last_seen_at' - 'last_sync_at'
    from public.devices d where id = :'old_device'
  ) = (
    select to_jsonb(d) - 'id' - 'hardware_uid' - 'board_id' - 'created_at' - 'updated_at' - 'last_seen_at' - 'last_sync_at'
    from public.devices d where id = :'new_device'
  ),
  'an old-shape upload leaves the board row different'
);
select pg_temp.assert(
  (select recipe_id = 'weekly_goal' and recipe_engine = 0 from public.devices where id = :'new_device'),
  'a board without recipe keys is not recorded as engine 0, Weekly goal'
);

-- Commands: none, although the owner wants Simple.
select pg_temp.assert(
  not exists (select 1 from public.device_commands where device_id = :'new_device'),
  'an upload from an old board queued a command'
);

-- An old board that sends week targets outside 1..7 (or a string) is treated as before.
select pg_temp.sign_in(null);
set local role anon;
do $$
begin
  perform public.upload_device_runtime_snapshot('AO_T40_0002', 't40-new-token', 20, date_trunc('week', current_date)::date, 0,
    (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
    '{}'::jsonb, (select jsonb_agg(8) from generate_series(1, 21)));
  perform set_config('t40.eight', 'stored', true);
exception when others then
  perform set_config('t40.eight', 'rejected', true);
end;
$$;
reset role;
select pg_temp.assert(current_setting('t40.eight') = 'rejected', 'a week target of 8 was stored');

rollback;
