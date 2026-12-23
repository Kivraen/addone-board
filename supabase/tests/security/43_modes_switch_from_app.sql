-- Board modes. Switching between Simple and Weekly goal from the app
-- (update_active_habit_metadata_from_app), starting a new habit in a mode
-- (reset_device_history_from_app), and the metrics per mode.
--
-- Fails if: a switch loses or changes a recorded day, does not update the
-- habit's recipe and the goal timeline from this week, does not queue
-- apply_board_recipe with the contract payload (or sends the goal through
-- apply_device_settings instead); if an old app that sends 1..7 for a Simple
-- board turns it back into Weekly goal; if Simple is allowed on a board
-- without a recipe engine; if a week without a goal counts as a success or a
-- failure; or if a metrics column changes for an old caller.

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

create function pg_temp.day_states(p_device_id uuid)
returns jsonb language sql as $$
  select coalesce(jsonb_agg(jsonb_build_array(history_era, local_date, is_done) order by history_era, local_date), '[]'::jsonb)
  from public.device_day_states where device_id = p_device_id;
$$;

insert into auth.users (id, email, aud, role) values
  ('43000000-0000-4000-8000-00000000000a', 't43-owner@example.test', 'authenticated', 'authenticated'),
  ('43000000-0000-4000-8000-00000000000b', 't43-old-board-owner@example.test', 'authenticated', 'authenticated');

select id as device_id from public.register_factory_device('AO_T43_0001', 't43-token') \gset
select public.claim_device_for_user('43000000-0000-4000-8000-00000000000a', 'AO_T43_0001') is not null as claimed \gset
select board_id from public.devices where id = :'device_id' \gset
select id as old_device from public.register_factory_device('AO_T43_0002', 't43-old-token') \gset
select public.claim_device_for_user('43000000-0000-4000-8000-00000000000b', 'AO_T43_0002') is not null as claimed \gset

-- The habit started 60 days ago.
update public.boards set history_era_started_at = now() - interval '60 days' where id = :'board_id';
update public.board_habit_eras
set started_at = now() - interval '60 days', habit_started_on_local = current_date - 60
where board_id = :'board_id' and history_era = 1;

select date_trunc('week', current_date)::date as week_start \gset
select (current_date - date_trunc('week', current_date)::date) as today_row \gset

-- 168 days: done on every day of the last 9 days (a streak of 9, or of 9
-- ending yesterday when today is counted) and on days 20..24 ago.
select string_agg(lpad(to_hex(byte_value), 2, '0'), '' order by byte_index) as bits
from (
  select byte_index, sum(case when (byte_index * 8 + bit) < 9 or (byte_index * 8 + bit) between 20 and 24 then 1 << bit else 0 end)::integer as byte_value
  from generate_series(0, 20) as byte_index, generate_series(0, 7) as bit
  group by byte_index
) bytes \gset
select jsonb_build_object('end', current_date::text, 'n', 168, 'bits', :'bits') as day_log \gset
select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) as board_days from generate_series(1, 21) \gset
select jsonb_build_object(
  'name', 'Day one', 'timezone', 'UTC', 'weekly_target', 3,
  'recipe', public.board_recipe_for_id('weekly_goal'), 'recipe_caps', 1, 'anchor_date', (current_date - 60)::text
) as settings_weekly \gset

select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot(
  p_hardware_uid => 'AO_T43_0001', p_device_auth_token => 't43-token', p_revision => 5,
  p_current_week_start => :'week_start', p_today_row => :today_row, p_board_days => :'board_days',
  p_settings => :'settings_weekly', p_week_targets => (select jsonb_agg(3) from generate_series(1, 21)),
  p_day_log => :'day_log') \gset
reset role;

select pg_temp.day_states(:'device_id') as days_before \gset
select pg_temp.assert(
  (select count(*) from public.device_day_states where device_id = :'device_id' and is_done) = 14,
  'setup: the day log did not record 14 done days'
);
select pg_temp.assert(
  not exists (select 1 from public.device_commands where device_id = :'device_id'),
  'setup: a board already in the wanted recipe got a command'
);

-- Metrics for Weekly goal, old columns and new.
select pg_temp.sign_in('43000000-0000-4000-8000-00000000000a');
set local role authenticated;
select recorded_days_total as m1_recorded, successful_weeks_total as m1_success, current_weekly_target as m1_target,
       current_recipe_id as m1_recipe, goal_weeks_total as m1_goal_weeks, current_streak_days as m1_streak,
       days_logged_total as m1_logged, jsonb_array_length(visible_week_targets) as m1_visible
from public.list_device_history_metrics_for_user() where device_id = :'device_id' \gset
reset role;
select pg_temp.assert(
  :m1_recorded = 14 and :m1_logged = 14 and :m1_target = 3 and :'m1_recipe' = 'weekly_goal' and :m1_visible = 21
  and :m1_streak = 9 and :m1_goal_weeks >= :m1_success and :m1_success >= 1,
  format('Weekly goal metrics are wrong: recorded %s logged %s target %s recipe %s streak %s goal weeks %s successes %s',
    :m1_recorded, :m1_logged, :m1_target, :'m1_recipe', :m1_streak, :m1_goal_weeks, :m1_success)
);

-- ---------------------------------------------------------------------------
-- Weekly goal -> Simple
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('43000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.update_active_habit_metadata_from_app(:'device_id', 'Day one', null, null, '{}'::jsonb) as to_simple \gset
reset role;

select pg_temp.assert(
  (:'to_simple')::jsonb ->> 'recipe_id' = 'simple'
  and ((:'to_simple')::jsonb ->> 'weekly_target')::integer = 3
  and (:'to_simple')::jsonb ? 'command_id' and (:'to_simple')::jsonb ? 'status'
  and (:'to_simple')::jsonb ? 'habit_started_on_local' and (:'to_simple')::jsonb ? 'history_era',
  'the answer to a switch to Simple is wrong: ' || :'to_simple'
);
select pg_temp.assert(pg_temp.day_states(:'device_id') = (:'days_before')::jsonb, 'switching to Simple changed recorded days');
select pg_temp.assert(
  (select recipe from public.board_habit_eras where board_id = :'board_id' and history_era = 1) = public.board_recipe_for_id('simple')
  and (select weekly_target from public.devices where id = :'device_id') = 3,
  'switching to Simple did not record the recipe, or lost the remembered goal'
);
select pg_temp.assert(
  public.resolve_board_goal_for_week(:'board_id', 1, :'week_start', 3) is null
  and public.resolve_board_goal_for_week(:'board_id', 1, (:'week_start')::date - 7, 3) = 3,
  'switching to Simple did not end the goal from this week only'
);
select payload as simple_payload from public.device_commands
where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued' \gset
select pg_temp.assert(
  (:'simple_payload')::jsonb = jsonb_build_object(
    'recipe', public.board_recipe_for_id('simple'),
    'anchor_date', (current_date - 60),
    'weekly_target', 3,
    'effective_week_start', :'week_start',
    'base_revision', 5
  ),
  'the apply_board_recipe payload for Simple is wrong: ' || :'simple_payload'
);
select pg_temp.assert(
  not exists (select 1 from public.device_commands where device_id = :'device_id' and kind = 'apply_device_settings' and payload ? 'weekly_target'),
  'switching to Simple sent a goal through apply_device_settings'
);

-- The board applies it.
update public.device_commands set status = 'applied', applied_at = now() where device_id = :'device_id' and kind = 'apply_board_recipe';
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot(
  p_hardware_uid => 'AO_T43_0001', p_device_auth_token => 't43-token', p_revision => 6,
  p_current_week_start => :'week_start', p_today_row => :today_row, p_board_days => :'board_days',
  p_settings => (:'settings_weekly')::jsonb || jsonb_build_object('recipe', public.board_recipe_for_id('simple')),
  p_week_targets => (select jsonb_agg(case when w = 0 then 0 else 3 end order by w) from generate_series(0, 20) as w),
  p_day_log => :'day_log') \gset
reset role;
select pg_temp.assert(
  (select recipe_id from public.devices where id = :'device_id') = 'simple'
  and (select count(*) from public.device_commands where device_id = :'device_id' and kind = 'apply_board_recipe') = 1
  and pg_temp.day_states(:'device_id') = (:'days_before')::jsonb,
  'the board''s Simple snapshot changed days or queued another recipe'
);

-- Metrics in Simple: this week has no goal and counts for neither.
select pg_temp.sign_in('43000000-0000-4000-8000-00000000000a');
set local role authenticated;
select successful_weeks_total as m2_success, goal_weeks_total as m2_goal_weeks, current_recipe_id as m2_recipe,
       current_weekly_target as m2_target, current_streak_days as m2_streak, days_logged_total as m2_logged,
       (select bool_and(value::integer between 1 and 7) from jsonb_array_elements_text(visible_week_targets)) as m2_visible_ok
from public.list_device_history_metrics_for_user() where device_id = :'device_id' \gset
reset role;
select (select count(*) from public.device_day_states
        where device_id = :'device_id' and history_era = 1 and local_date >= :'week_start' and is_done) >= 3 as week_met \gset
select pg_temp.assert(
  :'m2_recipe' = 'simple' and :m2_logged = 14 and :m2_streak = 9 and :m2_target = 3 and :'m2_visible_ok' = 't'
  and :m2_goal_weeks = :m1_goal_weeks - (case when :'week_met' then 1 else 0 end)
  and :m2_success = :m1_success - (case when :'week_met' then 1 else 0 end),
  format('Simple metrics are wrong: recipe %s logged %s streak %s target %s goal weeks %s (was %s) successes %s (was %s)',
    :'m2_recipe', :m2_logged, :m2_streak, :m2_target, :m2_goal_weeks, :m1_goal_weeks, :m2_success, :m1_success)
);

-- ---------------------------------------------------------------------------
-- An old app (always sends 1..7) on the Simple board
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('43000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.update_active_habit_metadata_from_app(:'device_id', 'Renamed', null, 3, '{}'::jsonb) as old_app_rename \gset
select public.update_active_habit_metadata_from_app(:'device_id', 'Renamed', null, 5, '{"brightness": 50}'::jsonb) as old_app_goal \gset
reset role;
select pg_temp.assert(
  (select recipe ->> 'id' from public.board_habit_eras where board_id = :'board_id' and history_era = 1) = 'simple'
  and (:'old_app_rename')::jsonb ->> 'recipe_id' = 'simple'
  and (:'old_app_goal')::jsonb ->> 'recipe_id' = 'simple'
  and public.resolve_board_goal_for_week(:'board_id', 1, :'week_start', 5) is null,
  'an old app sending 1..7 turned a Simple board back into Weekly goal'
);
select pg_temp.assert(
  (select weekly_target from public.devices where id = :'device_id') = 5
  and not exists (select 1 from public.device_commands where device_id = :'device_id' and kind = 'apply_device_settings' and payload ? 'weekly_target')
  and (select payload ->> 'weekly_target' from public.device_commands
       where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued') = '5'
  and (select payload -> 'recipe' ->> 'id' from public.device_commands
       where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued') = 'simple'
  and exists (select 1 from public.device_commands where device_id = :'device_id' and kind = 'apply_device_settings'
              and status = 'queued' and payload = '{"name": "Renamed", "brightness": 50}'::jsonb),
  'an old app''s goal change on a Simple board was not kept as the remembered goal (sent with apply_board_recipe)'
);
select pg_temp.assert(pg_temp.day_states(:'device_id') = (:'days_before')::jsonb, 'an old app''s edit changed recorded days');

-- ---------------------------------------------------------------------------
-- Simple -> Weekly goal (the new app says so)
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('43000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.update_active_habit_metadata_from_app(:'device_id', 'Renamed', null, 4, '{"recipe_id": "weekly_goal"}'::jsonb) as to_weekly \gset
reset role;
select pg_temp.assert(
  (:'to_weekly')::jsonb ->> 'recipe_id' = 'weekly_goal'
  and (select recipe from public.board_habit_eras where board_id = :'board_id' and history_era = 1) = public.board_recipe_for_id('weekly_goal')
  and public.resolve_board_goal_for_week(:'board_id', 1, :'week_start', 3) = 4
  and public.resolve_board_goal_for_week(:'board_id', 1, (:'week_start')::date - 7, 3) = 3
  and (select weekly_target from public.devices where id = :'device_id') = 4,
  'switching to Weekly goal did not record the recipe and the goal from this week'
);
select pg_temp.assert(
  (select count(*) from public.device_commands where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued') = 1
  and (select payload -> 'recipe' ->> 'id' from public.device_commands
       where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued') = 'weekly_goal'
  and (select payload ->> 'weekly_target' from public.device_commands
       where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued') = '4'
  and (select count(*) from public.device_commands where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'cancelled') = 1,
  'switching to Weekly goal did not queue one apply_board_recipe (replacing the waiting one)'
);
select pg_temp.assert(pg_temp.day_states(:'device_id') = (:'days_before')::jsonb, 'switching to Weekly goal changed recorded days');

-- A goal change inside Weekly goal keeps today's path.
update public.device_commands set status = 'applied', applied_at = now() where device_id = :'device_id' and status = 'queued';
select pg_temp.sign_in('43000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.update_active_habit_metadata_from_app(:'device_id', 'Renamed', null, 6, '{}'::jsonb) as weekly_goal_change \gset
reset role;
select pg_temp.assert(
  exists (select 1 from public.device_commands where device_id = :'device_id' and kind = 'apply_device_settings' and status = 'queued'
          and payload ->> 'weekly_target' = '6' and payload ->> 'weekly_target_effective_week_start' = :'week_start')
  and not exists (select 1 from public.device_commands where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued')
  and public.resolve_board_goal_for_week(:'board_id', 1, :'week_start', 3) = 6,
  'a goal change in Weekly goal did not take the apply_device_settings path'
);

-- Bad recipe_id, and weekly_goal with no number.
select set_config('t43.device', :'device_id', true) is not null as stored \gset
select pg_temp.sign_in('43000000-0000-4000-8000-00000000000a');
set local role authenticated;
do $$
begin
  perform public.update_active_habit_metadata_from_app(current_setting('t43.device')::uuid, 'x', null, 3, '{"recipe_id": "streak"}'::jsonb);
  perform set_config('t43.bad_recipe', 'stored', true);
exception when others then
  perform set_config('t43.bad_recipe', 'rejected', true);
end;
$$;
do $$
begin
  perform public.update_active_habit_metadata_from_app(current_setting('t43.device')::uuid, 'x', null, null, '{"recipe_id": "weekly_goal"}'::jsonb);
  perform set_config('t43.weekly_no_number', 'stored', true);
exception when others then
  perform set_config('t43.weekly_no_number', 'rejected', true);
end;
$$;
do $$
begin
  perform public.update_active_habit_metadata_from_app(current_setting('t43.device')::uuid, 'x', null, 8, '{}'::jsonb);
  perform set_config('t43.eight', 'stored', true);
exception when others then
  perform set_config('t43.eight', 'rejected', true);
end;
$$;
reset role;
select pg_temp.assert(
  current_setting('t43.bad_recipe') = 'rejected' and current_setting('t43.weekly_no_number') = 'rejected'
  and current_setting('t43.eight') = 'rejected',
  'an unknown recipe_id, Weekly goal without a number, or a goal of 8 was accepted'
);

-- ---------------------------------------------------------------------------
-- Simple needs a recipe engine
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('43000000-0000-4000-8000-00000000000b');
set local role authenticated;
do $$
begin
  perform public.update_active_habit_metadata_from_app(
    (select id from public.devices where hardware_uid = 'AO_T43_0002'), 'x', null, null, '{}'::jsonb);
  perform set_config('t43.old_simple', 'stored', true);
exception when others then
  perform set_config('t43.old_simple', sqlerrm, true);
end;
$$;
do $$
begin
  perform public.update_active_habit_metadata_from_app(
    (select id from public.devices where hardware_uid = 'AO_T43_0002'), 'x', null, 3, '{"recipe_id": "simple"}'::jsonb);
  perform set_config('t43.old_simple_key', 'stored', true);
exception when others then
  perform set_config('t43.old_simple_key', sqlerrm, true);
end;
$$;
do $$
begin
  perform public.reset_device_history_from_app(
    (select id from public.devices where hardware_uid = 'AO_T43_0002'), 'x', null, null);
  perform set_config('t43.old_simple_reset', 'stored', true);
exception when others then
  perform set_config('t43.old_simple_reset', sqlerrm, true);
end;
$$;
-- The old path still works on that board.
select public.update_active_habit_metadata_from_app(:'old_device', 'Old board', null, 4, '{}'::jsonb) ->> 'recipe_id' as old_board_recipe \gset
reset role;
select pg_temp.assert(
  current_setting('t43.old_simple') = 'This board needs a firmware update before it can use Simple.'
  and current_setting('t43.old_simple_key') = 'This board needs a firmware update before it can use Simple.'
  and current_setting('t43.old_simple_reset') = 'This board needs a firmware update before it can use Simple.',
  'Simple was allowed on a board without a recipe engine: ' || current_setting('t43.old_simple') || ' / '
    || current_setting('t43.old_simple_key') || ' / ' || current_setting('t43.old_simple_reset')
);
select pg_temp.assert(
  :'old_board_recipe' = 'weekly_goal'
  and exists (select 1 from public.device_commands where device_id = :'old_device' and kind = 'apply_device_settings'
              and payload ->> 'weekly_target' = '4')
  and not exists (select 1 from public.device_commands where device_id = :'old_device' and kind = 'apply_board_recipe'),
  'legitimate path broken: the old goal path on a board without a recipe engine'
);

-- ---------------------------------------------------------------------------
-- Start a new habit in Simple
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('43000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.reset_device_history_from_app(:'device_id', 'Second habit', null, null) as reset_simple \gset
reset role;
select pg_temp.assert(
  (:'reset_simple')::jsonb ->> 'recipe_id' = 'simple'
  and ((:'reset_simple')::jsonb ->> 'history_era')::integer = 2
  and (select recipe ->> 'id' from public.board_habit_eras where board_id = :'board_id' and history_era = 2) = 'simple'
  and (select weekly_target from public.board_habit_eras where board_id = :'board_id' and history_era = 2) = 6
  and (select payload ->> 'weekly_target' from public.device_commands
       where device_id = :'device_id' and kind = 'reset_history' and status = 'queued') = '6'
  and public.resolve_board_goal_for_week(:'board_id', 2, :'week_start', 6) is null,
  'starting a new habit in Simple did not record Simple with the remembered goal'
);
-- The old habit's days are untouched.
select pg_temp.assert(
  (select count(*) from public.device_day_states where device_id = :'device_id' and history_era = 1 and is_done) = 14,
  'starting a new habit changed the old habit''s days'
);

-- The board confirms the new habit; its first snapshot gets the recipe.
update public.device_commands set status = 'applied', applied_at = now() where device_id = :'device_id' and status = 'queued';
update public.devices set recovery_state = 'ready' where id = :'device_id';
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot(
  p_hardware_uid => 'AO_T43_0001', p_device_auth_token => 't43-token', p_revision => 9,
  p_current_week_start => :'week_start', p_today_row => :today_row, p_board_days => :'board_days',
  p_settings => (:'settings_weekly')::jsonb || jsonb_build_object('weekly_target', 6),
  p_week_targets => (select jsonb_agg(6) from generate_series(1, 21)),
  p_day_log => jsonb_build_object('end', current_date::text, 'n', 168, 'bits', repeat('0', 42))) \gset
reset role;
select pg_temp.assert(
  (select count(*) from public.device_commands where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued') = 1
  and (select payload -> 'recipe' ->> 'id' from public.device_commands
       where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued') = 'simple'
  and (select (payload ->> 'base_revision')::bigint from public.device_commands
       where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued') = 9,
  'the first snapshot of a new Simple habit did not get apply_board_recipe'
);

-- Start a new habit with a number: Weekly goal.
select pg_temp.sign_in('43000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.reset_device_history_from_app(:'device_id', 'Third habit', null, 2) ->> 'recipe_id' as reset_weekly \gset
reset role;
select pg_temp.assert(
  :'reset_weekly' = 'weekly_goal'
  and (select recipe ->> 'id' from public.board_habit_eras where board_id = :'board_id' and history_era = 3) = 'weekly_goal'
  and public.resolve_board_goal_for_week(:'board_id', 3, :'week_start', 2) = 2,
  'starting a new habit with a goal did not record Weekly goal'
);

rollback;
