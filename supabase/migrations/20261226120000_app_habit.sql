begin;

-- A habit without a board.
--
-- Someone without a board can start one habit in the app. It is stored the way
-- a board is: a row in devices with in_app set, a board (its name, history and
-- followers) and one snapshot. No hardware answers for it, so the database
-- does: a command for it is carried out in the same transaction, and the
-- snapshot shows the result. Everything that reads or changes a board works
-- for it unchanged.
--
-- When a real board joins, restore_owned_board_to_device_from_app moves the
-- habit onto it with its days, history and followers, as it does between two
-- boards. The row of the app habit is then deleted.
--
-- Real boards: nothing they send or get changes.

-- Changes one passage of a function and keeps the rest, its signature and its
-- grants. Fails when the passage is not there exactly p_times.
-- Not named change_function: older migrations leave one behind in the session
-- when all of them run in one, and the two could not be told apart.
create or replace function pg_temp.change_passage(p_function regprocedure, p_old text, p_new text, p_times integer default 1)
returns void
language plpgsql
as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) / length(p_old) <> p_times then
    raise exception '% is not the version this migration changes.', p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

-- ---------------------------------------------------------------------------
-- What is stored
-- ---------------------------------------------------------------------------

alter table public.devices add column in_app boolean not null default false;

comment on column public.devices.in_app is
  'A habit in the app without a board. The database carries out its commands (play_app_habit).';

create index devices_in_app_idx on public.devices (created_at) where in_app;

create table public.app_habit_settings (
  id boolean primary key default true check (id),
  -- Off: nobody can start another one. Those that exist keep working.
  enabled boolean not null default true,
  max_habits integer not null default 2000 check (max_habits >= 0),
  max_new_per_day integer not null default 300 check (max_new_per_day >= 0),
  max_starts_per_person_per_day integer not null default 5 check (max_starts_per_person_per_day >= 0)
);

insert into public.app_habit_settings default values;

alter table public.app_habit_settings enable row level security;
revoke all on public.app_habit_settings from public, anon, authenticated;

-- Starts are counted where the other limits per person are.
alter table public.community_actions drop constraint if exists community_actions_action_check;
alter table public.community_actions add constraint community_actions_action_check
  check (action in ('search', 'everyone_page', 'follow', 'report', 'handle', 'flash_setting', 'following_boards', 'follower_boards', 'app_habit_start'));

-- ---------------------------------------------------------------------------
-- What the habit looks like today
-- ---------------------------------------------------------------------------

-- Drawn from the stored days, so it is right at any moment without anything
-- having to run at midnight. A day that has not started yet stays dark.
create function public.app_habit_drawing(p_device_id uuid)
returns table (
  current_week_start date,
  today_row integer,
  board_days jsonb,
  week_targets jsonb,
  day_log jsonb,
  anchor_date date,
  recipe jsonb
)
language sql
stable
security definer
set search_path = public
as $$
  with habit as (
    select
      devices.id,
      devices.board_id,
      boards.active_history_era as era,
      eras.recipe,
      -- For weeks before the first change of the goal. Simple starts with such a change, to no goal.
      greatest(1, least(coalesce(eras.weekly_target, devices.weekly_target, 1), 7)) as goal,
      dates.today,
      public.history_week_start(dates.today, devices.week_start) as week_start
    from public.devices devices
    join public.boards boards on boards.id = devices.board_id
    join public.board_habit_eras eras
      on eras.board_id = boards.id
     and eras.history_era = boards.active_history_era
    cross join lateral (
      select public.logical_local_date_for_timestamp(now(), devices.timezone, devices.day_reset_time) as today
    ) dates
    where devices.id = p_device_id
      and devices.in_app
  ),
  done as (
    select coalesce(array_agg(states.local_date), '{}'::date[]) as dates
    from habit
    join public.device_day_states states
      on states.device_id = habit.id
     and states.history_era = habit.era
     and states.is_done
     and states.local_date between habit.week_start - 140 and habit.today
  )
  select
    habit.week_start,
    habit.today - habit.week_start,
    (
      select jsonb_agg(week.days order by week.back)
      from (
        select weeks.back, jsonb_agg(habit.week_start - weeks.back * 7 + weekdays.day = any (done.dates) order by weekdays.day) as days
        from generate_series(0, 20) as weeks(back)
        cross join generate_series(0, 6) as weekdays(day)
        group by weeks.back
      ) week
    ),
    (
      -- 0: a week without a goal.
      select jsonb_agg(
        coalesce(public.resolve_board_goal_for_week(habit.board_id, habit.era, habit.week_start - weeks.back * 7, habit.goal), 0)
        order by weeks.back
      )
      from generate_series(0, 20) as weeks(back)
    ),
    public.board_day_log_from_states(habit.id, habit.era, habit.today),
    least(public.board_habit_era_start_date(habit.board_id, habit.era, habit.id), habit.today),
    habit.recipe
  from habit
  cross join done;
$$;

revoke all on function public.app_habit_drawing(uuid) from public, anon, authenticated;

-- How far back a habit in the app can start.
create function public.app_habit_earliest_start(p_timezone text, p_day_reset_time time)
returns date
language sql
stable
set search_path = public
as $$
  select (public.logical_local_date_for_timestamp(now(), p_timezone, p_day_reset_time) - interval '10 years')::date;
$$;

revoke all on function public.app_habit_earliest_start(text, time) from public, anon, authenticated;

-- "-infinity" is a date too, and before every other.
select pg_temp.change_passage(
  'public.set_active_habit_start_date_from_app(uuid, date)',
  $old$  if p_habit_started_on_local > current_habit_started_on_local then
$old$,
  $new$  if target_device.in_app and p_habit_started_on_local < public.app_habit_earliest_start(target_device.timezone, target_device.day_reset_time) then
    raise exception 'A habit in the app can start at most 10 years ago.';
  end if;

  if p_habit_started_on_local > current_habit_started_on_local then
$new$
);

-- A board reports every day, also those not done. The count of weeks ("7 of 9
-- weeks") needs one row in each week, so a missed week gets one. Weeks from
-- more than ten years ago get none, and all habits of the row together get at
-- most 5000, the newest first: a start date is what somebody typed.
create function public.app_habit_fill_weeks(p_device_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from)
  select devices.id, eras.history_era, weeks.day::date, false, now(), 'cloud'
  from public.devices devices
  join public.board_habit_eras eras on eras.board_id = devices.board_id
  cross join lateral generate_series(
    greatest(eras.habit_started_on_local, public.app_habit_earliest_start(devices.timezone, devices.day_reset_time)),
    public.logical_local_date_for_timestamp(least(eras.ended_at, now()), devices.timezone, devices.day_reset_time),
    interval '7 days'
  ) as weeks(day)
  where devices.id = p_device_id
    and devices.in_app
    and not exists (
      select 1 from public.device_day_states states
      where states.device_id = devices.id and states.history_era = eras.history_era and states.local_date = weeks.day::date
    )
  order by weeks.day desc
  limit greatest(0, 5000 - (select count(*) from public.device_day_states states where states.device_id = p_device_id))
  on conflict (device_id, history_era, local_date) do nothing;
$$;

revoke all on function public.app_habit_fill_weeks(uuid) from public, anon, authenticated;

-- Writes the one snapshot of the habit. p_used: the person did something with
-- the habit, which counts as activity; looking at it does not.
create function public.save_app_habit(p_device_id uuid, p_used boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  habit public.devices;
  drawing record;
  habit_settings jsonb;
  hash text;
begin
  select * into habit from public.devices devices where devices.id = p_device_id and devices.in_app for update;
  if not found then
    return;
  end if;

  select * into drawing from public.app_habit_drawing(habit.id);
  if not found then
    return;
  end if;

  perform public.app_habit_fill_weeks(habit.id);

  habit_settings := jsonb_build_object(
    'name', habit.name,
    'timezone', habit.timezone,
    'day_reset_time', to_char(habit.day_reset_time, 'HH24:MI'),
    'weekly_target', habit.weekly_target,
    'palette_preset', habit.palette_preset,
    'palette_custom', habit.palette_custom,
    'reward_enabled', habit.reward_enabled,
    'reward_type', habit.reward_type,
    'reward_trigger', habit.reward_trigger,
    'brightness', habit.brightness,
    'ambient_auto', habit.ambient_auto,
    'recipe', drawing.recipe,
    'recipe_caps', habit.recipe_engine,
    'anchor_date', drawing.anchor_date,
    -- Knows every time zone, unlike boards with an early firmware.
    'tz_table', 'server'
  );
  hash := md5(drawing.board_days::text || habit_settings::text || drawing.week_targets::text || drawing.day_log::text);

  -- One row, rewritten: the history is in device_day_states.
  update public.device_runtime_snapshots snapshots
  set
    revision = habit.last_runtime_revision + 1,
    history_era = public.device_active_history_era(habit.id),
    current_week_start = drawing.current_week_start,
    today_row = drawing.today_row,
    board_days = drawing.board_days,
    week_targets = drawing.week_targets,
    day_log = drawing.day_log,
    settings = habit_settings,
    board_hash = hash,
    generated_at = now(),
    created_at = now()
  where snapshots.device_id = habit.id;

  if not found then
    insert into public.device_runtime_snapshots (
      device_id, revision, history_era, current_week_start, today_row, board_days, week_targets, day_log, settings, board_hash
    )
    values (
      habit.id, habit.last_runtime_revision + 1, public.device_active_history_era(habit.id), drawing.current_week_start,
      drawing.today_row, drawing.board_days, drawing.week_targets, drawing.day_log, habit_settings, hash
    );
  end if;

  update public.devices devices
  set
    last_runtime_revision = habit.last_runtime_revision + 1,
    last_seen_at = now(),
    last_sync_at = now(),
    last_snapshot_at = case when p_used then now() else coalesce(devices.last_snapshot_at, now()) end,
    last_snapshot_hash = hash,
    recipe_id = drawing.recipe ->> 'id',
    recovery_state = 'ready'
  where devices.id = habit.id;
end;
$$;

revoke all on function public.save_app_habit(uuid, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Carrying out what the app asks
-- ---------------------------------------------------------------------------

-- Done days are stored, and one day of every week (app_habit_fill_weeks). Returns why the days can't be, or null.
create function public.store_app_habit_days(p_habit public.devices, p_updates jsonb)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  era integer := coalesce(public.device_active_history_era(p_habit.id), 1);
  today date := public.logical_local_date_for_timestamp(now(), p_habit.timezone, p_habit.day_reset_time);
  item jsonb;
  item_date date;
begin
  -- All of them are looked at before the first is stored: a no changes nothing.
  for item in select value from jsonb_array_elements(p_updates) loop
    if jsonb_typeof(item -> 'is_done') is distinct from 'boolean'
      or coalesce(item ->> 'local_date', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    then
      return 'A day needs its date, and whether it is done.';
    end if;

    begin
      item_date := (item ->> 'local_date')::date;
    exception when datetime_field_overflow then
      return 'A day needs its date, and whether it is done.';
    end;

    -- As many days as a board keeps.
    if item_date not between today - 167 and today then
      return 'This day can''t be changed.';
    end if;
  end loop;

  for item in select value from jsonb_array_elements(p_updates) loop
    item_date := (item ->> 'local_date')::date;
    if (item ->> 'is_done')::boolean then
      insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from, updated_by_user_id)
      values (p_habit.id, era, item_date, true, now(), 'cloud', auth.uid())
      on conflict (device_id, history_era, local_date) do update set is_done = true, effective_at = now();
    else
      delete from public.device_day_states states
      where states.device_id = p_habit.id
        and states.history_era = era
        and states.local_date = item_date;
    end if;
  end loop;

  -- Years of days, far from what one person can do; stops a script that starts one habit after the other.
  if (select count(*) from public.device_day_states states where states.device_id = p_habit.id) > 10000 then
    raise exception 'This habit already stores too many days.';
  end if;

  return null;
end;
$$;

revoke all on function public.store_app_habit_days(public.devices, jsonb) from public, anon, authenticated;

create function public.play_app_habit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  habit public.devices;
  today date;
  was_done boolean;
  refusal text;
  wanted_timezone text;
begin
  if not exists (select 1 from public.devices devices where devices.id = new.device_id and devices.in_app) then
    return new;
  end if;

  -- Two phones of one person take turns.
  select * into habit from public.devices devices where devices.id = new.device_id for update;

  if new.kind = 'set_day_state' then
    today := public.logical_local_date_for_timestamp(now(), habit.timezone, habit.day_reset_time);
    was_done := exists (
      select 1 from public.device_day_states states
      where states.device_id = habit.id
        and states.history_era = public.device_active_history_era(habit.id)
        and states.local_date = today
        and states.is_done
    );
    refusal := public.store_app_habit_days(habit, jsonb_build_array(new.payload));
    if refusal is null then
      perform public.save_app_habit(habit.id, true);
      if new.payload ->> 'local_date' = today::text and (new.payload ->> 'is_done')::boolean and not was_done then
        perform public.flash_followers_of_app_habit(habit.id);
      end if;
    end if;

  elsif new.kind = 'apply_history_draft' then
    -- The weekly goals of the draft are stored by apply_history_draft_from_app.
    refusal := case
      when jsonb_typeof(coalesce(new.payload -> 'updates', '[]'::jsonb)) <> 'array' then 'A day needs its date, and whether it is done.'
      else public.store_app_habit_days(habit, coalesce(new.payload -> 'updates', '[]'::jsonb))
    end;
    if refusal is null then
      perform public.save_app_habit(habit.id, true);
    end if;

  elsif new.kind = 'apply_device_settings' then
    wanted_timezone := new.payload ->> 'timezone';
    update public.devices devices
    set
      name = coalesce(nullif(btrim(coalesce(new.payload ->> 'name', '')), ''), devices.name),
      timezone = case when public.is_valid_device_timezone(wanted_timezone) then wanted_timezone else devices.timezone end,
      day_reset_time = coalesce((new.payload ->> 'day_reset_time')::time, devices.day_reset_time),
      weekly_target = coalesce((new.payload ->> 'weekly_target')::smallint, devices.weekly_target),
      palette_preset = coalesce(new.payload ->> 'palette_preset', devices.palette_preset),
      palette_custom = coalesce(new.payload -> 'palette_custom', devices.palette_custom),
      reward_enabled = coalesce((new.payload ->> 'reward_enabled')::boolean, devices.reward_enabled),
      reward_type = coalesce((new.payload ->> 'reward_type')::public.device_reward_type, devices.reward_type),
      reward_trigger = coalesce((new.payload ->> 'reward_trigger')::public.device_reward_trigger, devices.reward_trigger)
    where devices.id = habit.id;
    perform public.save_app_habit(habit.id, false);

  elsif new.kind = 'apply_board_recipe' then
    -- The mode, the start and the goals are stored already (board_habit_eras, board_weekly_target_changes).
    perform public.save_app_habit(habit.id, false);

  elsif new.kind in ('reset_history', 'restore_board_backup') then
    -- A new habit, or one that comes from a board: its days are in place.
    perform public.save_app_habit(habit.id, true);

  elsif new.kind = 'request_runtime_snapshot' then
    perform public.save_app_habit(habit.id, false);

  elsif new.kind = 'factory_reset' and habit.account_removal_state = 'pending_device_reset' then
    -- remove_device_from_account_from_app: the habit is deleted.
    perform public.finalize_device_account_removal(habit.id, auth.uid(), 'device_confirmed');

  else
    refusal := 'This habit has no board yet.';
  end if;

  if refusal is null then
    new.status := 'applied';
    new.applied_at := now();
  else
    new.status := 'failed';
    new.failed_at := now();
    new.last_error := refusal;
  end if;
  new.delivered_at := now();
  return new;
end;
$$;

revoke all on function public.play_app_habit() from public, anon, authenticated;

-- Runs after the other triggers, which check and fit the command (name order).
create trigger play_app_habit
before insert on public.device_commands
for each row
execute function public.play_app_habit();

-- No hardware may ever answer for a habit in the app.
create function public.app_habit_has_no_hardware()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.devices devices where devices.id = new.device_id and devices.in_app) then
    raise exception 'A habit in the app has no board.';
  end if;
  return new;
end;
$$;

revoke all on function public.app_habit_has_no_hardware() from public, anon, authenticated;

create trigger app_habit_has_no_hardware
before insert on public.device_auth_tokens
for each row
execute function public.app_habit_has_no_hardware();

create trigger app_habit_has_no_hardware
before insert on public.device_identities
for each row
execute function public.app_habit_has_no_hardware();

-- ---------------------------------------------------------------------------
-- The end of an app habit: moved onto a board, or deleted
-- ---------------------------------------------------------------------------

-- At the end of the transaction, because the function that moves or removes it
-- still uses the row.
create function public.clear_away_app_habit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if exists (select 1 from public.devices devices where devices.id = new.id and devices.board_id is not null) then
    return null;
  end if;

  delete from public.devices devices where devices.id = new.id and devices.in_app;
  -- Deleted, not moved: no board carries its history.
  delete from public.boards boards
  where boards.id = old.board_id
    and not exists (select 1 from public.devices devices where devices.board_id = boards.id);
  return null;
end;
$$;

revoke all on function public.clear_away_app_habit() from public, anon, authenticated;

create constraint trigger clear_away_app_habit
after update of board_id on public.devices
deferrable initially deferred
for each row
when (old.in_app and old.board_id is not null and new.board_id is null)
execute function public.clear_away_app_habit();

-- ---------------------------------------------------------------------------
-- Starting
-- ---------------------------------------------------------------------------

create function public.create_app_habit_device(
  p_user_id uuid,
  p_name text,
  p_weekly_target integer,
  p_timezone text,
  p_day_reset_time time,
  p_palette_preset text
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_board_id uuid;
  new_device_id uuid;
begin
  insert into public.boards (owner_user_id) values (p_user_id) returning id into new_board_id;

  -- Private from the start, also for someone who shows their boards (board_follows_owner_choice): that
  -- answer is about boards. Like any hidden board, it reaches only the followers its owner follows too.
  update public.boards boards set visibility = 'private' where boards.id = new_board_id and boards.visibility <> 'private';
  delete from public.board_follows follows
  where follows.board_id = new_board_id
    and not public.community_follows_person(p_user_id, follows.follower_user_id);

  insert into public.devices (
    hardware_uid, hardware_profile, firmware_version, in_app, board_id, name, weekly_target, timezone, day_reset_time,
    palette_preset, recipe_engine, recipe_id, flash_for_following
  )
  values (
    -- Not a form a board's ID can have.
    'app-habit:' || gen_random_uuid(), 'app', 'none', true, new_board_id, p_name, p_weekly_target, p_timezone, p_day_reset_time,
    p_palette_preset, 1, 'weekly_goal', false
  )
  returning id into new_device_id;

  insert into public.device_memberships (device_id, user_id, role, status, approved_by_user_id, approved_at)
  values (new_device_id, p_user_id, 'owner', 'approved', p_user_id, now());

  return new_device_id;
end;
$$;

revoke all on function public.create_app_habit_device(uuid, text, integer, text, time, text) from public, anon, authenticated;

-- p_weekly_target null: Simple, without a weekly goal.
-- Answers {"status": "ok", "device_id", "board_id"}, also when the person has one already (a second tap, a
-- second phone), or why not: has_board, too_many, full, closed.
create function public.start_app_habit(
  p_name text,
  p_timezone text,
  p_weekly_target integer default null,
  p_daily_minimum text default null,
  p_palette_preset text default 'classic'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  limits public.app_habit_settings;
  mine record;
  habit_name text := coalesce(nullif(btrim(coalesce(p_name, '')), ''), 'Habit Name');
  new_device_id uuid;
  new_board_id uuid;
  started_on date;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  if p_weekly_target is not null and p_weekly_target not between 1 and 7 then
    raise exception 'Weekly target must be between 1 and 7.';
  end if;

  if not public.is_valid_device_timezone(p_timezone) then
    raise exception 'A time zone is required.';
  end if;

  if exists (
    select 1 from public.account_deletion_requests requests
    where requests.user_id = me and requests.status in ('pending', 'in_review')
  ) then
    raise exception 'This account is being deleted.';
  end if;

  -- The same key a claim takes (redeem_device_claim_internal).
  perform pg_advisory_xact_lock(hashtextextended('addone.device-claim.' || me::text, 0));

  select devices.id, devices.board_id, devices.in_app
  into mine
  from public.device_memberships memberships
  join public.devices devices on devices.id = memberships.device_id
  where memberships.user_id = me
    and memberships.role = 'owner'
    and memberships.status = 'approved'
  order by devices.in_app desc
  limit 1;

  if found then
    return case
      when mine.in_app then jsonb_build_object('status', 'ok', 'device_id', mine.id, 'board_id', mine.board_id)
      else jsonb_build_object('status', 'has_board')
    end;
  end if;

  select * into limits from public.app_habit_settings;
  if limits.enabled is not true then
    return jsonb_build_object('status', 'closed');
  end if;

  -- One at a time from here, so that the counts hold.
  perform pg_advisory_xact_lock(hashtextextended('addone.app-habit-start', 0));

  if (select count(*) from public.devices devices where devices.in_app) >= limits.max_habits then
    return jsonb_build_object('status', 'closed');
  end if;

  -- Counted by the starts, not by the habits: one that was deleted or moved onto a board still started today.
  if (
    select count(*) from public.community_actions actions
    where actions.action = 'app_habit_start' and actions.created_at > now() - interval '1 day'
  ) >= limits.max_new_per_day then
    return jsonb_build_object('status', 'full');
  end if;

  if not public.community_take_action(me, 'app_habit_start', limits.max_starts_per_person_per_day, interval '1 day') then
    return jsonb_build_object('status', 'too_many');
  end if;

  new_device_id := public.create_app_habit_device(
    me, habit_name, coalesce(p_weekly_target, 5), p_timezone, '00:00', coalesce(p_palette_preset, 'classic')
  );

  -- The first history was made with the row (sync_active_board_habit_era_from_device).
  update public.board_habit_eras eras
  set
    daily_minimum = nullif(btrim(coalesce(p_daily_minimum, '')), ''),
    recipe = public.board_recipe_for_id(case when p_weekly_target is null then 'simple' else 'weekly_goal' end),
    recipe_requested_at = now()
  from public.devices devices
  where devices.id = new_device_id
    and eras.board_id = devices.board_id
  returning eras.board_id, eras.habit_started_on_local into new_board_id, started_on;

  if p_weekly_target is null then
    insert into public.board_weekly_target_changes (board_id, history_era, effective_week_start, weekly_target)
    values (new_board_id, 1, public.history_week_start(started_on, 'monday') - 140, null);
  end if;

  perform public.save_app_habit(new_device_id, true);

  return jsonb_build_object('status', 'ok', 'device_id', new_device_id, 'board_id', new_board_id);
end;
$$;

revoke all on function public.start_app_habit(text, text, integer, text, text) from public, anon;
grant execute on function public.start_app_habit(text, text, integer, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- From the app onto a board, and back
-- ---------------------------------------------------------------------------

-- A board that waits for its days still reports the zone and day end it had
-- before. Like its name and goal, they don't count until it has the days: sent
-- again, the days would be built for another today.
select pg_temp.change_passage(
  'public.upload_device_runtime_snapshot(text, text, bigint, date, integer, jsonb, jsonb, jsonb, text, timestamptz, jsonb)',
  $old$    next_ambient_auto := null;
$old$,
  $new$    next_ambient_auto := null;
    next_timezone := null;
    next_day_reset_time := null;
$new$
);

select pg_temp.change_passage(
  'public.restore_owned_board_to_device_from_app(uuid, uuid, uuid)',
  $old$  is_replacement_restore := source_truth_device.id <> target_device.id;
$old$,
  $new$  is_replacement_restore := source_truth_device.id <> target_device.id;

  if source_truth_device.in_app and is_replacement_restore then
    perform public.app_habit_fill_weeks(source_truth_device.id);

    -- The habit keeps its time zone and the hour its day ends: a new board starts on the factory's zone,
    -- where today can be another day. A board known to have no recipe engine keeps its own zone: such
    -- firmware runs most zones on Pacific time without saying so. What only a board has, its light,
    -- stays the board's.
    update public.devices devices
    set day_reset_time = source_truth_device.day_reset_time,
        timezone = case
          when devices.recipe_engine >= 1 or devices.last_snapshot_at is null then source_truth_device.timezone
          else devices.timezone
        end
    where devices.id = target_device.id
    returning * into target_device;
    source_truth_device.brightness := target_device.brightness;
    source_truth_device.ambient_auto := target_device.ambient_auto;

    -- Shown, the habit was seen by people who looked for its owner. On a board it would be under
    -- Everyone too, so without a "show" for boards it is hidden until its owner says so. Who follows
    -- it goes on following.
    update public.boards boards
    set visibility = 'private'
    where boards.id = source_board.id
      and boards.visibility <> 'private'
      and not exists (select 1 from public.board_choices choices where choices.user_id = source_board.owner_user_id and choices.shown);
  end if;
$new$
);

-- The habit a new board came with, when nothing was ever recorded on it, would
-- stay behind as an empty one.
select pg_temp.change_passage(
  'public.restore_owned_board_to_device_from_app(uuid, uuid, uuid)',
  $old$    perform public.archive_board_if_orphaned(previous_target_board_id);
$old$,
  $new$    perform public.archive_board_if_orphaned(previous_target_board_id);

    if source_truth_device.in_app then
      delete from public.boards boards
      where boards.id = previous_target_board_id
        and boards.archived_at is not null
        and not exists (
          select 1
          from public.board_habit_eras eras
          join public.device_day_states states
            on states.device_id = target_device.id
           and states.history_era = eras.history_era
           and states.is_done
          where eras.board_id = boards.id
        );
    end if;
$new$
);

-- Every way a habit goes from the app onto a board. Without p_replaces_days the
-- board has to be empty: nobody was asked, and it may have been pressed since it
-- said so. Two setups at once take turns, and only the first gets the habit.
-- Asked again after a lost answer, it says that the habit is on this board;
-- when the board didn't take the days, it sends them again.
create function public.move_app_habit_to_board(
  p_target_device_id uuid,
  p_source_board_id uuid,
  p_replaces_days boolean default false,
  p_request_id uuid default gen_random_uuid()
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  sent public.device_commands;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  if not public.is_device_owner(p_target_device_id) then
    raise exception 'Only the owner can move a habit onto this board.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('addone.device-claim.' || me::text, 0));
  perform 1 from public.devices devices where devices.id = p_target_device_id for update;

  if exists (select 1 from public.devices devices where devices.id = p_target_device_id and devices.board_id = p_source_board_id and not devices.in_app) then
    select * into sent
    from public.device_commands commands
    where commands.device_id = p_target_device_id
      and commands.kind = 'restore_board_backup'
      and commands.payload ->> 'board_id' = p_source_board_id::text
    order by commands.requested_at desc
    limit 1;

    if sent.status in ('queued', 'delivered', 'applied') then
      return jsonb_build_object('board_id', p_source_board_id, 'command_id', sent.id, 'status', sent.status);
    end if;

    if sent.id is not null then
      return public.restore_current_board_to_device_from_app(p_target_device_id, p_request_id);
    end if;
  end if;

  if not exists (
    select 1
    from public.devices devices
    join public.boards boards on boards.id = devices.board_id
    where boards.id = p_source_board_id
      and boards.owner_user_id = me
      and devices.in_app
      and devices.id <> p_target_device_id
  ) then
    raise exception 'This habit is no longer in the app.';
  end if;

  if p_replaces_days is not true then
    if exists (
      select 1
      from public.device_day_states states
      where states.device_id = p_target_device_id
        and states.history_era = public.device_active_history_era(p_target_device_id)
        and states.is_done
    ) then
      raise exception 'This board has days of its own.';
    end if;

    if exists (
      select 1
      from public.devices devices
      join public.boards boards on boards.id = devices.board_id
      where devices.id = p_target_device_id
        and boards.awaiting_first_snapshot
    ) then
      raise exception 'This board has not said which days it holds.';
    end if;
  end if;

  return public.restore_owned_board_to_device_from_app(p_target_device_id, p_source_board_id, p_request_id);
end;
$$;

revoke all on function public.move_app_habit_to_board(uuid, uuid, boolean, uuid) from public, anon;
grant execute on function public.move_app_habit_to_board(uuid, uuid, boolean, uuid) to authenticated;

-- The other way: the only board broke or goes away, and the habit goes on in
-- the app with all its days. The board leaves the account, as it does when a
-- habit moves to another board.
create function public.keep_habit_in_app(p_device_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  board_device public.devices;
  new_device_id uuid;
  empty_board_id uuid;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  if not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can keep this habit.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('addone.device-claim.' || me::text, 0));

  select * into board_device from public.devices devices where devices.id = p_device_id for update;

  if board_device.in_app then
    return jsonb_build_object('status', 'ok', 'device_id', board_device.id, 'board_id', board_device.board_id);
  end if;

  if board_device.board_id is null then
    raise exception 'This device has no board.';
  end if;

  -- One habit in the app, for someone without a board.
  if (
    select count(*) from public.device_memberships memberships
    where memberships.user_id = me and memberships.role = 'owner' and memberships.status = 'approved'
  ) > 1 then
    return jsonb_build_object('status', 'has_board');
  end if;

  if (select settings.enabled from public.app_habit_settings settings) is not true then
    return jsonb_build_object('status', 'closed');
  end if;

  -- The numbers for everybody don't count here: a board leaves for each habit that is kept, and a no would cost its days.
  if not public.community_take_action(
    me, 'app_habit_start', (select settings.max_starts_per_person_per_day from public.app_habit_settings settings), interval '1 day'
  ) then
    return jsonb_build_object('status', 'too_many');
  end if;

  new_device_id := public.create_app_habit_device(
    me, board_device.name, board_device.weekly_target, board_device.timezone, board_device.day_reset_time, board_device.palette_preset
  );
  select devices.board_id into empty_board_id from public.devices devices where devices.id = new_device_id;

  perform public.restore_owned_board_to_device_from_app(new_device_id, board_device.board_id, gen_random_uuid());
  delete from public.boards boards where boards.id = empty_board_id;

  return jsonb_build_object('status', 'ok', 'device_id', new_device_id, 'board_id', board_device.board_id);
end;
$$;

revoke all on function public.keep_habit_in_app(uuid) from public, anon;
grant execute on function public.keep_habit_in_app(uuid) to authenticated;

commit;
