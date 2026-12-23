-- New follows flash from the start (20261223110000).
--
-- Fails if: a new follow starts with its flash off, or always with the same
-- animation; one person's boards start with different animations; the next
-- board of someone already followed ignores what the follower chose for them; a
-- follow that existed changes; following many people gives a board more flashes
-- than its daily limit, or one person's boards together more than 5; a share-code follow starts another way.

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

create function pg_temp.u(p_letter text)
returns uuid language sql immutable as $$ select ('92000000-0000-4000-8000-00000000000' || p_letter)::uuid; $$;

-- One text answer of a query, as this person.
create function pg_temp.ask(p_letter text, p_sql text)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.sign_in(pg_temp.u(p_letter));
  set local role authenticated;
  begin
    execute p_sql into result;
  exception when others then
    result := sqlstate;
  end;
  reset role;
  return result;
end;
$$;

create function pg_temp.board(p_letter text, p_uid text, p_lit boolean default true)
returns uuid language plpgsql as $$
declare
  board uuid;
begin
  perform public.register_factory_device(p_uid, p_uid || '-token');
  perform public.claim_device_for_user(pg_temp.u(p_letter), p_uid);
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.upload_device_runtime_snapshot(
    p_hardware_uid => p_uid, p_device_auth_token => p_uid || '-token', p_revision => 4,
    p_current_week_start => date_trunc('week', current_date)::date, p_today_row => 0,
    p_board_days => (
      select jsonb_agg(jsonb_build_array(p_lit and week = 1, false, false, false, false, false, false) order by week)
      from generate_series(1, 21) week
    ),
    p_settings => '{"name":"Habit","timezone":"Pacific/Chatham","weekly_target":3}'::jsonb,
    p_generated_at => now());
  reset role;
  select devices.board_id into board from public.devices devices where devices.hardware_uid = p_uid;
  return board;
end;
$$;


insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't92-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['a', 'b', 'c', 'd', 'e']) letter;
update public.profiles set display_name = 'Person ' || upper(right(user_id::text, 1))
where user_id in (select pg_temp.u(letter) from unnest(array['a', 'b', 'c', 'd', 'e']) letter);

select pg_temp.board('a', 'AO_T92_000A') as a_board \gset
select pg_temp.board('b', 'AO_T92_00B1') as b_first \gset
select pg_temp.board('b', 'AO_T92_00B2') as b_second \gset
select pg_temp.board('c', 'AO_T92_000C') as c_board \gset
select pg_temp.ask(letter, 'select public.set_my_boards_shown(true)') from unnest(array['a', 'b', 'c']) letter \g /dev/null

-- A follow that existed, with the flash off.
insert into public.board_follows (follower_user_id, board_id, source, flash_enabled)
values (pg_temp.u('d'), :'c_board', 'community', false);

-- One person with two boards: on, and both the same way.
select pg_temp.assert(pg_temp.ask('a', format('select public.follow_person(%L)->>''followed_boards''', pg_temp.u('b'))) = '2',
  'setup: the follow did not reach both boards');
select pg_temp.assert(
  (select bool_and(flash_enabled) and count(distinct flash_transition) = 1
     and bool_and(public.community_flash_transition_is_valid(flash_transition))
     and bool_and(flash_transition_speed = 'balanced' and flash_dwell_seconds = 15)
   from public.board_follows where follower_user_id = pg_temp.u('a')),
  'a new follow does not start with the flash on and one animation for the person');

-- What the board is sent is what the follow says.
select pg_temp.assert(
  (select count(*) from public.device_memberships viewers
   join public.devices devices on devices.id = viewers.device_id
   join public.board_follows follows on follows.board_id = devices.board_id and follows.follower_user_id = viewers.user_id
   where viewers.user_id = pg_temp.u('a') and viewers.role = 'viewer'
     and viewers.celebration_enabled and viewers.celebration_transition = follows.flash_transition) = 2,
  'the random animation did not reach the row the flash reads');

-- The animation differs between follows: 40 new ones are not all alike.
do $$
declare
  seen text[] := '{}';
begin
  for attempt in 1..40 loop
    delete from public.board_follows where follower_user_id = pg_temp.u('e');
    perform public.community_add_follows(pg_temp.u('e'), array(select id from public.boards where owner_user_id = pg_temp.u('c')), 'community');
    seen := seen || (select flash_transition from public.board_follows where follower_user_id = pg_temp.u('e'));
  end loop;
  perform pg_temp.assert((select count(distinct name) from unnest(seen) name) >= 4, 'new follows get the same animation: ' || array_to_string(seen, ','));
end;
$$;

-- The follower's own choice stays, and the person's next board takes it.
-- Off for one of two boards is enough, whichever is the newer.
select pg_temp.ask('a', format('select public.set_follow_flash(%L, true, ''matrix_rain'', ''slow'', 30)', :'b_first')) \g /dev/null
select pg_temp.ask('a', format('select public.set_follow_flash(%L, true, ''matrix_rain'', ''slow'', 30)', :'b_second')) \g /dev/null
update public.board_follows set flash_enabled = false, created_at = created_at - interval '1 minute'
where follower_user_id = pg_temp.u('a') and board_id = :'b_first';
select pg_temp.board('b', 'AO_T92_00B3') as b_third \gset
select pg_temp.assert(
  (select not flash_enabled and flash_transition = 'matrix_rain' and flash_transition_speed = 'slow' and flash_dwell_seconds = 30
   from public.board_follows where follower_user_id = pg_temp.u('a') and board_id = :'b_third'),
  'the next board of someone followed ignores what the follower chose');

-- Following again changes nothing on a follow that exists.
select pg_temp.ask('d', format('select public.follow_person(%L)', pg_temp.u('c'))) \g /dev/null
select pg_temp.assert(
  (select not flash_enabled and flash_transition = 'column_wipe' from public.board_follows
   where follower_user_id = pg_temp.u('d') and board_id = :'c_board'),
  'a follow that existed changed');

-- A share code, approved in the app: the same start.
insert into public.device_share_requests (device_id, share_code_id, requester_user_id)
select codes.device_id, codes.id, pg_temp.u('d')
from public.device_share_codes codes join public.devices devices on devices.id = codes.device_id
where devices.board_id = :'a_board'
returning id as request_id \gset
select pg_temp.ask('a', format('select (public.approve_device_view_request(%L)).status', :'request_id')) as approved \gset
select pg_temp.assert(:'approved' = 'approved' and (select flash_enabled and public.community_flash_transition_is_valid(flash_transition)
   from public.board_follows where follower_user_id = pg_temp.u('d') and board_id = :'a_board' and source = 'legacy'),
  'a share-code follow does not start with the flash on');

-- One person with two boards: 5 in a day together, not 5 from each, for a
-- community and for a share-code follower.
do $$
declare
  c_first uuid := (select board_id from public.devices where hardware_uid = 'AO_T92_000C');
  receiver uuid;
  source_uid text;
begin
  perform pg_temp.board('e', 'AO_T92_000E');
  perform pg_temp.board('d', 'AO_T92_000D');
  perform pg_temp.board('c', 'AO_T92_00C2');
  delete from public.board_follows where follower_user_id in (pg_temp.u('e'), pg_temp.u('d'));
  perform public.community_add_follows(pg_temp.u('e'), array(select id from public.boards where owner_user_id = pg_temp.u('c')), 'community');
  perform public.community_add_follows(pg_temp.u('d'), array(select id from public.boards where owner_user_id = pg_temp.u('c')), 'legacy');
  update public.devices set last_seen_at = now() where hardware_uid in ('AO_T92_000E', 'AO_T92_000D');
  for n in 1..4 loop
    foreach source_uid in array array['AO_T92_000C', 'AO_T92_00C2'] loop
      perform public.queue_friend_celebration_from_device(source_uid, source_uid || '-token', current_date,
        date_trunc('week', current_date)::date, 0, 5,
        (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)), 'classic', '{}'::jsonb, 'person-' || n);
    end loop;
  end loop;
  for receiver in select id from public.devices where hardware_uid in ('AO_T92_000E', 'AO_T92_000D') loop
    perform pg_temp.assert((select count(*) from public.device_commands where device_id = receiver and kind = 'play_friend_celebration') = 5,
      'one person with two boards does not reach a board exactly 5 times: '
        || (select count(*) from public.device_commands where device_id = receiver and kind = 'play_friend_celebration'));
  end loop;
end;
$$;

-- Many people followed, all flashing: the board still gets at most its daily number.
do $$
declare
  limit_per_day integer := (public.community_current_settings()).flash_max_per_recipient_per_day;
  receiver uuid := (select id from public.devices where hardware_uid = 'AO_T92_000A');
  person uuid;
  uid text;
begin
  update public.devices set last_seen_at = now() where id = receiver;
  for n in 1..limit_per_day + 5 loop
    person := ('92000000-0000-4000-9000-' || lpad(n::text, 12, '0'))::uuid;
    uid := 'AO_T92_M' || lpad(n::text, 3, '0');
    insert into auth.users (id, email, aud, role) values (person, 't92-m' || n || '@example.test', 'authenticated', 'authenticated');
    perform public.register_factory_device(uid, uid || '-token');
    perform public.claim_device_for_user(person, uid);
    perform public.community_add_follows(pg_temp.u('a'), array(select id from public.boards where owner_user_id = person), 'community');
    perform public.queue_friend_celebration_from_device(uid, uid || '-token', current_date,
      date_trunc('week', current_date)::date, 0, 5,
      (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)), 'classic', '{}'::jsonb, 'many');
  end loop;
  perform pg_temp.assert(
    (select count(*) from public.device_commands where device_id = receiver and kind = 'play_friend_celebration') = limit_per_day,
    'following many people passes the daily limit, or no flash arrived: '
      || (select count(*) from public.device_commands where device_id = receiver and kind = 'play_friend_celebration'));
end;
$$;

-- In quiet hours nobody's flash arrives, and trying an animation still plays.
update public.community_settings set flash_quiet_hours_enforced = true, flash_quiet_start = '00:00', flash_quiet_end = '23:59:59.999';
delete from public.device_commands commands using public.devices devices
where devices.id = commands.device_id and devices.hardware_uid = 'AO_T92_000A' and commands.kind = 'play_friend_celebration';
update public.devices set last_seen_at = now() where hardware_uid = 'AO_T92_000A';
select id as a_device from public.devices where hardware_uid = 'AO_T92_000A' \gset
select public.queue_friend_celebration_from_device('AO_T92_M001', 'AO_T92_M001-token', current_date,
  date_trunc('week', current_date)::date, 0, 5,
  (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)), 'classic', '{}'::jsonb, 'night') \g /dev/null
select pg_temp.assert((select count(*) from public.device_commands where device_id = :'a_device' and kind = 'play_friend_celebration') = 0,
  'a flash arrived in quiet hours');
select pg_temp.assert(pg_temp.ask('a', format('select (public.queue_device_command(%L, ''play_friend_celebration'', ''{"transition_style":"matrix_rain"}''::jsonb, ''t92-try'')).status', :'a_device')) = 'queued',
  'trying an animation does not work in quiet hours');

select pg_temp.assert(pg_temp.ask('a', 'select public.random_flash_transition(auth.uid())') = '42501', 'a client reached the helper');

-- Trying animations uses up none of the day's flashes (20261223130000): not the
-- board's 20, and not the 5 of the person whose board was on screen.
update public.community_settings set flash_quiet_hours_enforced = false;
delete from public.device_commands where kind = 'play_friend_celebration';
update public.devices set last_seen_at = now() where hardware_uid = 'AO_T92_000D';
select id as d_device from public.devices where hardware_uid = 'AO_T92_000D' \gset
select id as c_device from public.devices where hardware_uid = 'AO_T92_000C' \gset
select pg_temp.ask('d', format('select (public.queue_device_command(%L, ''play_friend_celebration'', ''{"transition_style":"matrix_rain","source_device_id":"%s"}''::jsonb, ''t92-try-%s'')).status', :'d_device', :'c_device', n))
from generate_series(1, 25) n \g /dev/null
select pg_temp.assert((select count(*) from public.device_commands where device_id = :'d_device' and kind = 'play_friend_celebration') = 25,
  'the 25 try-outs were not all recorded');
select public.queue_friend_celebration_from_device('AO_T92_000C', 'AO_T92_000C-token', current_date,
  date_trunc('week', current_date)::date, 0, 5,
  (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)), 'classic', '{}'::jsonb, 'after-tries') \g /dev/null
select pg_temp.assert(exists (select 1 from public.device_commands where device_id = :'d_device' and kind = 'play_friend_celebration'
  and request_key like 'friend-celebration:%'), 'after 25 try-outs a friend''s check-in no longer arrives');

rollback;
