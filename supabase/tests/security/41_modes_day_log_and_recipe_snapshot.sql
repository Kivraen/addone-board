-- Board modes. A snapshot from firmware with the recipe engine: day_log,
-- settings.recipe / recipe_caps / anchor_date, and 0 in week_targets.
--
-- Fails if: the day log is not stored on the snapshot and the backup, the
-- day states of its 168-day window are not exactly its bits (bit i = day
-- end - i, byte i div 8, mask 1 << (i mod 8)), days after today survive,
-- board_days is used instead of the day log, a 0 week target is not stored as
-- "no goal", the confirmed recipe and engine are not mirrored to the board
-- row, the reconciliation does not queue exactly one apply_board_recipe with
-- the contract payload, or queues it again for the same choice and the same
-- start on the board.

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

insert into auth.users (id, email, aud, role) values
  ('41000000-0000-4000-8000-00000000000a', 't41-owner@example.test', 'authenticated', 'authenticated');

select id as device_id from public.register_factory_device('AO_T41_0001', 't41-token') \gset
select public.claim_device_for_user('41000000-0000-4000-8000-00000000000a', 'AO_T41_0001') is not null as claimed \gset
select board_id from public.devices where id = :'device_id' \gset

select date_trunc('week', current_date)::date as week_start \gset
select (current_date - date_trunc('week', current_date)::date) as today_row \gset
select current_date as today \gset

-- Day i is done when i % 3 = 0 or i = 100.
select string_agg(lpad(to_hex(byte_value), 2, '0'), '' order by byte_index) as bits
from (
  select byte_index, sum(case when (byte_index * 8 + bit) % 3 = 0 or byte_index * 8 + bit = 100 then 1 << bit else 0 end)::integer as byte_value
  from generate_series(0, 20) as byte_index, generate_series(0, 7) as bit
  group by byte_index
) bytes \gset

select jsonb_build_object('end', :'today', 'n', 168, 'bits', :'bits') as day_log \gset
-- board_days says something else: every day done. The day log must win.
select jsonb_agg('[true,true,true,true,true,true,true]'::jsonb) as board_days from generate_series(1, 21) \gset
-- This week and the next three have no goal; older weeks have 3.
select jsonb_agg(case when w < 4 then 0 else 3 end order by w) as week_targets from generate_series(0, 20) as w \gset
select jsonb_build_object(
  'name', 'Day one',
  'timezone', 'UTC',
  'weekly_target', 3,
  'recipe', public.board_recipe_for_id('simple'),
  'anchor_date', (:'today'::date - 30)::text,
  'recipe_caps', 1
) as settings \gset

-- The owner wants Weekly goal (the default for new boards today).
select pg_temp.assert(
  (select recipe ->> 'id' from public.board_habit_eras where board_id = :'board_id' and history_era = 1) = 'weekly_goal',
  'setup: a new board''s habit is not Weekly goal by default'
);

-- A stale future-day row that must be cleared (only when today is not the
-- last day of the week).
insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from)
select :'device_id', 1, (:'week_start')::date + 6, true, now(), 'device'
where (:'week_start')::date + 6 > :'today'::date;

select pg_temp.sign_in(null);
set local role anon;
select revision as stored_revision, day_log as stored_day_log
from public.upload_device_runtime_snapshot(
  p_hardware_uid => 'AO_T41_0001',
  p_device_auth_token => 't41-token',
  p_revision => 10,
  p_current_week_start => :'week_start',
  p_today_row => :today_row,
  p_board_days => :'board_days',
  p_settings => :'settings',
  p_week_targets => :'week_targets',
  p_generated_at => now(),
  p_day_log => :'day_log'
) \gset
reset role;

select pg_temp.assert(:stored_revision = 10 and (:'stored_day_log')::jsonb = (:'day_log')::jsonb, 'the day log was not stored on the snapshot');
select pg_temp.assert(
  (select day_log from public.board_backups where board_id = :'board_id' and history_era = 1) = (:'day_log')::jsonb,
  'the day log was not stored on the backup'
);

-- Exactly the 168 days of the log, with the log's values.
select pg_temp.assert(
  (select count(*) from public.device_day_states
   where device_id = :'device_id' and history_era = 1 and local_date between :'today'::date - 167 and :'today'::date) = 168,
  'the day log window does not hold 168 day states'
);
select coalesce(string_agg(local_date::text, ', '), '') as wrong_days
from public.device_day_states
where device_id = :'device_id' and history_era = 1
  and local_date between :'today'::date - 167 and :'today'::date
  and is_done is distinct from ((:'today'::date - local_date) % 3 = 0 or :'today'::date - local_date = 100) \gset
select pg_temp.assert(:'wrong_days' = '', 'day states differ from the day log on: ' || :'wrong_days');
select pg_temp.assert(
  not exists (select 1 from public.device_day_states where device_id = :'device_id' and history_era = 1 and local_date > :'today'::date),
  'a day after the board''s today kept a day state'
);
select pg_temp.assert(
  (select bool_and(updated_from = 'device') from public.device_day_states where device_id = :'device_id' and history_era = 1),
  'day log states are not marked as coming from the device'
);

-- No goal for the four newest weeks; 3 before.
select pg_temp.assert(
  public.resolve_board_goal_for_week(:'board_id', 1, :'week_start', 3) is null
  and public.resolve_board_goal_for_week(:'board_id', 1, (:'week_start')::date - 21, 3) is null
  and public.resolve_board_goal_for_week(:'board_id', 1, (:'week_start')::date - 28, 3) = 3
  and public.resolve_board_goal_for_week(:'board_id', 1, (:'week_start')::date - 140, 3) = 3,
  'a 0 week target was not stored as no goal'
);
select pg_temp.assert(
  exists (select 1 from public.board_weekly_target_changes
          where board_id = :'board_id' and history_era = 1 and effective_week_start = (:'week_start')::date - 21 and weekly_target is null),
  'the goal timeline has no null change where the goal stops'
);
-- The old resolver still answers 1..7 for its callers.
select pg_temp.assert(
  public.resolve_board_weekly_target_for_week(:'board_id', 1, :'week_start', 3) = 3,
  'resolve_board_weekly_target_for_week no longer answers 1..7'
);

-- Mirror of what the board confirms.
select pg_temp.assert(
  (select recipe_id = 'simple' and recipe_engine = 1 and weekly_target = 3 and name = 'Day one' from public.devices where id = :'device_id'),
  'the confirmed recipe, engine or remembered goal was not mirrored to the board row'
);

-- Reconciliation: the owner wants Weekly goal, the board is Simple.
select pg_temp.assert(
  (select count(*) from public.device_commands where device_id = :'device_id' and kind = 'apply_board_recipe') = 1,
  'the reconciliation did not queue exactly one apply_board_recipe'
);
select payload as recipe_payload, request_key as recipe_key, status as recipe_status
from public.device_commands where device_id = :'device_id' and kind = 'apply_board_recipe' \gset
select pg_temp.assert(
  (:'recipe_payload')::jsonb = jsonb_build_object(
    'recipe', public.board_recipe_for_id('weekly_goal'),
    'anchor_date', public.board_habit_era_anchor_date(:'board_id', 1, :'device_id'),
    'weekly_target', 3,
    'effective_week_start', :'week_start',
    'base_revision', 10
  ),
  'the apply_board_recipe payload is not the contract payload: ' || :'recipe_payload'
);
select pg_temp.assert(:'recipe_key' like 'apply_board_recipe:%' and :'recipe_status' = 'queued', 'the reconciliation command has no request key');

-- The next snapshots, before and after the board fails the command, do not
-- queue it again.
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot(
  p_hardware_uid => 'AO_T41_0001', p_device_auth_token => 't41-token', p_revision => 11,
  p_current_week_start => :'week_start', p_today_row => :today_row, p_board_days => :'board_days',
  p_settings => :'settings', p_week_targets => :'week_targets', p_day_log => :'day_log') \gset
reset role;
update public.device_commands set status = 'failed', last_error = 'recipe_unsupported', failed_at = now()
where device_id = :'device_id' and kind = 'apply_board_recipe';
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot(
  p_hardware_uid => 'AO_T41_0001', p_device_auth_token => 't41-token', p_revision => 12,
  p_current_week_start => :'week_start', p_today_row => :today_row, p_board_days => :'board_days',
  p_settings => :'settings', p_week_targets => :'week_targets', p_day_log => :'day_log') \gset
reset role;
select pg_temp.assert(
  (select count(*) from public.device_commands where device_id = :'device_id' and kind = 'apply_board_recipe') = 1,
  'the same recipe choice was queued more than once'
);

-- The board confirms Weekly goal, still on its own start (30 days back, not
-- the habit's): the habit's start is sent once (week judging review,
-- 20261216111000: the key names the board's start), and nothing more while
-- the board stays on that start.
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot(
  p_hardware_uid => 'AO_T41_0001', p_device_auth_token => 't41-token', p_revision => 13,
  p_current_week_start => :'week_start', p_today_row => :today_row, p_board_days => :'board_days',
  p_settings => (:'settings')::jsonb || jsonb_build_object('recipe', public.board_recipe_for_id('weekly_goal')),
  p_week_targets => (select jsonb_agg(3) from generate_series(1, 21)), p_day_log => :'day_log') \gset
select revision from public.upload_device_runtime_snapshot(
  p_hardware_uid => 'AO_T41_0001', p_device_auth_token => 't41-token', p_revision => 13,
  p_current_week_start => :'week_start', p_today_row => :today_row, p_board_days => :'board_days',
  p_settings => (:'settings')::jsonb || jsonb_build_object('recipe', public.board_recipe_for_id('weekly_goal')),
  p_week_targets => (select jsonb_agg(3) from generate_series(1, 21)), p_day_log => :'day_log') \gset
reset role;
select pg_temp.assert(
  (select recipe_id from public.devices where id = :'device_id') = 'weekly_goal'
  and (select count(*) from public.device_commands where device_id = :'device_id' and kind = 'apply_board_recipe') = 2
  and (select payload ->> 'anchor_date' from public.device_commands
       where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued')
      = public.board_habit_era_anchor_date(:'board_id', 1, :'device_id')::text,
  'a board that confirms the wanted recipe on another start was not sent the habit''s start exactly once'
);
-- The board takes it: nothing more.
update public.device_commands set status = 'applied', applied_at = now()
where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued';
select public.board_habit_era_anchor_date(:'board_id', 1, :'device_id')::text as habit_anchor \gset
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot(
  p_hardware_uid => 'AO_T41_0001', p_device_auth_token => 't41-token', p_revision => 13,
  p_current_week_start => :'week_start', p_today_row => :today_row, p_board_days => :'board_days',
  p_settings => (:'settings')::jsonb || jsonb_build_object('recipe', public.board_recipe_for_id('weekly_goal'),
    'anchor_date', :'habit_anchor'),
  p_week_targets => (select jsonb_agg(3) from generate_series(1, 21)), p_day_log => :'day_log') \gset
reset role;
select pg_temp.assert(
  (select count(*) from public.device_commands where device_id = :'device_id' and kind = 'apply_board_recipe') = 2,
  'a board that confirms the wanted recipe and start was sent another command'
);

-- A new owner choice is sent once more by the reconciliation.
update public.board_habit_eras
set recipe = public.board_recipe_for_id('simple'), recipe_requested_at = now() + interval '1 second'
where board_id = :'board_id' and history_era = 1;
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot(
  p_hardware_uid => 'AO_T41_0001', p_device_auth_token => 't41-token', p_revision => 14,
  p_current_week_start => :'week_start', p_today_row => :today_row, p_board_days => :'board_days',
  p_settings => (:'settings')::jsonb || jsonb_build_object('recipe', public.board_recipe_for_id('weekly_goal')),
  p_week_targets => (select jsonb_agg(3) from generate_series(1, 21)), p_day_log => :'day_log') \gset
reset role;
select pg_temp.assert(
  (select count(*) from public.device_commands where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued') = 1
  and (select payload -> 'recipe' ->> 'id' from public.device_commands
       where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued') = 'simple',
  'a new recipe choice was not queued by the reconciliation'
);

-- Simple, the board on the right recipe but another anchor (the owner moved
-- the habit's start date): one command with the habit's anchor.
update public.device_commands set status = 'applied', applied_at = now()
where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued';
update public.board_habit_eras set habit_started_on_local = :'today'::date - 5
where board_id = :'board_id' and history_era = 1;
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot(
  p_hardware_uid => 'AO_T41_0001', p_device_auth_token => 't41-token', p_revision => 15,
  p_current_week_start => :'week_start', p_today_row => :today_row, p_board_days => :'board_days',
  p_settings => :'settings', p_week_targets => :'week_targets', p_day_log => :'day_log') \gset
reset role;
select pg_temp.assert(
  (select count(*) from public.device_commands where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued') = 1
  and (select payload ->> 'anchor_date' from public.device_commands
       where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued') = (:'today'::date - 5)::text,
  'a Simple board on another anchor was not sent the habit''s anchor'
);

-- A board in recovery (start of a new habit not yet confirmed) gets nothing.
update public.device_commands set status = 'applied', applied_at = now()
where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued';
update public.board_habit_eras
set recipe = public.board_recipe_for_id('weekly_goal'), recipe_requested_at = now() + interval '2 seconds'
where board_id = :'board_id' and history_era = 1;
update public.devices set recovery_state = 'recovering' where id = :'device_id';
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot(
  p_hardware_uid => 'AO_T41_0001', p_device_auth_token => 't41-token', p_revision => 16,
  p_current_week_start => :'week_start', p_today_row => :today_row, p_board_days => :'board_days',
  p_settings => :'settings', p_week_targets => :'week_targets', p_day_log => :'day_log') \gset
reset role;
select pg_temp.assert(
  not exists (select 1 from public.device_commands where device_id = :'device_id' and kind = 'apply_board_recipe' and status = 'queued'),
  'a board in recovery was sent a recipe'
);

rollback;
