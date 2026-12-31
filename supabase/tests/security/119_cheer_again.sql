-- Cheers without a limit (20270107100000).
--
-- Fails if: a second cheer for today is refused, or goes out where the first
-- couldn't; quick taps aren't one volley of up to four comets; a volley plays
-- twice, or not at all; the phone hears of each; a board gets so many that its
-- owner's own commands are refused; the limit doesn't come back with the values
-- on the server; or an older app cheers twice.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
  end if;
end;
$$;
create function pg_temp.u(p_number integer) returns uuid language sql immutable as $$ select ('11900000-0000-4000-8000-' || lpad(p_number::text, 12, '0'))::uuid; $$;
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

insert into auth.users (id, email) select pg_temp.u(number), 'test-again-' || number || '@example.invalid' from generate_series(1, 3) number;
update public.community_settings set community_enabled = true, flash_quiet_hours_enforced = false where id;
update public.notification_settings set enabled = true, cheers = true;
select (now() at time zone 'UTC')::date as today \gset
select public.register_factory_device('AO_T119_' || number, 'AO_T119_' || number || '-token') from generate_series(1, 3) number;
do $$ begin
  for number in 1..3 loop
    perform public.claim_device_for_user(pg_temp.u(number), 'AO_T119_' || number);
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
where hardware_uid like 'AO_T119_%';
select id as device, board_id as board from public.devices where hardware_uid = 'AO_T119_1' \gset
insert into public.device_runtime_snapshots (device_id, revision, history_era, current_week_start, today_row, board_days, board_hash, week_targets, settings, day_log)
select :'device', 1, 1, date_trunc('week', :'today'::date)::date, extract(isodow from :'today'::date)::integer - 1,
  (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)), 'test',
  (select jsonb_agg(7) from generate_series(1, 21)),
  jsonb_build_object('art_caps', 2, 'anchor_date', (:'today'::date - 100)::text, 'recipe', jsonb_build_object('id', 'weekly_goal')),
  jsonb_build_object('end', :'today', 'n', 168, 'bits', repeat('0', 42));
insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from)
select :'device', public.device_active_history_era(:'device'), :'today'::date, true, now(), 'device';
update public.device_runtime_snapshots set day_log = jsonb_set(day_log, '{bits}', to_jsonb('01' || repeat('0', 40))) where device_id = :'device';

create function pg_temp.cheer(p_from integer, p_board uuid, p_times integer default null, p_rested boolean default true) returns integer language plpgsql as $$
declare
  answer jsonb;
begin
  -- All five are there again, unless a test looks at it.
  if p_rested then
    update public.cheers set full_at = now() where from_user_id = pg_temp.u(p_from);
  end if;
  perform pg_temp.sign_in(pg_temp.u(p_from));
  set local role authenticated;
  answer := public.cheer_people(array[pg_temp.u(1)], null, array[p_board], p_times);
  reset role;
  perform pg_temp.sign_in(null);
  return jsonb_array_length(answer -> 'cheered');
end;
$$;
create function pg_temp.plays(p_device uuid) returns bigint language sql as $$
  select count(*) from public.device_commands where device_id = p_device and request_key like 'cheer:%';
$$;
-- The board took everything, five seconds ago.
create function pg_temp.later(p_time interval default '5 seconds') returns void language sql as $$
  update public.device_commands set status = 'applied', requested_at = requested_at - p_time where request_key like 'cheer:%';
$$;
create function pg_temp.piece(p_device uuid, p_kind text, p_friends integer[]) returns text language sql as $$
  select public.cheer_piece(p_kind, public.board_lights('weekly_goal', (select (now() at time zone 'UTC')::date - 100), day_log, week_targets), public.board_colors(devices.palette_preset, devices.palette_custom),
    array_fill((extract(isodow from (now() at time zone 'UTC')::date)::integer - 1) * 21, array[cardinality(p_friends)]), p_friends,
    p_seed => (select (payload ->> 'seed')::integer from public.device_commands where device_id = p_device and request_key like 'cheer:%' order by requested_at desc, ctid desc limit 1))
  from public.device_runtime_snapshots join public.devices on devices.id = device_id where device_id = p_device;
$$;
create function pg_temp.last(p_device uuid) returns text language sql as $$
  select payload ->> 'data' from public.device_commands where device_id = p_device and request_key like 'cheer:%' order by requested_at desc, ctid desc limit 1;
$$;

-- Three taps are one volley: three comets of one friend.
select pg_temp.assert(pg_temp.cheer(2, :'board', 3) = 1 and pg_temp.plays(:'device') = 1, 'the first cheers didn''t go out as one');
select pg_temp.assert(pg_temp.last(:'device') = pg_temp.piece(:'device', 'comet', array[0, 0, 0]), 'three taps aren''t three comets');
-- Again: while the first plays it waits, then only the new ones play.
select pg_temp.assert(pg_temp.cheer(2, :'board', 1) = 1 and pg_temp.plays(:'device') = 1, 'a second volley was refused, or played into the first');
select pg_temp.later();
select pg_temp.assert(public.play_waiting_cheers() = 1 and pg_temp.last(:'device') = pg_temp.piece(:'device', 'comet', array[0]), 'what waited didn''t play, or the first ones played again');
select pg_temp.later();
select pg_temp.assert(public.play_waiting_cheers() = 0, 'a volley played twice');
-- Two friends at once: each once, then the rest, five of each at most.
select pg_temp.assert(pg_temp.cheer(3, :'board', 1) = 1, 'another friend was refused');
select pg_temp.assert(pg_temp.last(:'device') = pg_temp.piece(:'device', 'comet', array[1]), 'the first friend''s played again');
update public.cheers set created_at = created_at - interval '1 minute' where from_user_id = pg_temp.u(2);
select pg_temp.assert(pg_temp.cheer(2, :'board', 9) = 1 and pg_temp.cheer(3, :'board', 1) = 1, 'a cheer was refused');
select pg_temp.later();
select pg_temp.assert(public.play_waiting_cheers() = 1 and pg_temp.last(:'device') = pg_temp.piece(:'device', 'comet', array[0, 1, 0, 0, 0, 0]), 'one friend took all the places');

-- One row for each friend, with how many. The phone is told once.
select pg_temp.assert((select count(*) = 2 and sum(times) = 11 from public.cheers), 'the cheers aren''t counted');
select pg_temp.assert((pg_temp.asks(2, 'get_cheers') -> 'sent' -> 0 ->> 'times')::integer = 9 and pg_temp.asks(2, 'get_cheers') -> 'a_day' = 'null'::jsonb
  and (select sum((got ->> 'times')::integer) = 11 from jsonb_array_elements(pg_temp.asks(1, 'get_cheers') -> 'received') got), 'the app isn''t told how many');
update public.cheers set seen = true, told = true;
select pg_temp.later();
select pg_temp.assert(pg_temp.cheer(2, :'board', 1) = 1, 'another cheer was refused');
select pg_temp.assert((select bool_and(told) and count(*) filter (where not seen) = 1 from public.cheers), 'another cheer tells the phone again, or not the app');
-- An older app, or a notification: once.
select pg_temp.assert(pg_temp.cheer(2, :'board') = 0 and pg_temp.cheer(3, :'board') = 0, 'without a number a day was cheered again');
-- Nothing without a check-in, however many.
savepoint undone;
update public.device_day_states set is_done = false;
select pg_temp.assert(pg_temp.cheer(2, :'board', 1) = 0, 'a day that isn''t done was cheered again');
-- Checked in again: the cheers go on where they were.
update public.device_day_states set is_done = true;
select times as before from public.cheers where from_user_id = pg_temp.u(2) \gset
select pg_temp.assert(pg_temp.cheer(2, :'board', 2) = 1, 'a day that is done again can''t be cheered');
select pg_temp.assert((select times = :before + 2 from public.cheers where from_user_id = pg_temp.u(2)), 'the cheers of a day that is done again start anew');
rollback to undone;
delete from public.device_memberships where user_id = pg_temp.u(2) and role = 'viewer';
select pg_temp.assert(pg_temp.cheer(2, :'board', 1) = 0, 'somebody who doesn''t follow any more cheered again');
rollback to undone;

-- Apps before the slower pace. Five squares, however they are used; none left is no error; and one comes back every minute.
update public.cheers set full_at = now();
select times as before from public.cheers where from_user_id = pg_temp.u(2) \gset
select pg_temp.assert(pg_temp.cheer(2, :'board', 3, false) = 1 and pg_temp.cheer(2, :'board', 20, false) = 1, 'five weren''t taken');
select pg_temp.assert((select times = :before + 5 and full_at = now() + interval '5 minutes' from public.cheers where from_user_id = pg_temp.u(2)), 'more or less than five at once');
select pg_temp.assert((select (sent ->> 'back_in')::integer = 300 from jsonb_array_elements(pg_temp.asks(2, 'get_cheers') -> 'sent') sent), 'the app isn''t told when they are back');
update public.cheers set seen = true;
select pg_temp.assert(pg_temp.cheer(2, :'board', 5, false) = 1, 'none left is an error');
select pg_temp.assert((select times = :before + 5 and seen from public.cheers where from_user_id = pg_temp.u(2)), 'more than five were taken');
-- 40 seconds: none yet. A minute: one. Two more: two.
update public.cheers set full_at = full_at - interval '40 seconds' where from_user_id = pg_temp.u(2);
select pg_temp.assert(pg_temp.cheer(2, :'board', 1, false) = 1, 'none left is an error');
select pg_temp.assert((select times = :before + 5 from public.cheers where from_user_id = pg_temp.u(2)), 'one came back too soon');
update public.cheers set full_at = full_at - interval '20 seconds' where from_user_id = pg_temp.u(2);
select pg_temp.assert(pg_temp.cheer(2, :'board', 5, false) = 1, 'an error after a minute');
select pg_temp.assert((select times = :before + 6 and full_at = now() + interval '5 minutes' from public.cheers where from_user_id = pg_temp.u(2)), 'not one after a minute');
update public.cheers set full_at = full_at - interval '2 minutes' where from_user_id = pg_temp.u(2);
select pg_temp.assert(pg_temp.cheer(2, :'board', 5, false) = 1, 'an error after two minutes');
select pg_temp.assert((select times = :before + 8 from public.cheers where from_user_id = pg_temp.u(2)), 'not two after two minutes');
select pg_temp.assert(public.cheers_left(null, '1 minute') = 5 and public.cheers_left(now() - interval '1 day', '1 minute') = 5 and public.cheers_left(now() + interval '1 hour', '1 minute') = 0, 'cheers_left is wrong at its ends');
select pg_temp.assert(pg_temp.cheer(3, :'board', 5, false) = 1, 'one friend''s five are an error for another');
select pg_temp.assert((select times >= 5 and full_at = now() + interval '5 minutes' from public.cheers where from_user_id = pg_temp.u(3)), 'one friend uses those of another');
select pg_temp.later('61 minutes');
select pg_temp.assert(public.play_waiting_cheers() = 1 and pg_temp.last(:'device') = pg_temp.piece(:'device', 'comet', array[1, 0, 1, 0, 1, 0, 1, 0, 1, 0]), 'the board doesn''t show five of each');
select pg_temp.assert(pg_temp.cheer(2, :'board', 5) = 1, 'an error after the rest');
select pg_temp.assert((select times = :before + 13 from public.cheers where from_user_id = pg_temp.u(2)), 'nothing after the rest');
-- All five of one friend, also in a color of their own.
select pg_temp.later();
select pg_temp.assert(public.play_waiting_cheers() = 1 and pg_temp.last(:'device') = pg_temp.piece(:'device', 'comet', array[0, 0, 0, 0, 0]), 'five taps aren''t five comets');
rollback to undone;

-- Tapping on and on: five shows as they come, five more a minute apart, then one every five minutes; nothing gets lost, and
-- another friend waits no longer than that.
create function pg_temp.lately(p_time interval default '1 hour') returns bigint language sql as $$
  select count(*) from public.device_commands where request_key like 'cheer:%' and requested_at > now() - p_time;
$$;
do $$
declare
  target uuid := (select board_id from public.devices where hardware_uid = 'AO_T119_1');
begin
  perform pg_temp.later('61 minutes');
  for number in 1..11 loop
    perform pg_temp.later();
    perform pg_temp.cheer(2, target, 5);
  end loop;
  if pg_temp.lately() <> 5 then raise exception 'TEST FAILED: shows in the first minute: %', pg_temp.lately(); end if;
  for number in 1..12 loop
    perform pg_temp.later('30 seconds');
    perform pg_temp.cheer(2, target, 5);
    perform public.play_waiting_cheers();
  end loop;
  if pg_temp.lately() <> 10 then raise exception 'TEST FAILED: shows after some minutes: %', pg_temp.lately(); end if;
end $$;
select pg_temp.assert(pg_temp.cheer(3, :'board', 1) = 1 and pg_temp.lately() = 10, 'the board doesn''t slow down');
select pg_temp.later('5 minutes');
select pg_temp.assert(public.play_waiting_cheers() = 1 and pg_temp.last(:'device') = pg_temp.piece(:'device', 'comet', array[1, 0, 0, 0, 0, 0]), 'another friend didn''t come along');
-- A whole day of it: the board's commands never run out.
do $$
declare
  target uuid := (select board_id from public.devices where hardware_uid = 'AO_T119_1');
  most bigint := 0;
begin
  for number in 1..300 loop
    perform pg_temp.later('5 minutes');
    perform pg_temp.cheer(2, target, 5);
    most := greatest(most, pg_temp.lately('1 day'));
  end loop;
  if most not between 40 and 95 then raise exception 'TEST FAILED: shows in a day: %', most; end if;
end $$;
-- No error for many volleys; without a number the old limit stays.
do $$
declare
  target uuid := (select board_id from public.devices where hardware_uid = 'AO_T119_1');
begin
  update public.cheers set times = 5;
  delete from public.community_actions;
  insert into public.community_actions (user_id, action) select pg_temp.u(2), 'cheer' from generate_series(1, 120);
  if pg_temp.cheer(2, target, 3) <> 1 then
    raise exception 'TEST FAILED: who taps on is refused';
  end if;
  begin
    perform pg_temp.cheer(2, target);
    raise exception 'TEST FAILED: no limit without a number';
  exception when program_limit_exceeded then null;
  end;
end $$;
rollback to undone;

-- One that failed isn't tried again and again.
update public.device_commands set status = 'failed', requested_at = requested_at - interval '10 minutes' where request_key like 'cheer:%';
select pg_temp.assert(public.play_waiting_cheers() = 0, 'a failed volley was sent again at once');
rollback to undone;

-- A friend's check-in shows on the board (20270117100000_cheer_after_a_flash.sql): the cheer waits until that is over.
select pg_temp.later('61 minutes');
create function pg_temp.flash(p_ago interval, p_status text, p_payload jsonb) returns void language sql as $$
  delete from public.device_commands where kind = 'play_friend_celebration';
  insert into public.device_commands (device_id, kind, payload, status, requested_at, applied_at)
  select id, 'play_friend_celebration', p_payload, p_status::public.device_command_status, now() - p_ago - interval '2 seconds', case when p_status = 'applied' then now() - p_ago end
  from public.devices where hardware_uid = 'AO_T119_1';
$$;
do $$
declare
  board uuid := (select id from public.devices where hardware_uid = 'AO_T119_1');
  shown record;
begin
  for shown in select * from (values
    ('15 seconds', 'applied', '{"dwell_seconds": 15, "transition_speed": "balanced"}', true),
    ('23 seconds', 'applied', '{"dwell_seconds": 15, "transition_speed": "balanced"}', false),
    ('23 seconds', 'applied', '{"dwell_seconds": 30, "transition_speed": "even_slower"}', true),
    ('59 seconds', 'applied', '{"dwell_seconds": 30, "transition_speed": "even_slower"}', false),
    ('15 seconds', 'applied', '{}', true),
    ('15 seconds', 'applied', '{"dwell_seconds": "x"}', true),
    ('23 seconds', 'applied', '{}', false),
    ('10 seconds', 'queued', '{}', true),
    ('10 seconds', 'delivered', '{}', true),
    ('70 seconds', 'delivered', '{}', false),
    ('5 seconds', 'failed', '{}', false),
    ('5 seconds', 'cancelled', '{}', false)
  ) as rows(ago, status, payload, waits) loop
    perform pg_temp.flash(shown.ago::interval, shown.status, shown.payload::jsonb);
    if public.cheer_must_wait(board) <> shown.waits then
      raise exception 'TEST FAILED: a check-in of a friend, % % ago (%), must%', shown.status, shown.ago, shown.payload, case when shown.waits then ' hold a cheer' else 'n''t hold a cheer' end;
    end if;
  end loop;
end $$;
select pg_temp.flash('5 seconds', 'applied', '{"dwell_seconds": 15}');
select pg_temp.plays(:'device') as before \gset
select pg_temp.assert(pg_temp.cheer(2, :'board', 5) = 1 and public.play_waiting_cheers() = 0 and pg_temp.plays(:'device') = :before, 'a cheer went out into a friend''s check-in, or was refused');
select pg_temp.flash('30 seconds', 'applied', '{"dwell_seconds": 15}');
select pg_temp.assert(public.play_waiting_cheers() = 1 and pg_temp.plays(:'device') = :before + 1, 'the cheer didn''t play after a friend''s check-in');

-- The board was busy all the same: again after a minute. Any other failure keeps the hour.
create function pg_temp.refused(p_ago interval, p_why text) returns void language sql as $$
  update public.device_commands set status = 'failed', last_error = p_why, requested_at = now() - p_ago
  where id = (select command_id from public.cheer_plays order by played_at desc limit 1);
$$;
savepoint sent;
select pg_temp.refused('50 seconds', 'The board can''t show art right now.');
select pg_temp.assert(public.play_waiting_cheers() = 0, 'a busy board was asked again at once');
rollback to sent;
select pg_temp.refused('61 seconds', 'The board can''t show art right now.');
select pg_temp.assert(public.play_waiting_cheers() = 1 and pg_temp.plays(:'device') = :before + 2, 'a busy board isn''t asked again after a minute');
rollback to sent;
select pg_temp.refused('10 minutes', 'The board can''t show art right now.');
select pg_temp.assert(public.play_waiting_cheers() = 1, 'a busy board isn''t asked again later');
rollback to sent;
select pg_temp.refused('10 minutes', 'Board art piece is invalid.');
select pg_temp.assert(public.play_waiting_cheers() = 0, 'a real failure was sent again within the hour');
rollback to sent;
-- It keeps refusing: asked less and less.
do $$
begin
  for number in 1..360 loop
    perform public.play_waiting_cheers();
    update public.device_commands set status = 'failed', last_error = 'The board can''t show art right now.' where request_key like 'cheer:%' and status = 'queued';
    update public.device_commands set requested_at = requested_at - interval '10 seconds' where request_key like 'cheer:%';
  end loop;
  if (select count(*) from public.device_commands where request_key like 'cheer:%' and requested_at > now() - interval '1 hour') not between 10 and 21 then
    raise exception 'TEST FAILED: a board that keeps refusing was asked % times in an hour', (select count(*) from public.device_commands where request_key like 'cheer:%' and requested_at > now() - interval '1 hour');
  end if;
end $$;
rollback to undone;

-- The limit is back with a value on the server.
update public.notification_settings set cheers_a_day = 12;
select pg_temp.assert(pg_temp.cheer(2, :'board', 9) = 1 and pg_temp.cheer(2, :'board', 1) = 0, 'the limit doesn''t hold');
select pg_temp.assert((select max(times) = 12 from public.cheers), 'more than the limit');
update public.notification_settings set cheers_a_day = 1;
delete from public.cheers;
select pg_temp.assert(pg_temp.cheer(2, :'board', 5) = 1 and pg_temp.cheer(2, :'board', 1) = 0, 'one a day is more than one');
select pg_temp.assert((select max(times) = 1 from public.cheers), 'one tap a day counts as more');
-- The slower pace (20270118100000_cheers_back_slower.sql), for an app that says it.
update public.notification_settings set cheers_a_day = null;
delete from public.cheers;
create function pg_temp.slow(p_times integer, p_back_every integer default 300) returns integer language plpgsql as $$
declare
  before integer := coalesce((select times from public.cheers where from_user_id = pg_temp.u(2)), 0);
begin
  perform pg_temp.sign_in(pg_temp.u(2));
  set local role authenticated;
  perform public.cheer_people(array[pg_temp.u(1)], null, array[(select board_id from public.devices where hardware_uid = 'AO_T119_1')], p_times, p_back_every);
  reset role;
  perform pg_temp.sign_in(null);
  return (select times from public.cheers where from_user_id = pg_temp.u(2)) - before;
end;
$$;
create function pg_temp.passes(p_time interval) returns void language sql as $$ update public.cheers set full_at = full_at - p_time; $$;
create function pg_temp.told(p_what text) returns numeric language sql as $$ select (pg_temp.asks(2, 'get_cheers') -> 'sent' -> 0 ->> p_what)::numeric; $$;
select pg_temp.assert((pg_temp.asks(2, 'get_cheers') ->> 'back_every')::integer = 300, 'the app isn''t told the pace');
select pg_temp.assert(pg_temp.slow(3) = 3 and pg_temp.slow(5) = 2 and pg_temp.slow(1) = 0, 'not five at the slower pace');
select pg_temp.assert((select full_at = now() + interval '25 minutes' from public.cheers where from_user_id = pg_temp.u(2)), 'five aren''t back after 25 minutes');
-- The same is missing for both apps, each at its own pace.
select pg_temp.assert(pg_temp.told('missing') = 5 and pg_temp.told('back_in') = 300, 'the two apps are told something else');
select pg_temp.passes('4 minutes 40 seconds');
select pg_temp.assert(pg_temp.slow(1) = 0, 'one came back before five minutes');
select pg_temp.passes('20 seconds');
select pg_temp.assert(pg_temp.told('missing') = 4 and pg_temp.slow(5) = 1, 'not one after five minutes');
select pg_temp.passes('12 minutes 30 seconds');
select pg_temp.assert(pg_temp.told('missing') = 2.5 and pg_temp.told('back_in') = 150, 'half a square is counted wrong');
-- An app of before on the other phone: what is missing goes on at a minute each, and back again.
select pg_temp.assert(pg_temp.slow(1, null) = 1, 'a wrong number was taken');
select pg_temp.assert((select back_every = interval '1 minute' and full_at = now() + interval '3 minutes 30 seconds' from public.cheers where from_user_id = pg_temp.u(2)), 'an older app counts wrong after a newer one');
select pg_temp.passes('90 seconds');
select pg_temp.assert(pg_temp.slow(1) = 1, 'a wrong number was taken');
select pg_temp.assert((select back_every = interval '5 minutes' and full_at = now() + interval '15 minutes' from public.cheers where from_user_id = pg_temp.u(2)), 'a newer app counts wrong after an older one');
-- Nobody gets a faster pace than before by saying one, and the setting can go back.
delete from public.cheers;
select pg_temp.assert(pg_temp.slow(5, 1) = 5, 'a wrong number was taken');
select pg_temp.assert((select full_at = now() + interval '5 minutes' from public.cheers where from_user_id = pg_temp.u(2)), 'an app can ask for less than a minute');
delete from public.cheers;
select pg_temp.assert(pg_temp.slow(5, -7) = 5, 'a wrong number was taken');
select pg_temp.assert((select full_at = now() + interval '5 minutes' from public.cheers where from_user_id = pg_temp.u(2)), 'a pace below nothing counts');
update public.notification_settings set cheer_back_every = '1 minute';
select pg_temp.assert((pg_temp.asks(2, 'get_cheers') ->> 'back_every')::integer = 60, 'the pace can''t go back');

select pg_temp.assert(not has_function_privilege('anon', 'public.cheer_people(uuid[], date[], uuid[], integer, integer)', 'execute')
  and has_function_privilege('authenticated', 'public.cheer_people(uuid[], date[], uuid[], integer, integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.cheers_left(timestamptz, interval)', 'execute') and not has_function_privilege('authenticated', 'public.cheers_missing(timestamptz, interval)', 'execute')
  and not has_function_privilege('authenticated', 'public.cheer_must_wait(uuid)', 'execute'), 'a right is wrong');

rollback;
