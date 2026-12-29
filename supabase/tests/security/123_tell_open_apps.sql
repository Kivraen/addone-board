-- A check-in reaches the open apps of followers at once (20270111100000).
--
-- Fails if: a follower isn't told of a check-in or of one taken back; somebody who doesn't follow, or stopped, is
-- told; a change that no card shows is told; the message holds more than the board; a board gone wild
-- floods its followers; a problem with the messages loses the check-in; a person can listen to somebody else's
-- channel or send there; a cheer or a nudge isn't told to the one it is for.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.u(p_letter text)
returns uuid language sql immutable as $$ select ('12300000-0000-4000-8000-00000000000' || p_letter)::uuid; $$;

create function pg_temp.sign_in(p_letter text)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', pg_temp.u(p_letter)::text, true),
    set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claims', json_build_object('sub', pg_temp.u(p_letter), 'role', 'authenticated')::text, true);
$$;

create function pg_temp.report(p_revision integer, p_lit boolean, p_brightness integer default 50, p_name text default 'Read')
returns void language plpgsql as $$
begin
  perform public.upload_device_runtime_snapshot(
    p_hardware_uid => 'AO_T123_000A', p_device_auth_token => 'test-token-a', p_revision => p_revision,
    p_current_week_start => date_trunc('week', current_date)::date, p_today_row => 0,
    p_board_days => (
      select jsonb_agg(jsonb_build_array(p_lit and week = 1, false, false, false, false, false, false) order by week)
      from generate_series(1, 21) week
    ),
    p_settings => jsonb_build_object('name', p_name, 'timezone', 'UTC', 'weekly_target', 3, 'brightness', p_brightness),
    p_generated_at => now());
end;
$$;

-- Who was told what since the last look.
create function pg_temp.told()
returns text language plpgsql as $$
declare
  answer text;
begin
  select coalesce(string_agg(right(topic, 1) || ':' || event, ',' order by topic, event), '') into answer from realtime.messages;
  delete from realtime.messages;
  return answer;
end;
$$;

insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't123-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['a', 'b', 'c', 'd']) letter;
update public.profiles set display_name = 'Person' where user_id in (select pg_temp.u(letter) from unnest(array['a', 'b', 'c', 'd']) letter);

select public.register_factory_device('AO_T123_000A', 'test-token-a') \g /dev/null
select public.claim_device_for_user(pg_temp.u('a'), 'AO_T123_000A') \g /dev/null
select pg_temp.report(1, false) \g /dev/null
select board_id as a_board, id as a_device from public.devices where hardware_uid = 'AO_T123_000A' \gset
delete from realtime.messages;

-- Nobody follows.
select pg_temp.report(2, true) \g /dev/null
select pg_temp.assert(pg_temp.told() = '', 'a board without followers told somebody');
select pg_temp.report(3, false) \g /dev/null

select pg_temp.sign_in('a') \g /dev/null
select public.set_my_boards_shown(true) \g /dev/null
select pg_temp.sign_in(letter), public.follow_person(pg_temp.u('a')) from unnest(array['b', 'c']) letter \g /dev/null
select pg_temp.assert((select count(*) from public.device_memberships where device_id = :'a_device' and via_community) = 2, 'setup: the follows are missing');
delete from realtime.messages;

select pg_temp.report(4, true) \g /dev/null
select pg_temp.assert(
  (select bool_and(private and extension = 'broadcast' and topic like 'user:%' and payload - 'id' = jsonb_build_object('board', :'a_board')) from realtime.messages),
  'the message is public, or holds more than the board');
select pg_temp.assert(pg_temp.told() = 'b:board,c:board', 'the followers were not told of a check-in');

-- The same days again, and a change that no card shows.
select pg_temp.report(4, true) \g /dev/null
select pg_temp.report(5, true) \g /dev/null
select pg_temp.report(6, true, 80) \g /dev/null
select pg_temp.assert(pg_temp.told() = '', 'followers were told of something that is not on the card');

select pg_temp.report(6, false, 80) \g /dev/null
select pg_temp.assert(pg_temp.told() = 'b:board,c:board', 'the followers were not told of a day taken back under the same revision');
select pg_temp.report(7, false, 80, 'Write') \g /dev/null
select pg_temp.assert(pg_temp.told() = 'b:board,c:board', 'the followers were not told of a new name');

-- The board's next day, and the days a habit without a goal shows.
update public.device_runtime_snapshots set today_row = 1 where device_id = :'a_device' and revision = 7;
select pg_temp.assert(pg_temp.told() = 'b:board,c:board', 'the followers were not told of a new day');
update public.device_runtime_snapshots set day_log = jsonb_build_object('end', current_date, 'n', 168, 'bits', repeat('0', 42)) where device_id = :'a_device' and revision = 7;
select pg_temp.assert(pg_temp.told() = 'b:board,c:board', 'the followers were not told of the days of a habit without a goal');

select pg_temp.sign_in('c') \g /dev/null
select public.unfollow_person(pg_temp.u('a')) \g /dev/null
delete from realtime.messages;
select pg_temp.report(8, true, 80, 'Write') \g /dev/null
select pg_temp.assert(pg_temp.told() = 'b:board', 'somebody who stopped following was told');

-- A board gone wild.
select pg_temp.report(8 + round, round % 2 = 0, 80, 'Write') from generate_series(1, 40) round \g /dev/null
select pg_temp.assert((select count(*) from realtime.messages) between 10 and 20, 'a board gone wild floods its followers');
delete from realtime.messages;
update public.board_news set since = now() - interval '2 minutes';
select pg_temp.report(49, false, 80, 'Write') \g /dev/null
select pg_temp.assert(pg_temp.told() = 'b:board', 'a board stays silent after a wild minute');

-- Cheers and nudges.
insert into public.cheers (from_user_id, to_user_id, board_id, for_day, week_start, color)
values (pg_temp.u('b'), pg_temp.u('a'), :'a_board', current_date, date_trunc('week', current_date)::date, 0);
select pg_temp.assert(pg_temp.told() = 'a:cheer', 'a cheer was not told to the one it is for');
update public.cheers set seen = true where to_user_id = pg_temp.u('a');
select pg_temp.assert(pg_temp.told() = '', 'looking at a cheer told somebody');
update public.cheers set times = times + 3 where to_user_id = pg_temp.u('a');
select pg_temp.assert(pg_temp.told() = 'a:cheer', 'more cheers were not told');
insert into public.nudges (from_user_id, to_user_id, board_id, history_era, for_day, message, color)
values (pg_temp.u('b'), pg_temp.u('a'), :'a_board', 1, current_date, 'You can do it', 0);
select pg_temp.assert(pg_temp.told() = 'a:nudge', 'a nudge was not told to the one it is for');

-- Only my own channel, and only to listen.
create function pg_temp.hears(p_letter text, p_topic text)
returns bigint language plpgsql as $$
declare
  heard bigint;
begin
  perform pg_temp.sign_in(p_letter);
  perform set_config('realtime.topic', p_topic, true);
  set local role authenticated;
  select count(*) into heard from realtime.messages;
  reset role;
  return heard;
end;
$$;
select pg_temp.report(50, true, 80, 'Write') \g /dev/null
select pg_temp.assert(pg_temp.hears('b', 'user:' || pg_temp.u('b')) = 1, 'a person cannot listen to their own channel');
select pg_temp.assert(pg_temp.hears('d', 'user:' || pg_temp.u('b')) = 0, 'a person can listen to the channel of somebody else');
select pg_temp.assert(pg_temp.hears('d', 'user:') = 0, 'a channel without a person is open');
do $$
begin
  perform pg_temp.sign_in('b');
  perform set_config('realtime.topic', 'user:' || pg_temp.u('b'), true);
  set local role authenticated;
  begin
    insert into realtime.messages (topic, extension, event, payload) values ('user:' || pg_temp.u('b'), 'broadcast', 'board', '{}');
  exception when insufficient_privilege then
    reset role;
    return;
  end;
  reset role;
  raise exception 'SECURITY TEST FAILED: an app can send to a person''s channel';
end;
$$;
select pg_temp.assert(
  not has_function_privilege('authenticated', 'public.tell_open_app(uuid, text, jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.tell_open_app(uuid, text, jsonb)', 'execute')
  and not has_table_privilege('authenticated', 'public.board_news', 'select'),
  'an app can send messages itself, or read how often a board told');

-- The messages don't work: the check-in is saved all the same.
delete from realtime.messages;
update public.board_news set since = now() - interval '2 minutes';
create function public.t123_no_messages() returns trigger language plpgsql as $$ begin raise exception 'no messages today'; end; $$;
create trigger t123_no_messages before insert on realtime.messages for each row execute function public.t123_no_messages();
select pg_temp.report(51, false, 80, 'Write') \g /dev/null
select pg_temp.assert((select last_runtime_revision from public.devices where id = :'a_device') = 51, 'a problem with the messages lost the check-in');

rollback;
