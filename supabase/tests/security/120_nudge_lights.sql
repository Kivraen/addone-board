-- Lights of nudges, and who is told of a cheer (20270108100000).
--
-- Fails if: a friend who is blocked, reported or turned off goes on blinking; the
-- others' light comes back after the press, or is sent again and again; a picture
-- ends an hour off on the nights the clocks change; or the phone hears of the same
-- friend's cheers for a day twice.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
  end if;
end;
$$;
create function pg_temp.u(p_number integer) returns uuid language sql immutable as $$ select ('12000000-0000-4000-8000-' || lpad(p_number::text, 12, '0'))::uuid; $$;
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

insert into auth.users (id, email) select pg_temp.u(number), 'test-lights-' || number || '@example.invalid' from generate_series(1, 3) number;
update public.community_settings set community_enabled = true, flash_quiet_hours_enforced = false where id;
update public.notification_settings set enabled = true, cheers = true, nudges = true;
select (now() at time zone 'UTC')::date as today \gset
select public.register_factory_device('AO_T120_' || number, 'AO_T120_' || number || '-token') from generate_series(1, 3) number;
do $$ begin
  for number in 1..3 loop
    perform public.claim_device_for_user(pg_temp.u(number), 'AO_T120_' || number);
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
where hardware_uid like 'AO_T120_%';
select id as device, board_id as board from public.devices where hardware_uid = 'AO_T120_1' \gset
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
select id, public.device_active_history_era(id), :'today'::date, true, now(), 'device' from public.devices where hardware_uid like 'AO_T120_%' and id <> :'device';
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
create function pg_temp.blinks(p_user integer) returns jsonb language sql as $$
  select pg_temp.asks(p_user, 'get_nudges') -> 'blinks';
$$;
create function pg_temp.waits(p_device uuid) returns bigint language sql as $$
  select count(*) from public.device_commands where device_id = p_device and request_key like 'nudge:%' and status in ('queued', 'delivered');
$$;
create function pg_temp.reports(p_device uuid, p_settings jsonb) returns void language sql as $$
  update public.device_runtime_snapshots set settings = settings - 'nudge' - 'nudge_id' - 'nudge_stopped' || p_settings where device_id = p_device;
$$;

create function pg_temp.last(p_device uuid) returns jsonb language sql as $$
  select payload -> 'nudge' from public.device_commands where device_id = p_device and request_key like 'nudge:%' order by requested_at desc, ctid desc limit 1;
$$;

-- Two friends nudged, the board took both and blinks.
select pg_temp.assert(pg_temp.nudge(2, :'board') = 'sent', 'the first nudge didn''t go out');
update public.device_commands set status = 'applied', requested_at = requested_at - interval '10 minutes' where request_key like 'nudge:%';
update public.nudges set created_at = created_at - interval '10 minutes';
select pg_temp.assert(pg_temp.nudge(3, :'board') = 'sent', 'the second nudge didn''t go out');
update public.device_commands set status = 'applied', requested_at = requested_at - interval '5 minutes' where request_key like 'nudge:%' and status = 'queued';
update public.nudges set created_at = created_at - interval '5 minutes';
select pg_temp.last(:'device') as shown \gset
select id as second from public.nudges where from_user_id = pg_temp.u(3) \gset
select pg_temp.reports(:'device', jsonb_build_object('nudge', jsonb_build_object('id', :'second')));
select pg_temp.assert(jsonb_array_length(:'shown'::jsonb -> 'colors') = 2 and :'shown'::jsonb ->> 'id' = :'second', 'the board doesn''t blink for both');
select pg_temp.assert(coalesce(public.play_waiting_nudges(), 0) = 0 and pg_temp.waits(:'device') = 0, 'the same light is sent again');

-- Friend 3 is reported, turned off or blocked: the board goes on for friend 2 alone, once, under the same name.
create function pg_temp.leaves(p_device uuid, p_shown jsonb, p_how text) returns void language plpgsql as $$
begin
  perform pg_temp.assert(public.play_waiting_nudges() = 1 and pg_temp.waits(p_device) = 1, p_how || ': the board isn''t told');
  perform pg_temp.assert(pg_temp.last(p_device) -> 'colors' = jsonb_build_array(p_shown -> 'colors' -> 0) and (pg_temp.last(p_device) ->> 'beat_ms')::integer = 2800
    and pg_temp.last(p_device) ->> 'id' = p_shown ->> 'id', p_how || ': another light: ' || pg_temp.last(p_device)::text);
  perform pg_temp.assert(public.play_waiting_nudges() = 0 and pg_temp.waits(p_device) = 1, p_how || ': sent twice, or taken back');
  update public.device_commands set status = 'applied', requested_at = requested_at - interval '3 minutes' where request_key like 'nudge:%' and status = 'queued';
  perform pg_temp.assert(public.play_waiting_nudges() = 0 and pg_temp.waits(p_device) = 0, p_how || ': sent again');
end;
$$;
savepoint ready;
update public.nudges set reported = true where id = :'second';
select pg_temp.leaves(:'device', :'shown', 'reported');
rollback to ready;
update public.device_memberships set celebration_enabled = false
where user_id = pg_temp.u(1) and role = 'viewer' and device_id = (select id from public.devices where hardware_uid = 'AO_T120_3');
select pg_temp.leaves(:'device', :'shown', 'turned off');
rollback to ready;
select pg_temp.sign_in(pg_temp.u(1));
select public.block_user(pg_temp.u(3));
select pg_temp.sign_in(null);
select pg_temp.leaves(:'device', :'shown', 'blocked');
rollback to ready;
-- After the press nothing comes back.
update public.nudges set reported = true where id = :'second';
select pg_temp.reports(:'device', jsonb_build_object('nudge_stopped', true, 'nudge_id', :'second'));
select pg_temp.assert(coalesce(public.play_waiting_nudges(), 0) = 0 and not public.play_nudges(:'device') and pg_temp.waits(:'device') = 0, 'the light comes back after the press');
rollback to ready;

-- Midnight in New York, the nights the clocks go back and forward; and a place without such nights.
select pg_temp.assert(public.when_clock_shows('2026-11-02 00:00', '2026-11-01 04:30+00', 'America/New_York') = '2026-11-02 05:00+00', 'an hour off in autumn');
select pg_temp.assert(public.when_clock_shows('2027-03-15 00:00', '2027-03-14 06:30+00', 'America/New_York') = '2027-03-15 04:00+00', 'an hour off in spring');
select pg_temp.assert(public.when_clock_shows('2026-11-02 00:00', '2026-11-01 04:30+00', 'UTC+05:30') = '2026-11-01 18:30+00', 'a fixed clock is off');
select pg_temp.assert((pg_temp.blinks(2) -> 0 ->> 'until')::timestamptz = (:'today'::date + 1)::timestamp at time zone 'UTC', 'the picture ends at another time');

-- Cheered for the person and told; the same friend then cheers the board: not told once more.
update public.device_day_states set local_date = :'today' where device_id = :'device';
update public.device_runtime_snapshots set day_log = jsonb_set(day_log, '{bits}', to_jsonb('01' || repeat('0', 40))) where device_id = :'device';
select pg_temp.sign_in(pg_temp.u(2));
select pg_temp.assert(jsonb_array_length(public.cheer_people(array[pg_temp.u(1)]) -> 'cheered') = 1, 'the first cheer didn''t go out');
select pg_temp.sign_in(null);
update public.cheers set told = true;
select pg_temp.sign_in(pg_temp.u(2));
select pg_temp.assert(jsonb_array_length(public.cheer_people(array[pg_temp.u(1)], null, array[:'board'::uuid], 2) -> 'cheered') = 1, 'the board can''t be cheered again');
select pg_temp.sign_in(null);
select pg_temp.assert((select count(*) = 2 and bool_and(told) from public.cheers), 'the phone hears of the same day twice');
select pg_temp.assert(not has_function_privilege('authenticated', 'public.when_clock_shows(timestamp,timestamptz,text)', 'execute'), 'a right is wrong');

rollback;
