-- What became of a nudge (20270109100000).
--
-- Fails if: a nudge is forgotten while the board is away; the picture of such a
-- board blinks; a press isn't told, or told to a friend who nudged after it;
-- the sender learns that they are turned off or reported; or anybody else reads it.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
  end if;
end;
$$;
create function pg_temp.u(p_number integer) returns uuid language sql immutable as $$ select ('12100000-0000-4000-8000-' || lpad(p_number::text, 12, '0'))::uuid; $$;
create function pg_temp.sign_in(p_user uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
    set_config('request.jwt.claim.role', case when p_user is null then 'service_role' else 'authenticated' end, true),
    set_config('request.jwt.claims', case when p_user is null then '{"role":"service_role"}'
      else jsonb_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
$$;
create function pg_temp.asks(p_user integer, p_function text) returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in(pg_temp.u(p_user));
  set local role authenticated;
  execute format('select public.%I()', p_function) into answer;
  reset role;
  perform pg_temp.sign_in(null);
  return answer;
end;
$$;

insert into auth.users (id, email) select pg_temp.u(number), 'test-status-' || number || '@example.invalid' from generate_series(1, 3) number;
update public.community_settings set community_enabled = true, flash_quiet_hours_enforced = false where id;
update public.notification_settings set enabled = true, cheers = true, nudges = true;
select (now() at time zone 'UTC')::date as today \gset
select public.register_factory_device('AO_T121_' || number, 'AO_T121_' || number || '-token') from generate_series(1, 3) number;
do $$ begin
  for number in 1..3 loop
    perform public.claim_device_for_user(pg_temp.u(number), 'AO_T121_' || number);
    perform pg_temp.sign_in(pg_temp.u(number));
    perform public.set_my_boards_shown(true);
    perform pg_temp.sign_in(null);
  end loop;
  for number in 2..3 loop
    perform pg_temp.sign_in(pg_temp.u(number));
    perform public.follow_person(pg_temp.u(1));
    perform pg_temp.sign_in(pg_temp.u(1));
    perform public.follow_person(pg_temp.u(number));
    perform pg_temp.sign_in(null);
  end loop;
end $$;
update public.devices set timezone = 'UTC', day_reset_time = '00:00', weekly_target = 7, recipe_id = 'weekly_goal', recipe_engine = 1, last_seen_at = now(), flash_for_following = true
where hardware_uid like 'AO_T121_%';
select id as device, board_id as board from public.devices where hardware_uid = 'AO_T121_1' \gset
insert into public.device_runtime_snapshots (device_id, revision, history_era, current_week_start, today_row, board_days, board_hash, week_targets, settings, day_log)
select :'device', 1, 1, date_trunc('week', :'today'::date)::date, extract(isodow from :'today'::date)::integer - 1,
  (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)), 'test',
  (select jsonb_agg(7) from generate_series(1, 21)),
  jsonb_build_object('art_caps', 2, 'anchor_date', (:'today'::date - 100)::text, 'recipe', jsonb_build_object('id', 'weekly_goal')),
  jsonb_build_object('end', :'today', 'n', 168, 'bits', repeat('0', 42));
insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from)
select :'device', public.device_active_history_era(:'device'), :'today'::date - 1, true, now(), 'device';
-- Only whoever did theirs can nudge.
insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from)
select id, public.device_active_history_era(id), :'today'::date, true, now(), 'device' from public.devices where hardware_uid like 'AO_T121_%' and id <> :'device';
update public.notification_settings set nudge_trial = array[pg_temp.u(1), pg_temp.u(2), pg_temp.u(3)];

create function pg_temp.nudge(p_from integer, p_board uuid) returns text language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.asks(1, 'get_nudges');
  perform pg_temp.sign_in(pg_temp.u(p_from));
  set local role authenticated;
  answer := public.send_nudge(p_board, 'You can do it', (now() at time zone 'UTC')::date);
  reset role;
  perform pg_temp.sign_in(null);
  return answer ->> 'status';
end;
$$;
create function pg_temp.sent(p_user integer) returns jsonb language sql as $$ select pg_temp.asks(p_user, 'get_nudges') -> 'sent' -> 0; $$;
create function pg_temp.blinks(p_user integer) returns integer language sql as $$ select jsonb_array_length(pg_temp.asks(p_user, 'get_nudges') -> 'blinks'); $$;
create function pg_temp.reports(p_device uuid, p_settings jsonb) returns void language sql as $$
  update public.device_runtime_snapshots set settings = settings - 'nudge' - 'nudge_id' - 'nudge_stopped' || p_settings where device_id = p_device;
$$;

select pg_temp.assert(pg_temp.sent(2) is null, 'something was sent before anything was');

-- Only whoever did theirs: today on one board, or its week is complete. A week that is only begun isn't enough.
create function pg_temp.board_of(p_user integer) returns uuid language sql as $$ select id from public.devices where hardware_uid = 'AO_T121_' || p_user; $$;
savepoint rules;
select pg_temp.assert((pg_temp.asks(2, 'get_nudges') ->> 'mine')::boolean, 'today is done, and it isn''t enough');
delete from public.device_day_states where device_id = pg_temp.board_of(2);
select pg_temp.assert(not (pg_temp.asks(2, 'get_nudges') ->> 'mine')::boolean and pg_temp.nudge(2, :'board') = 'first'
  and not exists (select 1 from public.nudges), 'somebody who hasn''t done theirs can nudge');
-- They still see whom they could nudge.
select pg_temp.assert(jsonb_array_length(pg_temp.asks(2, 'get_nudges') -> 'open') = 1, 'the button is gone before the own check-in');
insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from)
select pg_temp.board_of(2), public.device_active_history_era(pg_temp.board_of(2)), date_trunc('week', :'today'::date)::date + day, true, now(), 'device'
from generate_series(0, 6) day where date_trunc('week', :'today'::date)::date + day <> :'today'::date limit 3;
select pg_temp.assert(pg_temp.nudge(2, :'board') = 'first', 'a week that is only begun counts as done');
update public.devices set weekly_target = 3 where id = pg_temp.board_of(2);
select pg_temp.assert(pg_temp.nudge(2, :'board') = 'sent', 'a complete week doesn''t count as done');
rollback to rules;

-- Nobody whose week is complete, also when it gets complete after the nudge.
insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from)
select :'device', public.device_active_history_era(:'device'), date_trunc('week', :'today'::date)::date + day, true, now(), 'device'
from generate_series(0, 6) day where date_trunc('week', :'today'::date)::date + day <> :'today'::date on conflict do nothing;
select pg_temp.assert(pg_temp.nudge(2, :'board') = 'sent', 'six of seven can''t be nudged');
update public.devices set weekly_target = 6 where id = :'device';
select pg_temp.assert(pg_temp.asks(1, 'get_nudges') -> 'received' = '[]' and pg_temp.blinks(2) = 0, 'a nudge goes on after the week is complete');
delete from public.nudges;
select pg_temp.assert(pg_temp.nudge(2, :'board') = 'closed'
  and pg_temp.asks(2, 'get_nudges') -> 'open' = '[]', 'a complete week can be nudged');
-- It gets a cheer instead, as often as a check-in does, in the light of the day that reached the goal.
delete from public.device_day_states where device_id = :'device' and local_date = :'today'::date;
create function pg_temp.cheer(p_times integer, p_day date, p_board uuid) returns integer language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in(pg_temp.u(2));
  set local role authenticated;
  answer := public.cheer_people(array[pg_temp.u(1)], array[p_day], array[p_board], p_times);
  reset role;
  perform pg_temp.sign_in(null);
  return jsonb_array_length(answer -> 'cheered');
end;
$$;
select date_trunc('week', :'today'::date)::date as monday \gset
select max(local_date) as goal_day from public.device_day_states where device_id = :'device' and is_done and local_date >= :'monday' \gset
select pg_temp.assert(pg_temp.cheer(1, :'monday', :'board') = 1 and pg_temp.cheer(2, :'monday', :'board') = 1, 'a complete week can''t be cheered twice');
select pg_temp.assert((select count(*) = 1 and bool_and(times = 3 and week_start = :'monday' and for_day = :'goal_day' and for_day <> :'today'::date) from public.cheers), 'the cheer isn''t for the week: ' || (select jsonb_agg(cheers)::text from public.cheers));
select pg_temp.assert(pg_temp.cheer(1, :'today'::date - 40, :'board') = 0, 'another day than the one it is about was cheered');
-- The day after it is news again, for the board and the phone.
update public.cheers set created_at = now() - interval '30 hours', seen = true, told = true;
select pg_temp.assert(pg_temp.cheer(1, :'monday', :'board') = 1, 'not on another day');
select pg_temp.assert((select created_at = now() and not seen and not told and times = 4 from public.cheers), 'on another day nobody hears of it');
update public.cheers set told = true;
select pg_temp.assert(pg_temp.cheer(1, :'monday', :'board') = 1, 'not twice on that day');
select pg_temp.assert((select told from public.cheers), 'the phone tells twice');
-- Cheered for the day before the goal came down: from now on it is one for the week.
update public.cheers set week_start = null, full_at = now();
select pg_temp.assert(pg_temp.cheer(1, :'monday', :'board') = 1, 'cheered for the day, and not for the week');
select pg_temp.assert((select count(*) = 1 and bool_and(week_start = :'monday') from public.cheers), 'a cheer for the day keeps the week from one');
update public.notification_settings set cheers_a_day = 6;
select pg_temp.assert(pg_temp.cheer(1, :'monday', :'board') = 0, 'more than the limit');
update public.notification_settings set cheers_a_day = null;
-- That day is taken back, and the week stays complete: the next one lands in a day that is lit.
update public.device_day_states set is_done = false where device_id = :'device' and local_date = :'goal_day';
update public.devices set weekly_target = 5 where id = :'device';
select max(local_date) as new_day from public.device_day_states where device_id = :'device' and is_done and local_date >= :'monday' \gset
select pg_temp.assert(pg_temp.cheer(1, :'monday', :'board') = 1, 'a complete week whose day moved can''t be cheered');
select pg_temp.assert((select count(*) = 1 from public.cheers where for_day = :'new_day' and week_start = :'monday' and times = 1), 'the cheer went to a day that is dark');
-- Not complete any more, and an old one stays old.
update public.devices set weekly_target = 7 where id = :'device';
select pg_temp.assert(pg_temp.cheer(1, :'monday', :'board') = 0, 'a week that isn''t complete was cheered');
rollback to rules;

-- Away: it can be nudged, and the phone is told once the board is back.
update public.devices set last_seen_at = now() - interval '2 hours' where id = :'device';
select pg_temp.assert(pg_temp.nudge(2, :'board') = 'sent' and pg_temp.sent(2) ->> 'state' = 'waiting', 'a board that is away can''t be nudged');
select pg_temp.assert(cardinality(public.claim_nudges(pg_temp.u(1), '[]', true, false, :'today', now())) = 0, 'the phone is told while a press may be on its way');
update public.devices set last_seen_at = now() where id = :'device';
select pg_temp.assert(cardinality(public.claim_nudges(pg_temp.u(1), '[]', true, false, :'today', now())) = 1, 'the phone is never told');
rollback to rules;

select pg_temp.assert(pg_temp.nudge(2, :'board') = 'sent', 'the nudge didn''t go out');
select id as first from public.nudges where from_user_id = pg_temp.u(2) \gset
select pg_temp.assert(pg_temp.sent(2) ->> 'state' = 'sent'
  and (pg_temp.sent(2) ->> 'at')::timestamptz = now() and pg_temp.sent(2) ->> 'board_id' = :'board', 'on its way: ' || pg_temp.sent(2)::text);
-- Only for whoever sent it.
select pg_temp.assert(pg_temp.sent(3) is null and pg_temp.sent(1) is null, 'somebody else reads a nudge');

update public.device_commands set status = 'applied' where request_key like 'nudge:%';
select pg_temp.assert(pg_temp.sent(2) ->> 'state' = 'lit' and pg_temp.blinks(2) = 1, 'the board has it, and it isn''t lit');
savepoint lit;

-- Away: the nudge is remembered, the picture is dark, and no second one can go out.
update public.devices set last_seen_at = now() - interval '11 minutes' where id = :'device';
select pg_temp.assert(pg_temp.sent(2) ->> 'state' = 'waiting', 'a board that is away: ' || coalesce(pg_temp.sent(2)::text, 'forgotten'));
select pg_temp.assert(pg_temp.blinks(2) = 0 and pg_temp.blinks(3) = 0, 'the picture of a board that is away blinks');
select pg_temp.assert(jsonb_array_length(pg_temp.asks(2, 'get_nudges') -> 'open') = 0, 'nudged twice');
rollback to lit;

-- Pressed; also once the board is away, or another friend's newer light was stopped.
select pg_temp.reports(:'device', jsonb_build_object('nudge_stopped', true, 'nudge_id', :'first'));
select pg_temp.assert(pg_temp.sent(2) ->> 'state' = 'seen' and pg_temp.blinks(2) = 0, 'the press isn''t told');
update public.devices set last_seen_at = now() - interval '11 minutes' where id = :'device';
select pg_temp.assert(pg_temp.sent(2) ->> 'state' = 'seen', 'the press is forgotten once the board is away');
rollback to lit;
update public.nudges set created_at = created_at - interval '5 minutes';
update public.device_commands set requested_at = requested_at - interval '5 minutes' where request_key like 'nudge:%';
select pg_temp.assert(pg_temp.nudge(3, :'board') = 'sent', 'the second nudge didn''t go out');
savepoint two;
select pg_temp.reports(:'device', jsonb_build_object('nudge_stopped', true, 'nudge_id', (select id from public.nudges where from_user_id = pg_temp.u(3))));
select pg_temp.assert(pg_temp.sent(2) ->> 'state' = 'seen' and pg_temp.sent(3) ->> 'state' = 'seen', 'one press stops both');
rollback to two;
select pg_temp.reports(:'device', jsonb_build_object('nudge_stopped', true, 'nudge_id', :'first'));
select pg_temp.assert(pg_temp.sent(2) ->> 'state' = 'seen' and pg_temp.sent(3) ->> 'state' <> 'seen', 'a press is told to a friend who came after it');
rollback to lit;

-- Turned off by the owner: it reads as before, so nobody is told on.
update public.device_commands set status = 'cancelled' where request_key like 'nudge:%';
update public.device_memberships set celebration_enabled = false
where user_id = pg_temp.u(1) and role = 'viewer' and device_id = (select id from public.devices where hardware_uid = 'AO_T121_2');
select pg_temp.assert(pg_temp.sent(2) ->> 'state' = 'lit' and pg_temp.blinks(2) = 1, 'the sender learns that they are turned off');
rollback to lit;
-- Reported: nothing says so.
update public.nudges set reported = true;
select pg_temp.assert(pg_temp.sent(2) ->> 'state' = 'sent', 'the sender learns of a report: ' || pg_temp.sent(2)::text);
rollback to lit;

-- A board that can't blink, and a habit without a board.
update public.device_runtime_snapshots set settings = settings - 'art_caps' where device_id = :'device';
select pg_temp.assert(pg_temp.sent(2) ->> 'state' = 'sent', 'a board that can''t blink is said to');
rollback to lit;

-- Done today, blocked, a new habit, the next day, or nudges switched off: gone.
insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from)
select :'device', public.device_active_history_era(:'device'), :'today', true, now(), 'device';
select pg_temp.assert(pg_temp.sent(2) is null, 'it stays after the check-in');
rollback to lit;
select pg_temp.sign_in(pg_temp.u(1));
select public.block_user(pg_temp.u(2));
select pg_temp.sign_in(null);
select pg_temp.assert(pg_temp.sent(2) is null, 'it stays after a block');
rollback to lit;
update public.nudges set for_day = for_day - 1;
select pg_temp.assert(pg_temp.sent(2) is null, 'yesterday''s nudge stays');
rollback to lit;
update public.notification_settings set nudges = false, nudge_trial = '{}';
select pg_temp.assert(pg_temp.sent(2) is null, 'it stays with nudges off');
rollback to lit;

-- Nobody reads it past get_nudges.
select pg_temp.assert(not has_function_privilege('authenticated', 'public.nudges_sent(uuid, timestamptz)', 'execute')
  and not has_function_privilege('anon', 'public.nudges_sent(uuid, timestamptz)', 'execute'), 'nudges_sent is open');

rollback;
