-- The color of my nudges and cheers (20270104100000).
--
-- Fails if: a color that looks like a done day, a missed week or a reached goal
-- is taken; somebody reads or changes another person's choice; the board, the
-- app and the widgets show different colors; a new choice changes what is sent
-- already; without a choice anything looks other than before; or a deleted
-- account leaves its choice behind.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
  end if;
end;
$$;
create function pg_temp.u(p_number integer) returns uuid language sql immutable as $$ select ('11700000-0000-4000-8000-' || lpad(p_number::text, 12, '0'))::uuid; $$;
create function pg_temp.sign_in(p_user uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
    set_config('request.jwt.claim.role', case when p_user is null then 'service_role' else 'authenticated' end, true),
    set_config('request.jwt.claims', case when p_user is null then '{"role":"service_role"}'
      else jsonb_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
$$;
-- As the app does it.
create function pg_temp.pick(p_user integer, p_color text) returns text language plpgsql as $$
declare
  answer text := 'ok';
begin
  perform pg_temp.sign_in(pg_temp.u(p_user));
  set local role authenticated;
  begin
    perform public.set_my_color(p_color);
  exception when raise_exception then
    answer := 'refused';
  end;
  reset role;
  perform pg_temp.sign_in(null);
  return answer;
end;
$$;
create function pg_temp.mine(p_user integer) returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in(pg_temp.u(p_user));
  set local role authenticated;
  answer := public.get_my_color();
  reset role;
  perform pg_temp.sign_in(null);
  return answer;
end;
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

insert into auth.users (id, email) select pg_temp.u(number), 'test-color-' || number || '@example.invalid' from generate_series(1, 3) number;
update public.community_settings set community_enabled = true, flash_quiet_hours_enforced = false where id;
update public.notification_settings set enabled = true, cheers = true, nudges = true;

-- ---------------------------------------------------------------------------
-- The choice
-- ---------------------------------------------------------------------------

select pg_temp.assert(pg_temp.mine(2) = '{"available": true, "color": null}', 'it isn''t automatic at first');
select pg_temp.assert(pg_temp.pick(2, color) = 'ok', color || ' was refused')
from unnest(array['ff3296', 'ff9632', 'c8ff32', '32ffc8', '3296ff', '9632ff', '00ffff', 'ffff00', '0000e6']) color;
-- White, grey, black, red, the missed week, greens, the goal, dark blue; and what isn't a color.
select pg_temp.assert(pg_temp.pick(2, color) = 'refused', color || ' was taken')
from unnest(array['ffffff', '808080', '000000', 'ff0000', 'ff2d00', '00ff00', '4dff00', '7dff00', '000040', 'c8c8ff', '', 'red', '#ff3296', 'FF3296', 'ff32961']) color;
select pg_temp.assert(pg_temp.mine(2) ->> 'color' = '0000e6' and pg_temp.mine(3) ->> 'color' is null, 'a refused color changed something, or somebody else''s');
select pg_temp.assert(pg_temp.pick(2, null) = 'ok' and pg_temp.mine(2) ->> 'color' is null, 'there is no way back to automatic');
select pg_temp.assert(not has_table_privilege('authenticated', 'public.friend_colors', 'select, insert, update, delete')
  and not has_function_privilege('anon', 'public.get_my_color()', 'execute') and not has_function_privilege('anon', 'public.set_my_color(text)', 'execute')
  and not has_function_privilege('authenticated', 'public.nudge_blinks(uuid,timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'public.cheer_piece(text,text,text[],integer[],integer[],text[],integer)', 'execute'), 'the choice or a function is open to others');

-- ---------------------------------------------------------------------------
-- On the board
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(null);
select (now() at time zone 'UTC')::date as today \gset
select public.register_factory_device('AO_T117_' || number, 'AO_T117_' || number || '-token') from generate_series(1, 3) number;
do $$ begin
  for number in 1..3 loop
    perform public.claim_device_for_user(pg_temp.u(number), 'AO_T117_' || number);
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
where hardware_uid like 'AO_T117_%';
select id as device, board_id as board from public.devices where hardware_uid = 'AO_T117_1' \gset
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
select id, public.device_active_history_era(id), :'today'::date, true, now(), 'device' from public.devices where hardware_uid like 'AO_T117_%' and id <> :'device';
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
create function pg_temp.blinks(p_device uuid) returns jsonb language sql as $$
  select payload -> 'nudge' -> 'colors' from public.device_commands where device_id = p_device and request_key like 'nudge:%' order by requested_at desc, ctid desc limit 1;
$$;

select pg_temp.pick(2, '3296ff');
select pg_temp.assert(answer = 'sent', 'the nudge didn''t go out: ' || answer) from pg_temp.nudge(2, :'board') answer;
select pg_temp.assert(pg_temp.blinks(:'device') = '["3296ff"]', 'the board blinks in another color: ' || pg_temp.blinks(:'device')::text);
select pg_temp.assert(pg_temp.asks(1, 'get_nudges') -> 'received' -> 0 ->> 'tint' = '3296ff' and (pg_temp.asks(1, 'get_nudges') -> 'received' -> 0 ->> 'color')::integer between 0 and 3, 'the app hears of another color, or older apps of none');
select pg_temp.assert(pg_temp.asks(1, 'get_nudge_history') -> 0 ->> 'tint' = '3296ff', 'the page shows another color');
-- Another choice is for the next one. Without one, it is the automatic color.
-- (One transaction has one time: without this, the two nudges have no order.)
update public.nudges set created_at = created_at - interval '1 second';
select pg_temp.pick(2, '9632ff');
select pg_temp.assert(pg_temp.nudge(3, :'board') = 'sent', 'the second nudge didn''t go out');
select 'the same picture for friends' as step, pg_temp.assert(
  pg_temp.blinks(:'device') = (select jsonb_build_array('3296ff', (array['ff3296', 'ff9632', 'c8ff32', '32ffc8'])[color + 1]) from public.nudges where from_user_id = pg_temp.u(3))
  and pg_temp.asks(2, 'get_nudges') -> 'blinks' -> 0 -> 'tints' = pg_temp.blinks(:'device')
  and jsonb_array_length(pg_temp.asks(2, 'get_nudges') -> 'blinks' -> 0 -> 'colors') = 2, 'the board and the app differ: ' || pg_temp.blinks(:'device')::text || (pg_temp.asks(2, 'get_nudges') ->> 'blinks'));

-- ---------------------------------------------------------------------------
-- A cheer
-- ---------------------------------------------------------------------------

delete from public.device_commands;
delete from public.nudges;
update public.device_runtime_snapshots set day_log = day_log || jsonb_build_object('bits', '01' || repeat('0', 40)) where device_id = :'device';
create function pg_temp.drawn(p_device uuid) returns text language sql as $$
  select payload ->> 'data' from public.device_commands where device_id = p_device and request_key like 'cheer:%' order by requested_at desc, ctid desc limit 1;
$$;
create function pg_temp.piece(p_device uuid, p_friends integer[], p_tints text[]) returns text language sql as $$
  select public.cheer_piece('comet', public.board_lights('weekly_goal', (now() at time zone 'UTC')::date - 100, day_log, week_targets), public.board_colors(null, null),
    array_fill((extract(isodow from (now() at time zone 'UTC')::date)::integer - 1) * 21, array[cardinality(p_friends)]), p_friends, p_tints,
    (select (payload ->> 'seed')::integer from public.device_commands where device_id = p_device and request_key like 'cheer:%' order by requested_at desc, ctid desc limit 1))
  from public.device_runtime_snapshots where device_id = p_device;
$$;
-- Nobody chose: as before, by the numbers of the four colors.
select pg_temp.pick(2, null);
insert into public.cheers (from_user_id, to_user_id, for_day, color) values (pg_temp.u(2), pg_temp.u(1), :'today', 1), (pg_temp.u(3), pg_temp.u(1), :'today', 3);
select pg_temp.assert((select bool_and(tint is null) from public.cheers) and public.play_cheers(:'device'), 'the cheers didn''t play');
select pg_temp.assert(pg_temp.drawn(:'device') = pg_temp.piece(:'device', array[1, 3], array['ff3296', 'ff9632', 'c8ff32', '32ffc8']) or pg_temp.drawn(:'device') = pg_temp.piece(:'device', array[3, 1], array['ff3296', 'ff9632', 'c8ff32', '32ffc8']), 'without a choice it is drawn differently');
-- One chose, and both have the same number: each in their own color.
delete from public.device_commands;
delete from public.cheers;
select pg_temp.pick(2, '3296ff');
insert into public.cheers (from_user_id, to_user_id, for_day, color, created_at) values (pg_temp.u(2), pg_temp.u(1), :'today', 1, now() - interval '2 minutes'), (pg_temp.u(3), pg_temp.u(1), :'today', 1, now() - interval '1 minute');
select pg_temp.assert(public.play_cheers(:'device'), 'the second cheers didn''t play');
select pg_temp.assert(pg_temp.drawn(:'device') = pg_temp.piece(:'device', array[0, 1], array['3296ff', 'ff9632', 'c8ff32', '32ffc8']), 'a chosen color isn''t on the board');
select pg_temp.assert(public.board_art_data_is_valid(pg_temp.drawn(:'device')), 'the board would refuse it');
select pg_temp.assert((select jsonb_object_agg(entry ->> 'user_id', entry ->> 'tint') from jsonb_array_elements(pg_temp.asks(1, 'get_cheers') -> 'received') entry)
  = jsonb_build_object(pg_temp.u(2), '3296ff', pg_temp.u(3), null), 'the app hears of another color of a cheer');

-- ---------------------------------------------------------------------------
-- The end
-- ---------------------------------------------------------------------------

delete from auth.users where id = pg_temp.u(2);
select pg_temp.assert((select count(*) = 0 from public.friend_colors), 'a deleted account leaves its color behind');
update public.community_settings set community_enabled = false where id;
select public.apply_community_switch();
select pg_temp.assert(not has_function_privilege('authenticated', 'public.set_my_color(text)', 'execute'), 'it is open while People is off');

rollback;
