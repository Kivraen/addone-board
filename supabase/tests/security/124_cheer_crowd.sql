-- Crowds at the Cheer button (20270113100000_cheer_shows.sql): three people five times, fifteen once, fifty who don't
-- stop, a board that is off, and many boards at once.
begin;
\set ON_ERROR_STOP on

create function pg_temp.assert(p_ok boolean, p_message text) returns void language plpgsql as $$
begin
  if p_ok is not true then raise exception 'TEST FAILED: %', p_message; end if;
end;
$$;
create function pg_temp.u(p_number integer) returns uuid language sql immutable as $$ select ('12400000-0000-4000-8000-' || lpad(p_number::text, 12, '0'))::uuid; $$;
create function pg_temp.sign_in(p_user uuid) returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
    set_config('request.jwt.claim.role', case when p_user is null then 'service_role' else 'authenticated' end, true),
    set_config('request.jwt.claims', case when p_user is null then '{"role":"service_role"}'
      else jsonb_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
$$;

-- Person 0 has a board, checked in today; 1 to 50 follow it. 101 to 140 have one each, too, and 1 follows them.
insert into auth.users (id, email) select pg_temp.u(number), 'test-crowd-' || number || '@example.invalid' from (select generate_series(0, 50) union all select generate_series(101, 140)) as numbers(number);
update public.community_settings set community_enabled = true, flash_quiet_hours_enforced = false where id;
update public.notification_settings set enabled = true, cheers = true;
select (now() at time zone 'UTC')::date as today \gset
select public.register_factory_device('AO_T124_' || number, 'AO_T124_' || number || '-token') from (select 0 union all select generate_series(101, 140)) as numbers(number) \g /dev/null
do $$
declare
  number integer;
begin
  foreach number in array array[0] || array(select generate_series(101, 140)) loop
    perform public.claim_device_for_user(pg_temp.u(number), 'AO_T124_' || number);
    perform pg_temp.sign_in(pg_temp.u(number));
    perform public.set_my_boards_shown(true);
    perform pg_temp.sign_in(null);
  end loop;
end $$;
update public.devices set timezone = 'UTC', day_reset_time = '00:00', weekly_target = 7, recipe_id = 'weekly_goal', recipe_engine = 1, last_seen_at = now(), flash_for_following = true
where hardware_uid like 'AO_T124_%';
insert into public.device_memberships (device_id, user_id, role, status)
select devices.id, pg_temp.u(number), 'viewer'::public.device_membership_role, 'approved'::public.device_membership_status from public.devices, generate_series(1, 50) number where devices.hardware_uid = 'AO_T124_0'
union all select devices.id, pg_temp.u(1), 'viewer'::public.device_membership_role, 'approved'::public.device_membership_status from public.devices where devices.hardware_uid like 'AO_T124_1%';
insert into public.device_runtime_snapshots (device_id, revision, history_era, current_week_start, today_row, board_days, board_hash, week_targets, settings, day_log)
select devices.id, 1, 1, date_trunc('week', :'today'::date)::date, extract(isodow from :'today'::date)::integer - 1,
  (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)), 'test', (select jsonb_agg(7) from generate_series(1, 21)),
  jsonb_build_object('art_caps', 2, 'anchor_date', (:'today'::date - 100)::text, 'recipe', jsonb_build_object('id', 'weekly_goal')),
  jsonb_build_object('end', :'today', 'n', 168, 'bits', '01' || repeat('0', 40))
from public.devices where devices.hardware_uid like 'AO_T124_%';
insert into public.device_day_states (device_id, history_era, local_date, is_done, effective_at, updated_from)
select devices.id, public.device_active_history_era(devices.id), :'today'::date, true, now(), 'device' from public.devices where devices.hardware_uid like 'AO_T124_%';
select id as device, board_id as board from public.devices where hardware_uid = 'AO_T124_0' \gset

create function pg_temp.cheer(p_from integer, p_to integer, p_times integer) returns integer language plpgsql as $$
declare
  answer jsonb;
  board uuid := (select board_id from public.devices where hardware_uid = 'AO_T124_' || p_to);
begin
  perform pg_temp.sign_in(pg_temp.u(p_from));
  set local role authenticated;
  answer := public.cheer_people(array[pg_temp.u(p_to)], null, array[board], p_times);
  reset role;
  perform pg_temp.sign_in(null);
  return jsonb_array_length(answer -> 'cheered');
end;
$$;
-- Time goes by, and the board has taken everything.
create function pg_temp.later(p_time interval) returns void language sql as $$
  update public.device_commands set status = 'applied', requested_at = requested_at - p_time where request_key like 'cheer:%';
  update public.cheers set full_at = full_at - p_time;
$$;
create function pg_temp.newest(p_device uuid) returns text language sql as $$
  select payload ->> 'data' from public.device_commands where device_id = p_device and request_key like 'cheer:%' order by requested_at desc, ctid desc limit 1;
$$;
create function pg_temp.piece(p_device uuid, p_friends integer[]) returns text language sql as $$
  select public.cheer_piece('comet', public.board_lights('weekly_goal', (now() at time zone 'UTC')::date - 100, day_log, week_targets), public.board_colors(devices.palette_preset, devices.palette_custom),
    array_fill((extract(isodow from (now() at time zone 'UTC')::date)::integer - 1) * 21, array[cardinality(p_friends)]), p_friends,
    p_seed => (select (payload ->> 'seed')::integer from public.device_commands where device_id = p_device and request_key like 'cheer:%' order by requested_at desc, ctid desc limit 1))
  from public.device_runtime_snapshots snapshots join public.devices devices on devices.id = snapshots.device_id where device_id = p_device;
$$;
-- The colors of the first so many in a show.
create function pg_temp.colors(p_people integer) returns integer[] language sql as $$
  select array_agg(color::integer order by cheers.created_at, cheers.id) from (select * from public.cheers order by created_at, id limit p_people) cheers;
$$;
savepoint undone;

-- Three people, five times each, while the board is busy with something else: one show of fifteen.
update public.devices set last_seen_at = now() - interval '1 hour' where id = :'device';
select pg_temp.assert((select sum(pg_temp.cheer(number, 0, 5)) = 3 from generate_series(1, 3) number), 'three times five weren''t taken');
select pg_temp.assert((select count(*) = 0 from public.device_commands where request_key like 'cheer:%'), 'a board that is off was sent something');
update public.devices set last_seen_at = now() where id = :'device';
select pg_temp.assert(public.play_waiting_cheers() = 1, 'the crowd doesn''t play');
select pg_temp.assert(pg_temp.newest(:'device') = pg_temp.piece(:'device', (select array_agg(color order by turn, place) from generate_series(1, 5) turn, unnest(pg_temp.colors(3)) with ordinality as colors(color, place))), 'three times five isn''t one show of fifteen');
rollback to undone;

-- Fifteen people, once each: the same.
update public.devices set last_seen_at = now() - interval '1 hour' where id = :'device';
select pg_temp.assert((select sum(pg_temp.cheer(number, 0, 1)) = 15 from generate_series(1, 15) number), 'fifteen weren''t taken');
update public.devices set last_seen_at = now() where id = :'device';
select pg_temp.assert(public.play_waiting_cheers() = 1, 'the crowd doesn''t play');
select pg_temp.assert(pg_temp.newest(:'device') = pg_temp.piece(:'device', pg_temp.colors(15)), 'fifteen people aren''t one show of fifteen');
select pg_temp.later('10 seconds');
select pg_temp.assert(public.play_waiting_cheers() = 0, 'something still waits');
rollback to undone;

-- Fifty people who don't stop, five every five minutes each, for an hour: everybody is shown, nobody again and again, and the
-- board has few and small commands.
do $$
declare
  board uuid := (select id from public.devices where hardware_uid = 'AO_T124_0');
begin
  for minute in 1..60 loop
    for number in 1..50 loop
      exit when minute % 5 <> 1;
      perform pg_temp.cheer(number, 0, 5);
    end loop;
    for part in 1..6 loop
      perform public.play_waiting_cheers();
      perform pg_temp.later('10 seconds');
    end loop;
  end loop;
  perform pg_temp.assert((select count(*) between 15 and 21 from public.device_commands where device_id = board and request_key like 'cheer:%'), 'shows in an hour: ' || (select count(*) from public.device_commands where device_id = board and request_key like 'cheer:%'));
  perform pg_temp.assert((select max(length(payload ->> 'data')) < 9000 from public.device_commands where device_id = board and request_key like 'cheer:%'), 'a show is too big: ' || (select max(length(payload ->> 'data')) from public.device_commands where device_id = board));
  perform pg_temp.assert((select count(*) = 50 from public.cheer_plays where device_id = board), 'somebody never came: ' || (select count(*) from public.cheer_plays where device_id = board));
  perform pg_temp.assert((select count(distinct command_id) >= 4 from public.cheer_plays where device_id = board), 'always the same people');
end $$;
rollback to undone;

-- Forty boards at the same time: one run has them all.
update public.devices set last_seen_at = now() - interval '1 hour' where hardware_uid like 'AO_T124_1%';
select pg_temp.assert((select sum(pg_temp.cheer(1, number, 5)) = 40 from generate_series(101, 140) number), 'forty friends weren''t cheered');
update public.devices set last_seen_at = now() where hardware_uid like 'AO_T124_1%';
do $$
declare
  since timestamptz := clock_timestamp();
begin
  perform pg_temp.assert(public.play_waiting_cheers() = 40, 'not all forty played');
  raise notice 'forty boards took %', clock_timestamp() - since;
  perform pg_temp.assert(clock_timestamp() - since < interval '8 seconds', 'one run takes too long: ' || (clock_timestamp() - since));
end $$;
rollback;
