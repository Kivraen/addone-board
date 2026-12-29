-- The edges of nudges (20270106100000).
--
-- Fails if: a nudge of yesterday opens today's picture; a light whose sender is
-- reported or blocked is still on its way to the board; a picture blinks again
-- after the press because the account that nudged is gone; the app isn't told
-- when a picture ends or which lights the board doesn't show; or a day with 25
-- hours loses a nudge before its end.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
  end if;
end;
$$;
create function pg_temp.u(p_number integer) returns uuid language sql immutable as $$ select ('11800000-0000-4000-8000-' || lpad(p_number::text, 12, '0'))::uuid; $$;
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

insert into auth.users (id, email) select pg_temp.u(number), 'test-edges-' || number || '@example.invalid' from generate_series(1, 3) number;
update public.community_settings set community_enabled = true, flash_quiet_hours_enforced = false where id;
update public.notification_settings set enabled = true, cheers = true, nudges = true;
select (now() at time zone 'UTC')::date as today \gset
select public.register_factory_device('AO_T118_' || number, 'AO_T118_' || number || '-token') from generate_series(1, 3) number;
do $$ begin
  for number in 1..3 loop
    perform public.claim_device_for_user(pg_temp.u(number), 'AO_T118_' || number);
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
where hardware_uid like 'AO_T118_%';
select id as device, board_id as board from public.devices where hardware_uid = 'AO_T118_1' \gset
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
select id, public.device_active_history_era(id), :'today'::date, true, now(), 'device' from public.devices where hardware_uid like 'AO_T118_%' and id <> :'device';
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

-- Friend 2's nudge arrived five minutes ago, friend 3's is on its way.
select pg_temp.assert(pg_temp.nudge(2, :'board') = 'sent', 'the first nudge didn''t go out');
update public.device_commands set status = 'applied', requested_at = requested_at - interval '5 minutes' where request_key like 'nudge:%';
update public.nudges set created_at = created_at - interval '5 minutes';
select pg_temp.assert(pg_temp.nudge(3, :'board') = 'sent' and pg_temp.waits(:'device') = 1, 'the second nudge didn''t go out');
select id as first from public.nudges where from_user_id = pg_temp.u(2) \gset
select id as second from public.nudges where from_user_id = pg_temp.u(3) \gset

-- The picture ends with the board's day.
select pg_temp.assert(jsonb_array_length(pg_temp.blinks(2) -> 0 -> 'colors') = 2
  and (pg_temp.blinks(2) -> 0 ->> 'until')::timestamptz = (:'today'::date + 1)::timestamp at time zone 'UTC', 'the picture ends at another time: ' || pg_temp.blinks(2)::text);

-- Pressed for the newest: dark, also once the account that sent it is gone.
savepoint pressed;
select pg_temp.reports(:'device', jsonb_build_object('nudge_stopped', true, 'nudge_id', :'second'));
select pg_temp.assert(pg_temp.blinks(2) = '[]', 'the picture blinks after the press');
delete from public.nudges where id = :'second';
select pg_temp.assert(pg_temp.blinks(2) = '[]', 'the picture blinks again once the sender is gone');
-- But a press for the first doesn't hide a later one.
rollback to pressed;
select pg_temp.reports(:'device', jsonb_build_object('nudge_stopped', true, 'nudge_id', :'first'));
select pg_temp.assert(jsonb_array_length(pg_temp.blinks(2) -> 0 -> 'colors') = 2, 'an earlier press hides the nudge after it');
rollback to pressed;

-- Reported meanwhile: that light doesn't reach the board, and the other isn't sent again.
update public.nudges set reported = true where id = :'second';
select pg_temp.assert(not public.play_nudges(:'device') and pg_temp.waits(:'device') = 0, 'the light of a reported friend is on its way');
rollback to pressed;

-- With that friend's flashes off, the message is there and the light isn't; nor any with the board's switch off.
select pg_temp.assert((select bool_and(not (nudge ->> 'dark')::boolean) from jsonb_array_elements(pg_temp.asks(1, 'get_nudges') -> 'received') nudge), 'a light that shows is called dark');
update public.device_memberships set celebration_enabled = false
where user_id = pg_temp.u(1) and role = 'viewer' and device_id = (select id from public.devices where hardware_uid = 'AO_T118_3');
select pg_temp.assert((select count(*) = 2 and bool_and((nudge ->> 'dark')::boolean = (nudge ->> 'id' = :'second')) from jsonb_array_elements(pg_temp.asks(1, 'get_nudges') -> 'received') nudge), 'the app and the board differ on who is dark');
update public.devices set flash_for_following = false where id = :'device';
select pg_temp.assert((select count(*) = 2 and bool_and((nudge ->> 'dark')::boolean) from jsonb_array_elements(pg_temp.asks(1, 'get_nudges') -> 'received') nudge), 'a light shows although all are off');
rollback to pressed;

-- The night the clocks go back: 25 hours after it was sent it is still that day.
update public.nudges set created_at = now() - interval '24 hours 30 minutes' where id = :'first';
select pg_temp.assert(jsonb_array_length(pg_temp.blinks(3) -> 0 -> 'colors') = 2 and jsonb_array_length(pg_temp.asks(1, 'get_nudges') -> 'received') = 2, 'a long day loses its nudge');
rollback to pressed;

-- Yesterday's sender, no longer followed back, doesn't see today's friends.
update public.nudges set for_day = for_day - 1, created_at = now() - interval '10 hours' where id = :'first';
select pg_temp.assert(jsonb_array_length(pg_temp.blinks(2)) = 1, 'somebody followed back sees nothing');
delete from public.device_memberships
where user_id = pg_temp.u(1) and role = 'viewer' and device_id = (select id from public.devices where hardware_uid = 'AO_T118_2');
select pg_temp.assert(pg_temp.blinks(2) = '[]', 'a nudge of yesterday opens today''s picture');
select pg_temp.assert(not has_function_privilege('authenticated', 'public.nudge_blinks(uuid,timestamptz)', 'execute'), 'anybody can ask for anybody''s blinks');

rollback;
