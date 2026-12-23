-- Week judging review (of 5762c89), migration 20261216111000.
--
-- (1) A board that already holds the habit's real start is not sent the
--     start clamped to its today while its clock is before that day.
-- (2) A board on the chosen recipe whose start went wrong after it applied
--     the choice (a guessed start after an upgrade, one clamped by
--     earlier firmware) is sent the real start again, once per wrong start.
-- (3) goal_weeks_total counts the habit's start week only when the week rule
--     judges it (the days from the start date to the end of that week, start
--     day included, reach the goal, or the goal is met).
--
-- (4) visible_week_targets (the goals the app judges each week with) equals
--     the week_targets of the board's latest snapshot after every snapshot,
--     across week changes (weeks after an old snapshot carry its current
--     goal); a week without a goal (0) reads as the board's live goal there,
--     and the app takes the snapshot's 0 for it.
--
-- Fails if: (1) a clamped start replaces a real one; (2) the real start is
-- never sent again because the choice's key was used, or is sent more than
-- once for the same wrong start; (3) a start week the rule leaves dark is
-- counted, or a judged one is not; (4) the cloud's goal timeline differs
-- from what the board reported.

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

-- A snapshot: the board's today p_today, drawing Weekly goal from p_anchor;
-- then every waiting command counts as applied.
create function pg_temp.upload(p_revision integer, p_today date, p_anchor date)
returns void language plpgsql as $$
declare week_start date := date_trunc('week', p_today)::date;
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.upload_device_runtime_snapshot('AO_T71_0001', 't71-token', p_revision, week_start, p_today - week_start,
    (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
    jsonb_build_object('recipe', public.board_recipe_for_id('weekly_goal'), 'recipe_caps', 1, 'anchor_date', p_anchor::text),
    null, null, now(),
    jsonb_build_object('end', p_today::text, 'n', 168, 'bits', repeat('00', 21)));
  reset role;
  update public.device_commands set status = 'applied', applied_at = now()
  where kind = 'apply_board_recipe' and status in ('queued', 'delivered');
end;
$$;

create function pg_temp.sent_anchors()
returns text language sql as $$
  select coalesce(string_agg(payload ->> 'anchor_date', ',' order by commands.requested_at, commands.id), '')
  from public.device_commands commands
  join public.devices devices on devices.id = commands.device_id
  where devices.hardware_uid = 'AO_T71_0001' and commands.kind = 'apply_board_recipe';
$$;

insert into auth.users (id, email, aud, role) values
  ('71000000-0000-4000-8000-00000000000a', 't71-owner@example.test', 'authenticated', 'authenticated'),
  ('71000000-0000-4000-8000-00000000000b', 't71-metrics@example.test', 'authenticated', 'authenticated');
select id as device_id from public.register_factory_device('AO_T71_0001', 't71-token') \gset
select public.claim_device_for_user('71000000-0000-4000-8000-00000000000a', 'AO_T71_0001') is not null as claimed \gset
select board_id from public.devices where id = :'device_id' \gset
update public.board_habit_eras
set habit_started_on_local = current_date, recipe = public.board_recipe_for_id('weekly_goal')
where board_id = :'board_id' and history_era = 1;

select pg_temp.upload(1, current_date, current_date);
delete from public.device_commands where device_id = :'device_id';

-- (1) The clock goes back five days; the board kept the real start.
select pg_temp.upload(2, current_date - 5, current_date);
select pg_temp.upload(3, current_date - 4, current_date);
select pg_temp.assert(pg_temp.sent_anchors() = '',
  '(1) a board holding the real start was sent a clamped one: ' || pg_temp.sent_anchors());
-- A board behind with another start still gets the clamped one (unchanged).
select pg_temp.upload(4, current_date - 4, current_date - 9);
select pg_temp.assert(pg_temp.sent_anchors() = (current_date - 4)::text,
  '(1) a board behind with another start did not get the clamped start: ' || pg_temp.sent_anchors());
delete from public.device_commands where device_id = :'device_id';

-- (2) The owner's choice was sent with the real start and applied (its key
-- is used); the board then holds a wrong start.
select coalesce(recipe_requested_at::text, '') as requested_at from public.board_habit_eras
where board_id = :'board_id' and history_era = 1 \gset
insert into public.device_commands (device_id, kind, payload, status, applied_at, request_key)
values (:'device_id', 'apply_board_recipe',
  jsonb_build_object('recipe', public.board_recipe_for_id('weekly_goal'), 'anchor_date', current_date,
    'weekly_target', 3, 'effective_week_start', date_trunc('week', current_date)::date, 'base_revision', 1),
  'applied', now(),
  public.board_recipe_request_key(:'device_id', 1, 'weekly_goal', current_date,
    nullif(:'requested_at', '')::timestamptz, false));

select pg_temp.upload(5, current_date, current_date - 3);
select pg_temp.assert(pg_temp.sent_anchors() = current_date::text || ',' || current_date::text,
  '(2) the real start was not sent again to a board holding a wrong one: ' || pg_temp.sent_anchors());
-- Still the same wrong start (the board refused): not sent again.
select pg_temp.upload(6, current_date, current_date - 3);
select pg_temp.upload(7, current_date, current_date - 3);
select pg_temp.assert(pg_temp.sent_anchors() = current_date::text || ',' || current_date::text,
  '(2) one wrong start produced more than one command: ' || pg_temp.sent_anchors());
-- Another wrong start: sent once more. The real start: nothing.
select pg_temp.upload(8, current_date, current_date - 4);
select pg_temp.upload(9, current_date, current_date);
select pg_temp.upload(10, current_date, current_date);
select pg_temp.assert(pg_temp.sent_anchors() = current_date::text || ',' || current_date::text || ',' || current_date::text,
  '(2) a second wrong start was not sent exactly once: ' || pg_temp.sent_anchors());

-- (3) goal_weeks_total and the start week. The habit started on the
-- Wednesday four weeks back (5 days to the end of that week); a day is
-- recorded (not done) in the start week and one done in the next week.
select id as metrics_device from public.register_factory_device('AO_T71_0002', 't71-metrics-token') \gset
select public.claim_device_for_user('71000000-0000-4000-8000-00000000000b', 'AO_T71_0002') is not null as claimed \gset
select board_id as metrics_board, week_start as device_week_start from public.devices where id = :'metrics_device' \gset
select public.history_week_start(current_date - 28, :'device_week_start') + 2 as start_date \gset
update public.board_habit_eras
set habit_started_on_local = :'start_date', weekly_target = 6, recipe = public.board_recipe_for_id('weekly_goal')
where board_id = :'metrics_board' and history_era = 1;
insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from) values
  (:'metrics_device', 1, :'start_date', false, now(), 'device'),
  (:'metrics_device', 1, (:'start_date')::date + 7, true, now(), 'device');

select pg_temp.sign_in('71000000-0000-4000-8000-00000000000b');
set local role authenticated;
select goal_weeks_total as goal6 from public.list_device_history_metrics_for_user() where device_id = :'metrics_device' \gset
reset role;
select pg_temp.assert(:goal6 = 1, format('(3) goal 6 from a Wednesday: the start week (5 days) was counted: %s goal weeks', :goal6));

update public.board_habit_eras set weekly_target = 5 where board_id = :'metrics_board' and history_era = 1;
select pg_temp.sign_in('71000000-0000-4000-8000-00000000000b');
set local role authenticated;
select goal_weeks_total as goal5 from public.list_device_history_metrics_for_user() where device_id = :'metrics_device' \gset
reset role;
select pg_temp.assert(:goal5 = 2, format('(3) goal 5 from a Wednesday: the start week (5 days) was not counted: %s goal weeks', :goal5));

-- (4) The cloud's goal timeline follows the board's snapshots. Each
-- snapshot reports 21 goals (0 = no goal); the week moves on between some.
create function pg_temp.upload_goals(p_revision integer, p_today date, p_targets jsonb)
returns void language plpgsql as $$
declare week_start date := date_trunc('week', p_today)::date;
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.upload_device_runtime_snapshot('AO_T71_0001', 't71-token', p_revision, week_start, p_today - week_start,
    (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
    jsonb_build_object('recipe', public.board_recipe_for_id('weekly_goal'), 'recipe_caps', 1, 'anchor_date', current_date::text),
    p_targets, null, now(),
    jsonb_build_object('end', p_today::text, 'n', 168, 'bits', repeat('00', 21)));
  reset role;
  update public.device_commands set status = 'applied', applied_at = now()
  where kind = 'apply_board_recipe' and status in ('queued', 'delivered');
end;
$$;

-- visible_week_targets runs from the cloud's current week; the board's 21
-- goals from its snapshot's week. Weeks after the snapshot carry its
-- current goal; weeks older than its 21 are not compared.
create function pg_temp.check_goals(p_step integer, p_today date, p_targets jsonb)
returns void language plpgsql as $$
declare
  visible jsonb;
  live integer;
  cloud_week date;
  shift integer;
  board_index integer;
  board_goal integer;
  j integer;
begin
  select greatest(1, least(coalesce(devices.weekly_target, 1), 7)),
    public.history_week_start(public.logical_local_date_for_timestamp(now(), devices.timezone, devices.day_reset_time),
      devices.week_start)
  into live, cloud_week
  from public.devices devices where devices.hardware_uid = 'AO_T71_0001';
  shift := (cloud_week - date_trunc('week', p_today)::date) / 7;
  perform pg_temp.sign_in('71000000-0000-4000-8000-00000000000a');
  set local role authenticated;
  select metrics.visible_week_targets into visible
  from public.list_device_history_metrics_for_user() metrics
  join public.devices devices on devices.id = metrics.device_id
  where devices.hardware_uid = 'AO_T71_0001';
  reset role;
  perform pg_temp.assert(shift between 0 and 6, format('(4) step %s: snapshot %s weeks back', p_step, shift));
  for j in 0..20 loop
    board_index := greatest(j - shift, 0);
    continue when board_index > 20;
    board_goal := (p_targets ->> board_index)::integer;
    if board_goal = 0 then board_goal := live; end if;
    perform pg_temp.assert((visible ->> j)::integer = board_goal,
      format('(4) step %s week %s: visible_week_targets %s, the board reported %s from %s weeks back',
        p_step, j, visible, p_targets, shift));
  end loop;
end;
$$;

do $$
declare
  step integer;
  day_offset integer;
  targets jsonb;
begin
  for step in 1..12 loop
    -- From five weeks back to today, a few days per step: the week changes.
    day_offset := 36 - step * 3;
    if step = 12 then day_offset := 0; end if;
    select jsonb_agg(
      case when (i * 7 + step * 3) % 11 = 0 then 0 else 1 + ((i * 5 + step * 3) % 7) end order by i)
    into targets from generate_series(0, 20) as i;
    perform pg_temp.upload_goals(100 + step * 2, current_date - day_offset, targets);
    perform pg_temp.check_goals(step, current_date - day_offset, targets);
    -- The same snapshot again changes nothing.
    perform pg_temp.upload_goals(101 + step * 2, current_date - day_offset, targets);
    perform pg_temp.check_goals(step, current_date - day_offset, targets);
  end loop;
end;
$$;

rollback;
