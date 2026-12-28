-- A habit in the app without a board.
--
-- Fails if: a second habit can be started next to the first or next to a real
-- board, a press isn't there at once, a day of the future or from before the
-- 24 weeks is stored, somebody else can change or read it, a script can start
-- habits without end, hardware can answer for it, a deleted habit leaves
-- anything behind, days get lost on the way onto a board or back, Everyone
-- lists it, a start date fills the database, or it takes a board's place in
-- the account.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.sign_in(p_user uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
    set_config('request.jwt.claim.role', case when p_user is null then 'service_role' else 'authenticated' end, true),
    set_config('request.jwt.claims', case
      when p_user is null then '{"role":"service_role"}'
      else jsonb_build_object('sub', p_user, 'role', 'authenticated')::text
    end, true);
$$;

create function pg_temp.fails(p_query text, p_like text)
returns boolean language plpgsql as $$
begin
  execute p_query;
  return false;
exception when others then
  return sqlerrm like p_like;
end;
$$;

create function pg_temp.done_days(p_device uuid)
returns date[] language sql as $$
  select coalesce(array_agg(states.local_date order by states.local_date), '{}'::date[])
  from public.device_day_states states
  where states.device_id = p_device and states.is_done and states.history_era = public.device_active_history_era(p_device);
$$;

create function pg_temp.lit_days(p_device uuid)
returns date[] language sql as $$
  select coalesce(array_agg(snapshots.current_week_start - (weeks.back::integer - 1) * 7 + days.day::integer - 1
    order by snapshots.current_week_start - (weeks.back::integer - 1) * 7 + days.day::integer - 1), '{}'::date[])
  from public.device_runtime_snapshots snapshots
  cross join lateral jsonb_array_elements(snapshots.board_days) with ordinality as weeks(week, back)
  cross join lateral jsonb_array_elements(weeks.week) with ordinality as days(lit, day)
  where snapshots.device_id = p_device and days.lit::boolean
    and snapshots.revision = (select max(newest.revision) from public.device_runtime_snapshots newest where newest.device_id = p_device);
$$;

create function pg_temp.press(p_device uuid, p_date date, p_done boolean default true)
returns text language sql as $$
  select public.request_day_state_from_app(p_device, p_date, p_done) ->> 'status';
$$;

create function pg_temp.today(p_device uuid)
returns date language sql as $$
  select public.logical_local_date_for_timestamp(now(), devices.timezone, devices.day_reset_time) from public.devices devices where devices.id = p_device;
$$;

\set ana '10100000-0000-4000-8000-000000000001'
\set ben '10100000-0000-4000-8000-000000000002'
\set cleo '10100000-0000-4000-8000-000000000003'

insert into auth.users (id, email) values
  (:'ana', 'test-app-habit-ana@example.invalid'),
  (:'ben', 'test-app-habit-ben@example.invalid'),
  (:'cleo', 'test-app-habit-cleo@example.invalid');
update public.community_settings set community_enabled = true where id;
update public.device_identity_settings set legacy_ownerless_claim_enabled = true where id;

-- ---------------------------------------------------------------------------
-- Starting
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(:'ana');
select pg_temp.assert(pg_temp.fails($$select public.start_app_habit('Read', 'Nowhere/City')$$, 'A time zone%'), 'a made-up time zone was taken');
select pg_temp.assert(pg_temp.fails($$select public.start_app_habit('Read', 'Europe/Kyiv', 8)$$, 'Weekly target%'), 'a goal of 8 days was taken');

select public.start_app_habit('  Read  ', 'Europe/Kyiv', 3, 'One page', 'classic') as started \gset
select :'started'::jsonb ->> 'device_id' as habit, :'started'::jsonb ->> 'board_id' as board \gset
select pg_temp.assert(:'started'::jsonb ->> 'status' = 'ok', 'a habit could not be started');
select pg_temp.assert(public.start_app_habit('Run', 'Europe/Kyiv') ->> 'device_id' = :'habit', 'a second tap started a second habit');
select pg_temp.assert(
  (select row(devices.name, devices.weekly_target, devices.in_app, devices.recovery_state, devices.recipe_id, devices.last_runtime_revision)::text
   from public.devices devices where devices.id = :'habit') = '(Read,3,t,ready,weekly_goal,1)', 'the habit is stored wrong');
select pg_temp.assert(
  (select current_habit_name = 'Read' and current_daily_minimum = 'One page' and current_weekly_target = 3 and recorded_days_total = 0
     and current_habit_started_on_local = pg_temp.today(:'habit')
   from public.list_device_history_metrics_for_user()), 'the name, minimum, goal or start is wrong');
select pg_temp.assert((select visibility = 'private' from public.boards where id = :'board'), 'a new habit is shown to others');
select pg_temp.assert(
  (select public.runtime_week_targets_json_is_valid(week_targets) and public.board_days_json_is_valid(board_days) and public.day_log_json_is_valid(day_log)
     and (day_log ->> 'end')::date = pg_temp.today(:'habit')
   from public.device_runtime_snapshots where device_id = :'habit'), 'the snapshot has another shape than a board''s');

-- ---------------------------------------------------------------------------
-- Pressing
-- ---------------------------------------------------------------------------

select pg_temp.today(:'habit') as today \gset
select pg_temp.assert(pg_temp.press(:'habit', :'today') = 'applied', 'a press waits for a board');
select pg_temp.assert(pg_temp.lit_days(:'habit') = array[:'today'::date], 'a press is not on the board at once');
select pg_temp.assert((select count(*) = 1 from public.device_runtime_snapshots where device_id = :'habit'), 'snapshots pile up');
select pg_temp.assert(pg_temp.press(:'habit', :'today') = 'applied', 'a second phone''s press fails');
select pg_temp.assert(pg_temp.lit_days(:'habit') = array[:'today'::date], 'pressing on two phones changed the day back');
select pg_temp.assert(pg_temp.press(:'habit', :'today', false) = 'applied', 'a press can''t be taken back');
select pg_temp.assert(pg_temp.lit_days(:'habit') = '{}', 'a day taken back still shines');

select pg_temp.assert(pg_temp.press(:'habit', :'today'::date + 1) = 'failed', 'tomorrow could be done today');
select pg_temp.assert(pg_temp.press(:'habit', :'today'::date - 168) = 'failed', 'a day older than 24 weeks was stored');
select pg_temp.assert(pg_temp.done_days(:'habit') = '{}', 'a refused day was stored');
select pg_temp.assert(public.apply_history_draft_from_app(
    :'habit',
    jsonb_build_array(
      jsonb_build_object('local_date', :'today', 'is_done', true),
      jsonb_build_object('local_date', :'today'::date + 1, 'is_done', true)
    ),
    1, gen_random_uuid(), null, null
  ) ->> 'status' = 'failed', 'a draft with tomorrow in it was taken');
select pg_temp.assert(pg_temp.done_days(:'habit') = '{}', 'half of a refused draft was stored');

-- Several days at once, with weekly goals, as History sends them.
select pg_temp.assert(public.apply_history_draft_from_app(
    :'habit',
    jsonb_build_array(
      jsonb_build_object('local_date', :'today', 'is_done', true),
      jsonb_build_object('local_date', :'today'::date - 1, 'is_done', true),
      jsonb_build_object('local_date', :'today'::date - 150, 'is_done', true)
    ),
    1, gen_random_uuid(), public.history_week_start(:'today', 'monday'),
    (select jsonb_agg(case when back = 1 then 2 else 3 end order by back) from generate_series(0, 20) back)
  ) ->> 'status' = 'applied', 'History could not be saved');
select pg_temp.assert(pg_temp.done_days(:'habit') = array[:'today'::date - 150, :'today'::date - 1, :'today'::date], 'History lost a day');
select pg_temp.assert(pg_temp.lit_days(:'habit') = array[:'today'::date - 1, :'today'::date], 'History is not on the board');
select pg_temp.assert((select week_targets -> 1 = '2' and week_targets -> 0 = '3' and week_targets -> 2 = '3'
  from public.device_runtime_snapshots where device_id = :'habit'), 'a week''s goal is not on the board');
select pg_temp.assert(public.day_log_says_done((select day_log from public.device_runtime_snapshots where device_id = :'habit'), :'today'::date - 150),
  'the 24 weeks miss a day');

-- Name, goal, colors, the hour a day ends, the time zone.
select public.update_active_habit_metadata_from_app(:'habit', 'Read more', 'Two pages', 5,
  '{"palette_preset":"ocean","timezone":"America/Los_Angeles","day_reset_time":"03:00"}');
select pg_temp.assert(
  (select row(devices.name, devices.weekly_target, devices.palette_preset, devices.timezone, devices.day_reset_time)::text
   from public.devices devices where devices.id = :'habit') = '("Read more",5,ocean,America/Los_Angeles,03:00:00)', 'settings are not saved');
select pg_temp.assert((select settings ->> 'name' = 'Read more' and week_targets -> 0 = '5' and week_targets -> 2 = '3'
  from public.device_runtime_snapshots where device_id = :'habit'), 'settings are not on the board');
-- In Los Angeles Kyiv's today may not have begun: it stays stored and dark until then.
select pg_temp.assert(not exists (select 1 from unnest(pg_temp.lit_days(:'habit')) lit(day) where lit.day > pg_temp.today(:'habit')), 'a day that has not started shines');
select pg_temp.assert(pg_temp.done_days(:'habit') = array[:'today'::date - 150, :'today'::date - 1, :'today'::date], 'another time zone lost a day');
select public.update_active_habit_metadata_from_app(:'habit', 'Read', 'One page', 3, '{"timezone":"Europe/Kyiv","day_reset_time":"00:00"}');

-- Simple and back.
select public.update_active_habit_metadata_from_app(:'habit', 'Read', 'One page', null);
select pg_temp.assert((select settings -> 'recipe' ->> 'id' = 'simple' and week_targets -> 0 = '0' and week_targets -> 2 = '3'
  from public.device_runtime_snapshots where device_id = :'habit'), 'Simple is not on the board');
select pg_temp.assert((select recipe_id = 'simple' from public.devices where id = :'habit'), 'Simple is not confirmed');
select public.update_active_habit_metadata_from_app(:'habit', 'Read', 'One page', 3, '{"recipe_id":"weekly_goal"}');
select pg_temp.assert((select settings -> 'recipe' ->> 'id' = 'weekly_goal' and week_targets -> 0 = '3'
  from public.device_runtime_snapshots where device_id = :'habit'), 'the weekly goal is not back');

-- Started earlier.
select public.set_active_habit_start_date_from_app(:'habit', :'today'::date - 30);
select pg_temp.assert((select (settings ->> 'anchor_date')::date = :'today'::date - 30
  from public.device_runtime_snapshots where device_id = :'habit'), 'the start is not on the board');
-- A missed week counts: day 30 to today is at least four weeks with a goal.
select pg_temp.assert((select goal_weeks_total >= 4 from public.list_device_history_metrics_for_user()), 'missed weeks are not counted');

-- What only a board can do is refused, and says why.
select pg_temp.assert(public.enter_wifi_recovery_from_app(:'habit') ->> 'status' = 'failed', 'a habit without a board looked for Wi-Fi');
select pg_temp.assert((select last_error = 'This habit has no board yet.' from public.device_commands
  where device_id = :'habit' and kind = 'enter_wifi_recovery'), 'a refusal doesn''t say why');
select pg_temp.assert(public.request_device_factory_reset_from_app(:'habit') ->> 'status' = 'failed', 'a habit without a board was reset');
select pg_temp.assert(public.request_runtime_snapshot_from_app(:'habit') ->> 'status' = 'applied', 'a habit without a board can''t be refreshed');

-- ---------------------------------------------------------------------------
-- Others
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(:'ben');
select pg_temp.assert(pg_temp.fails(format('select public.request_day_state_from_app(%L, %L, true)', :'habit', :'today'), 'Only the owner%'), 'somebody else pressed');
select pg_temp.assert(pg_temp.fails(format('select public.keep_habit_in_app(%L)', :'habit'), 'Only the owner%'), 'somebody else moved it');
set local role authenticated;
select pg_temp.assert((select count(*) = 0 from public.devices), 'somebody else sees the habit');
select pg_temp.assert((select count(*) = 0 from public.device_runtime_snapshots), 'somebody else sees the days');
select pg_temp.assert(pg_temp.fails('select * from public.app_habit_settings', 'permission denied%'), 'the limits can be read');
select pg_temp.assert(pg_temp.fails(format('select * from public.app_habit_drawing(%L)', :'habit'), 'permission denied%'), 'the drawing can be read');
select pg_temp.assert(pg_temp.fails(format('select public.save_app_habit(%L, true)', :'habit'), 'permission denied%'), 'the snapshot can be written');
select pg_temp.assert(pg_temp.fails(format('select public.flash_followers_of_app_habit(%L)', :'habit'), 'permission denied%'), 'flashes can be sent');
reset role;
select pg_temp.sign_in(null);
select pg_temp.assert(pg_temp.fails(format('select public.store_device_auth_token_hash(%L, %L)', :'habit', 'abc'), 'A habit in the app has no board.'), 'hardware can answer for it');
select hardware_uid as uid from public.devices where id = :'habit' \gset
select pg_temp.assert(public.device_identity_uid_is_wellformed(:'uid') is not true, 'a board could have the ID of an app habit');

-- Shown, it can be found and followed, and is not under Everyone.
select pg_temp.sign_in(:'ana');
select pg_temp.assert(public.get_my_board_choice() ->> 'boards' = '0', 'a habit in the app counts as a board');
select public.join_community('t101ana', 'Ana', true);
select public.set_board_visibility(:'habit', 'public');
select pg_temp.sign_in(:'ben');
select public.join_community('t101ben', 'Ben', true);
select pg_temp.assert(not exists (select 1 from public.list_community_boards() where board_id = :'board'), 'Everyone lists a habit without a board');
select public.follow_person(:'ana');
select pg_temp.assert((select count(*) = 1 from public.list_following_boards() boards where boards.board_id = :'board'), 'the habit can''t be followed');

-- Seen as it is today, also when nobody opened the app for a while.
update public.device_runtime_snapshots set current_week_start = current_week_start - 14 where device_id = :'habit';
select pg_temp.assert((select current_week_start + today_row = :'today'::date from public.list_following_boards() where board_id = :'board'),
  'followers see an old board');

-- Ben's real board lights up when Ana does the habit.
select pg_temp.sign_in(null);
select public.register_factory_device('AO_TESTBEN', 'test-app-habit-ben');
select public.claim_device_for_user(:'ben', 'AO_TESTBEN');
select id as bens from public.devices where hardware_uid = 'AO_TESTBEN' \gset
update public.devices set last_seen_at = now(), recipe_engine = 1, flash_quiet_hours = false where id = :'bens';
select pg_temp.sign_in(:'ana');
select pg_temp.press(:'habit', :'today', false);
select pg_temp.assert(pg_temp.press(:'habit', :'today') = 'applied', 'a press with a follower fails');
select pg_temp.assert((select count(*) = 1 and min(status::text) = 'queued' from public.device_commands
  where device_id = :'bens' and kind = 'play_friend_celebration' and not payload ? 'source_device_id'), 'a friend''s board stays dark');
select pg_temp.press(:'habit', :'today');
select pg_temp.assert((select count(*) = 1 from public.device_commands where device_id = :'bens' and kind = 'play_friend_celebration'),
  'a day done twice flashes twice');

-- Someone with a board is not offered one.
select pg_temp.sign_in(:'ben');
select pg_temp.assert(public.start_app_habit('Run', 'Europe/Kyiv') ->> 'status' = 'has_board', 'a person with a board started a habit without one');

-- ---------------------------------------------------------------------------
-- A real board joins
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(null);
select public.register_factory_device('AO_TESTANA', 'test-app-habit-ana');
select public.claim_device_for_user(:'ana', 'AO_TESTANA');
select id as anas, board_id as empty_board from public.devices where hardware_uid = 'AO_TESTANA' \gset
update public.devices set recipe_engine = 1, timezone = 'Europe/Kyiv', brightness = 70 where id = :'anas';
-- Between midnight and two in Kyiv a later start of the day would put the presses into tomorrow.
select case when (now() at time zone 'Europe/Kyiv')::time < '02:00' then '00:00:00' else '02:00:00' end as day_start \gset
update public.devices set day_reset_time = :'day_start' where id = :'habit';
select pg_temp.sign_in(:'ana');
select pg_temp.assert((public.get_my_board_choice() ->> 'boards') = '1' and (public.get_my_board_choice() ->> 'first_board')::boolean, 'the first board is not the first');
select pg_temp.done_days(:'habit') as days_before \gset
-- Nobody was asked, and the board hasn't said that it is empty.
select pg_temp.assert(pg_temp.fails(format('select public.move_app_habit_to_board(%L, %L)', :'anas', :'board'), '%not said which days%'), 'a board that may have days was taken as empty');
select pg_temp.sign_in(:'ben');
select pg_temp.assert(pg_temp.fails(format('select public.move_app_habit_to_board(%L, %L, true)', :'bens', :'board'), '%no longer in the app.'), 'somebody else took the habit');
select pg_temp.assert(pg_temp.fails(format('select public.move_app_habit_to_board(%L, %L, true)', :'anas', :'board'), 'Only the owner%'), 'somebody else moved the habit');
select pg_temp.sign_in(:'ana');
select public.move_app_habit_to_board(:'anas', :'board', true) as moved \gset
set constraints all immediate;
set constraints all deferred;

select pg_temp.assert(pg_temp.done_days(:'anas') = :'days_before'::date[], 'days got lost on the way onto the board');
select pg_temp.assert((select board_id = :'board' and name = 'Read' and brightness = 70 and day_reset_time = :'day_start' from public.devices where id = :'anas'),
  'the board did not take over the habit, or lost its own light');
select pg_temp.assert((select payload -> 'settings' ->> 'day_reset_time' = :'day_start' and (payload -> 'settings' ->> 'brightness')::integer = 70
    and public.day_log_says_done(payload -> 'day_log', :'today'::date - 150) and payload ->> 'anchor_date' = (:'today'::date - 30)::text
  from public.device_commands where device_id = :'anas' and kind = 'restore_board_backup' and status = 'queued'), 'the board is sent something else');
select pg_temp.assert(not exists (select 1 from public.devices where id = :'habit'), 'the app habit is still there next to the board');
select pg_temp.assert(not exists (select 1 from public.boards where id = :'empty_board'), 'an empty habit stays behind');
select pg_temp.assert((public.get_my_board_choice() ->> 'first_board')::boolean, 'the first board is not the first after the habit moved onto it');
select pg_temp.assert(exists (select 1 from public.board_follows where board_id = :'board' and follower_user_id = :'ben'), 'followers got lost');
select pg_temp.assert(exists (select 1 from public.device_memberships where device_id = :'anas' and user_id = :'ben' and role = 'viewer' and status = 'approved'), 'followers don''t see the board');

-- Shown to people who looked Ana up, it must not be under Everyone before Ana says so.
select pg_temp.assert((select visibility = 'private' from public.boards where id = :'board'), 'the move showed the habit to everyone');
select pg_temp.assert(not (public.get_my_board_choice() ->> 'answered')::boolean, 'the move answered for Ana');
-- The answer got lost and the app asks again: the same move, not a second one.
select pg_temp.assert(public.move_app_habit_to_board(:'anas', :'board') ->> 'command_id' = :'moved'::jsonb ->> 'command_id'
  and (select count(*) = 1 from public.device_commands where device_id = :'anas' and kind = 'restore_board_backup'), 'asking again moved the habit twice');

-- The board carries it out and reports.
select pg_temp.sign_in(null);
select id as restore, (payload ->> 'source_snapshot_revision')::bigint + 1 as next_revision from public.device_commands
where device_id = :'anas' and kind = 'restore_board_backup' \gset
select public.ack_device_command('AO_TESTANA', 'test-app-habit-ana', :'restore', 'applied');
update public.devices set recovery_state = 'ready' where id = :'anas';
select public.upload_device_runtime_snapshot('AO_TESTANA', 'test-app-habit-ana', :'next_revision', drawing.current_week_start, drawing.today_row,
  drawing.board_days, jsonb_build_object('name', 'Read', 'weekly_target', 3, 'timezone', 'Europe/Kyiv', 'recipe', drawing.recipe, 'recipe_caps', 1), drawing.week_targets, null, now(), drawing.day_log)
from (
  select (payload ->> 'current_week_start')::date as current_week_start, (payload ->> 'today_row')::integer as today_row, payload -> 'board_days' as board_days,
    payload -> 'recipe' as recipe, payload -> 'week_targets' as week_targets, payload -> 'day_log' as day_log
  from public.device_commands where id = :'restore'
) drawing;
select pg_temp.assert(pg_temp.done_days(:'anas') = :'days_before'::date[], 'the board''s first report lost a day');
select pg_temp.sign_in(:'ben');
select pg_temp.assert(not exists (select 1 from public.list_community_boards() where board_id = :'board'), 'Everyone lists the board before Ana was asked');
select pg_temp.sign_in(:'ana');
select public.set_my_boards_shown(true);
select pg_temp.sign_in(:'ben');
select pg_temp.assert(exists (select 1 from public.list_community_boards() where board_id = :'board'), 'a board shown to everyone is not under Everyone');

-- ---------------------------------------------------------------------------
-- The board breaks: the habit goes on in the app
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(:'ana');
select public.keep_habit_in_app(:'anas') as kept \gset
set constraints all immediate;
set constraints all deferred;
select :'kept'::jsonb ->> 'device_id' as habit2 \gset
select pg_temp.assert(:'kept'::jsonb ->> 'status' = 'ok' and :'kept'::jsonb ->> 'board_id' = :'board', 'the habit could not be kept');
select pg_temp.assert(pg_temp.done_days(:'habit2') = :'days_before'::date[], 'days got lost on the way back');
select pg_temp.assert(pg_temp.lit_days(:'habit2') = array[:'today'::date - 1, :'today'::date], 'the kept habit is dark');
select pg_temp.assert((select in_app and recovery_state = 'ready' and board_id = :'board' and day_reset_time = :'day_start' from public.devices where id = :'habit2'), 'the kept habit is not ready');
select pg_temp.assert((select count(*) = 1 from public.boards where owner_user_id = :'ana'), 'keeping the habit left an empty one behind');
select pg_temp.assert((select board_id is null from public.devices where id = :'anas'), 'the board is still in the account');
select pg_temp.assert(exists (select 1 from public.board_follows where board_id = :'board' and follower_user_id = :'ben'), 'followers got lost on the way back');
select pg_temp.assert(pg_temp.press(:'habit2', pg_temp.today(:'habit2') - 2) = 'applied', 'the kept habit can''t be pressed');
set local role authenticated;
select pg_temp.assert((select count(*) = 1 from public.device_runtime_snapshots where device_id = :'habit2'), 'the owner can''t read the kept habit');
reset role;

-- A new habit starts empty; the old one stays in the history.
select pg_temp.assert(public.reset_device_history_from_app(:'habit2', 'Swim', null, null) ->> 'status' = 'applied', 'a new habit can''t be started');
select pg_temp.assert(pg_temp.lit_days(:'habit2') = '{}' and (select name = 'Swim' and recipe_id = 'simple' and recovery_state = 'ready'
  from public.devices where id = :'habit2'), 'a new habit starts with old days');
set local role authenticated;
select pg_temp.assert((select count(*) = 1 from public.device_runtime_snapshots where device_id = :'habit2'), 'the owner can''t read the new habit');
reset role;

-- A start long ago must not fill the database.
select pg_temp.assert(pg_temp.fails(format('select public.set_active_habit_start_date_from_app(%L, %L)', :'habit2', wrong.day), wrong.answer), 'started on ' || wrong.day)
from (values
  ('4000-01-01 BC', '%at most 10 years ago.'), ('-infinity', '%at most 10 years ago.'), ('infinity', '%only move earlier.'),
  ((pg_temp.today(:'habit2') - 3660)::text, '%at most 10 years ago.')
) as wrong(day, answer);
select public.set_active_habit_start_date_from_app(:'habit2', (pg_temp.today(:'habit2') - interval '10 years')::date);
select pg_temp.assert((select count(*) between 520 and 524 from public.device_day_states
  where device_id = :'habit2' and history_era = public.device_active_history_era(:'habit2')), 'ten years are not one row a week');
select pg_temp.assert(pg_temp.press(:'habit2', pg_temp.today(:'habit2')) = 'applied', 'a habit from ten years ago can''t be pressed');
-- A board's start has no such limit, and its habits come along when they are kept in the app.
savepoint many_habits;
insert into public.board_habit_eras (board_id, history_era, habit_name, weekly_target, started_at, habit_started_on_local, ended_at)
select :'board', 100 + number, 'Old', 3, now(), case when number % 2 = 0 then '-infinity' else '4000-01-01 BC' end::date, now()
from generate_series(1, 40) as number;
select public.save_app_habit(:'habit2', false);
select public.save_app_habit(:'habit2', false);
select pg_temp.assert((select count(*) between 4000 and 5000 from public.device_day_states where device_id = :'habit2'), 'many habits fill the database');
select pg_temp.assert(pg_temp.press(:'habit2', pg_temp.today(:'habit2') - 1) = 'applied', 'many habits stop the presses');
rollback to savepoint many_habits;

-- ---------------------------------------------------------------------------
-- Deleting
-- ---------------------------------------------------------------------------

select public.remove_device_from_account_from_app(:'habit2');
set constraints all immediate;
set constraints all deferred;
select pg_temp.assert(not exists (select 1 from public.devices where id = :'habit2'), 'a deleted habit is still there');
select pg_temp.assert(not exists (select 1 from public.boards where id = :'board'), 'a deleted habit left its history');
select pg_temp.assert(not exists (select 1 from public.device_day_states where device_id = :'habit2'), 'a deleted habit left its days');
select pg_temp.assert(not exists (select 1 from public.board_follows where board_id = :'board'), 'a deleted habit is still followed');

-- Limits: a person, a day, all of them, the switch.
update public.app_habit_settings set max_starts_per_person_per_day = 4;
select pg_temp.assert(public.start_app_habit('Read', 'UTC+02:00', 3) ->> 'status' = 'ok', 'a habit can''t be started again');
select public.remove_device_from_account_from_app(id) from public.devices where in_app;
set constraints all immediate;
set constraints all deferred;
select pg_temp.assert(public.start_app_habit('Read', 'Europe/Kyiv') ->> 'status' = 'ok', 'a habit can''t be started a third time');
select id as habit3 from public.devices where in_app \gset
select pg_temp.assert((select recipe_id = 'simple' from public.devices where id = :'habit3'), 'no goal is not Simple');
select pg_temp.assert((select week_targets = (select jsonb_agg(0) from generate_series(1, 21)) from public.device_runtime_snapshots where device_id = :'habit3'
  and settings -> 'recipe' ->> 'id' = 'simple'), 'Simple starts with weekly goals');
select public.remove_device_from_account_from_app(:'habit3', gen_random_uuid(), false);
set constraints all immediate;
set constraints all deferred;
select pg_temp.assert(not exists (select 1 from public.devices where in_app), 'the other way to remove leaves the habit');
select pg_temp.assert(public.start_app_habit('Read', 'Europe/Kyiv') ->> 'status' = 'too_many', 'a script can start habits without end');

select pg_temp.sign_in(:'cleo');
update public.app_habit_settings set max_new_per_day = 0;
select pg_temp.assert(public.start_app_habit('Read', 'Europe/Kyiv') ->> 'status' = 'full', 'there is no limit for a day');
update public.app_habit_settings set max_new_per_day = 1;
select pg_temp.assert(not exists (select 1 from public.devices where in_app)
  and public.start_app_habit('Read', 'Europe/Kyiv') ->> 'status' = 'full', 'habits that were deleted again make room for more today');
update public.app_habit_settings set max_new_per_day = 50, max_habits = 0;
select pg_temp.assert(public.start_app_habit('Read', 'Europe/Kyiv') ->> 'status' = 'closed', 'there is no limit for all');
update public.app_habit_settings set max_habits = 5, enabled = false;
select pg_temp.assert(public.start_app_habit('Read', 'Europe/Kyiv') ->> 'status' = 'closed', 'the switch does nothing');
update public.app_habit_settings set enabled = true;
select public.start_app_habit('Read', 'Europe/Kyiv') ->> 'device_id' as cleos \gset

-- The switch stops new ones, not those that exist.
update public.app_habit_settings set enabled = false;
select pg_temp.assert(pg_temp.press(:'cleos', pg_temp.today(:'cleos')) = 'applied', 'the switch stops a habit that exists');

-- The numbers of the status mail are about boards.
select pg_temp.sign_in(null);
select pg_temp.assert((select (figures ->> 'app_habits')::integer = 1 and (figures ->> 'app_habits_used_7d')::integer = 1 and (figures ->> 'app_habits_room')::integer = 4
  from (select public.ops_status(now() - interval '1 day') as figures) status), 'habits in the app are not counted');

-- ---------------------------------------------------------------------------
-- Who sees it
-- ---------------------------------------------------------------------------

-- Dora shows every board, and Ben follows her. A habit in the app is none.
\set dora '10100000-0000-4000-8000-000000000004'
\set eli '10100000-0000-4000-8000-000000000005'
\set fay '10100000-0000-4000-8000-000000000006'
\set gus '10100000-0000-4000-8000-000000000007'
insert into auth.users (id, email) values
  (:'dora', 'test-app-habit-dora@example.invalid'),
  (:'eli', 'test-app-habit-eli@example.invalid'),
  (:'fay', 'test-app-habit-fay@example.invalid'),
  (:'gus', 'test-app-habit-gus@example.invalid');
update public.app_habit_settings set enabled = true, max_new_per_day = 50, max_habits = 50;
select public.register_factory_device('AO_TESTDORA', 'test-app-habit-dora');
select public.claim_device_for_user(:'dora', 'AO_TESTDORA');
select id as doras, board_id as doras_board from public.devices where hardware_uid = 'AO_TESTDORA' \gset
select pg_temp.sign_in(:'dora');
select pg_temp.assert(public.set_my_boards_shown(true, 'Dora Test') ->> 'status' = 'ok', 'Dora can''t show her boards');
select pg_temp.sign_in(:'ben');
select public.follow_person(:'dora');
select pg_temp.assert(exists (select 1 from public.board_follows where board_id = :'doras_board' and follower_user_id = :'ben'), 'Ben doesn''t follow Dora');
select pg_temp.sign_in(:'dora');
-- Her board goes away; what she once answered stays.
select pg_temp.sign_in(null);
update public.device_memberships set status = 'revoked' where device_id = :'doras';
update public.devices set board_id = null where id = :'doras';
select pg_temp.sign_in(:'dora');
select public.start_app_habit('Write', 'Europe/Kyiv') as started \gset
select :'started'::jsonb ->> 'device_id' as doras_habit, :'started'::jsonb ->> 'board_id' as doras_days \gset
select pg_temp.assert(:'started'::jsonb ->> 'status' = 'ok', 'Dora can''t start a habit');
select pg_temp.assert((select visibility = 'private' from public.boards where id = :'doras_days'), 'an earlier "show my boards" shows a new habit');
select pg_temp.assert(not exists (select 1 from public.board_follows where board_id = :'doras_days')
  and not exists (select 1 from public.device_memberships where device_id = :'doras_habit' and user_id = :'ben'), 'followers see a private habit');

-- "Show my boards" says nothing about it, "keep hidden" hides it as well.
select public.set_my_boards_shown(true);
select pg_temp.assert((select visibility = 'private' from public.boards where id = :'doras_days'), '"show my boards" shows the habit in the app');
select pg_temp.assert(public.show_app_habit(:'doras_habit') ->> 'status' = 'ok', 'showing the habit fails');
select pg_temp.assert((select visibility = 'public' from public.boards where id = :'doras_days'), 'the habit can''t be shown');
select pg_temp.assert(pg_temp.fails(format('select public.show_app_habit(%L)', :'cleos'), 'Only the owner%'), 'somebody else''s habit can be shown');
select public.set_my_boards_shown(false);
select pg_temp.assert((select visibility = 'private' from public.boards where id = :'doras_days'), '"keep hidden" leaves the habit shown');

-- With a "show" for boards on record, a habit that is shown stays shown on its board.
select public.set_my_boards_shown(true);
select public.show_app_habit(:'doras_habit');
select pg_temp.sign_in(null);
select public.register_factory_device('AO_TESTDORA2', 'test-app-habit-dora2');
select public.claim_device_for_user(:'dora', 'AO_TESTDORA2');
select id as doras_new from public.devices where hardware_uid = 'AO_TESTDORA2' \gset
select pg_temp.sign_in(:'dora');
select public.move_app_habit_to_board(:'doras_new', :'doras_days', true);
set constraints all immediate;
set constraints all deferred;
select pg_temp.assert((select visibility = 'public' from public.boards where id = :'doras_days'), 'the board is hidden although its owner shows boards');

-- Eli never joined: showing the habit makes his page, and leaves the question about boards open.
select pg_temp.sign_in(:'eli');
select public.start_app_habit('Draw', 'Europe/Kyiv') ->> 'device_id' as elis_habit \gset
select board_id as elis_days from public.devices where id = :'elis_habit' \gset
select pg_temp.assert(public.show_app_habit(:'elis_habit', 'Eli Test') ->> 'status' = 'ok', 'the first "show" fails');
select pg_temp.assert((select visibility = 'public' from public.boards where id = :'elis_days'), 'the first "show" fails');
select pg_temp.assert(not (public.get_my_board_choice() ->> 'answered')::boolean, 'showing the habit answered for boards');

-- ---------------------------------------------------------------------------
-- Far away from the factory's time zone
-- ---------------------------------------------------------------------------

create function pg_temp.report(p_uid text, p_token text, p_revision bigint, p_zone text, p_restore uuid)
returns void language sql as $$
  select public.upload_device_runtime_snapshot(p_uid, p_token, p_revision,
    coalesce((payload ->> 'current_week_start')::date, public.history_week_start((now() at time zone p_zone)::date, 'monday')),
    coalesce((payload ->> 'today_row')::integer, (now() at time zone p_zone)::date - public.history_week_start((now() at time zone p_zone)::date, 'monday')),
    coalesce(payload -> 'board_days', (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21))),
    jsonb_strip_nulls(jsonb_build_object('timezone', p_zone, 'recipe', payload -> 'recipe', 'recipe_caps', 1)),
    payload -> 'week_targets', null, now(), payload -> 'day_log')
  from (select (select commands.payload from public.device_commands commands where commands.id = p_restore) as payload) command;
$$;

create function pg_temp.move_from_zone(p_user uuid, p_zone text, p_uid text)
returns void language plpgsql as $$
declare
  habit uuid;
  days_board uuid;
  board uuid;
  before date[];
  today date;
  restore public.device_commands;
  again uuid;
begin
  perform pg_temp.sign_in(p_user);
  habit := (public.start_app_habit('Read', p_zone, 3) ->> 'device_id')::uuid;
  select devices.board_id into days_board from public.devices devices where devices.id = habit;
  today := (now() at time zone p_zone)::date;
  perform pg_temp.assert(pg_temp.press(habit, today) = 'applied' and pg_temp.press(habit, today - 1) = 'applied' and pg_temp.press(habit, today - 8) = 'applied',
    p_zone || ': a day can''t be pressed');
  before := pg_temp.done_days(habit);

  -- A new board starts in the factory's zone, and says so.
  perform pg_temp.sign_in(null);
  perform public.register_factory_device(p_uid, p_uid || '-test-token');
  perform public.claim_device_for_user(p_user, p_uid);
  select devices.id into board from public.devices devices where devices.hardware_uid = p_uid;
  perform pg_temp.report(p_uid, p_uid || '-test-token', 1, 'America/Los_Angeles', null);

  perform pg_temp.sign_in(p_user);
  restore.id := (public.move_app_habit_to_board(board, days_board) ->> 'command_id')::uuid;
  select * into restore from public.device_commands commands where commands.id = restore.id;
  perform pg_temp.assert(restore.payload -> 'settings' ->> 'timezone' = p_zone, p_zone || ': the board isn''t sent the time zone');
  perform pg_temp.assert((restore.payload ->> 'current_week_start')::date + (restore.payload ->> 'today_row')::integer = today
    and (restore.payload -> 'day_log' ->> 'end')::date = today, p_zone || ': the board is sent another today');
  perform pg_temp.assert(public.day_log_says_done(restore.payload -> 'day_log', today) and public.day_log_says_done(restore.payload -> 'day_log', today - 1),
    p_zone || ': today or yesterday is missing on the board');

  -- One more report from before it took the days, then the one from after.
  perform pg_temp.sign_in(null);
  perform pg_temp.report(p_uid, p_uid || '-test-token', 2, 'America/Los_Angeles', null);
  perform pg_temp.assert((select devices.timezone = p_zone from public.devices devices where devices.id = board), p_zone || ': a report from before changed the zone back');

  -- The board refuses the days. "Try again" sends them anew, and for the same today.
  perform public.ack_device_command(p_uid, p_uid || '-test-token', restore.id, 'failed', 'test');
  -- One transaction has one time, and the newest command counts.
  update public.device_commands commands set requested_at = commands.requested_at - interval '1 minute' where commands.id = restore.id;
  perform pg_temp.report(p_uid, p_uid || '-test-token', 3, 'America/Los_Angeles', null);
  perform pg_temp.sign_in(p_user);
  again := (public.move_app_habit_to_board(board, days_board) ->> 'command_id')::uuid;
  perform pg_temp.assert(again <> restore.id and (select commands.status = 'queued' from public.device_commands commands where commands.id = again), p_zone || ': a failed move isn''t sent again');
  select * into restore from public.device_commands commands where commands.id = again;
  perform pg_temp.assert((public.move_app_habit_to_board(board, days_board) ->> 'command_id')::uuid = again, p_zone || ': days on their way are sent twice');
  perform pg_temp.assert(restore.payload -> 'settings' ->> 'timezone' = p_zone and (restore.payload -> 'day_log' ->> 'end')::date = today
    and public.day_log_says_done(restore.payload -> 'day_log', today), p_zone || ': the second try is sent another today');
  perform pg_temp.sign_in(null);
  perform public.ack_device_command(p_uid, p_uid || '-test-token', restore.id, 'applied');
  update public.devices devices set recovery_state = 'ready' where devices.id = board;
  perform pg_temp.report(p_uid, p_uid || '-test-token', (restore.payload ->> 'source_snapshot_revision')::bigint + 10, p_zone, restore.id);
  perform pg_temp.assert(pg_temp.done_days(board) = before, p_zone || ': a day got lost');
  perform pg_temp.assert(pg_temp.lit_days(board) = before, p_zone || ': the board shows other days');
  perform pg_temp.assert((select devices.timezone = p_zone from public.devices devices where devices.id = board) and pg_temp.today(board) = today,
    p_zone || ': the board has another today');
end;
$$;

update public.app_habit_settings set max_starts_per_person_per_day = 5;
select pg_temp.move_from_zone(:'fay', 'Pacific/Kiritimati', 'AO_TESTFAY1');
set constraints all immediate;
set constraints all deferred;
select pg_temp.move_from_zone(:'gus', 'Pacific/Honolulu', 'AO_TESTGUS');
set constraints all immediate;
set constraints all deferred;

-- A board pressed after it said it was empty: nobody was asked, so it keeps its days.
select pg_temp.sign_in(:'eli');
select pg_temp.press(:'elis_habit', pg_temp.today(:'elis_habit'));
select pg_temp.sign_in(null);
select public.register_factory_device('AO_TESTELI', 'test-app-habit-eli');
select public.claim_device_for_user(:'eli', 'AO_TESTELI');
select id as elis_board from public.devices where hardware_uid = 'AO_TESTELI' \gset
select pg_temp.report('AO_TESTELI', 'test-app-habit-eli', 1, 'America/Los_Angeles', null);
update public.device_day_states set is_done = true where device_id = :'elis_board' and local_date = pg_temp.today(:'elis_board');
select pg_temp.sign_in(:'eli');
select pg_temp.assert(pg_temp.fails(format('select public.move_app_habit_to_board(%L, %L)', :'elis_board', :'elis_days'), '%days of its own.'), 'a move nobody was asked about replaced days');
select pg_temp.assert(exists (select 1 from public.devices where id = :'elis_habit'), 'a refused move took the habit away');
select public.move_app_habit_to_board(:'elis_board', :'elis_days', true);
set constraints all immediate;
set constraints all deferred;
select pg_temp.assert((select board_id = :'elis_days' from public.devices where id = :'elis_board')
  and (select visibility = 'private' from public.boards where id = :'elis_days'), 'the move is not possible after the question, or shows the habit to everyone');

-- Deleting the account takes the habit with it.
select pg_temp.sign_in(null);
select public.hold_devices_for_account_deletion(:'cleo');
select pg_temp.assert((select account_removal_state = 'pending_device_reset' from public.devices where id = :'cleos'), 'the habit is gone before the 7 days are over');
select public.finalize_devices_for_account_deletion(:'cleo');
set constraints all immediate;
select pg_temp.assert(not exists (select 1 from public.devices where id = :'cleos'), 'the habit outlives the account');

rollback;
