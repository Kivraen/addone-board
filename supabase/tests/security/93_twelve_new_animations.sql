-- Twelve more friend animations (20261223120000).
--
-- Fails if: a new name is refused where a person chooses one; a board without
-- animation_caps is sent a new name, by the flash or by the try-out in the app;
-- a board with them gets another one than chosen; a new follow by the owner of
-- an older board starts with a new one; an unknown name is accepted.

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
returns uuid language sql immutable as $$ select ('93000000-0000-4000-8000-00000000000' || p_letter)::uuid; $$;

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

create function pg_temp.board(p_letter text, p_uid text, p_caps integer default null)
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
      select jsonb_agg(jsonb_build_array(week = 1, false, false, false, false, false, false) order by week)
      from generate_series(1, 21) week
    ),
    p_settings => '{"name":"Habit","timezone":"Pacific/Chatham","weekly_target":3}'::jsonb
      || case when p_caps is null then '{}'::jsonb else jsonb_build_object('animation_caps', p_caps) end,
    p_generated_at => now());
  reset role;
  select devices.board_id into board from public.devices devices where devices.hardware_uid = p_uid;
  return board;
end;
$$;



insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't93-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['a', 'b', 'c', 'd']) letter;
update public.profiles set display_name = 'Person ' || upper(right(user_id::text, 1))
where user_id in (select pg_temp.u(letter) from unnest(array['a', 'b', 'c', 'd']) letter);

-- a: a new and an old board. b: only a new one. c is followed; d has no board.
select pg_temp.board('a', 'AO_T93_0NEW', 1) as new_board \gset
select pg_temp.board('a', 'AO_T93_0OLD') as old_board \gset
select pg_temp.board('b', 'AO_T93_000B', 1) as b_board \gset
select pg_temp.board('c', 'AO_T93_000C') as c_board \gset
select id as new_device from public.devices where hardware_uid = 'AO_T93_0NEW' \gset
select id as old_device from public.devices where hardware_uid = 'AO_T93_0OLD' \gset
select pg_temp.ask('c', 'select public.set_my_boards_shown(true)') \g /dev/null
select pg_temp.ask('a', format('select public.follow_person(%L)', pg_temp.u('c'))) \g /dev/null

-- Every one of the twelve can be chosen, and reaches each board as it can play it.
create temp table new_names as
select unnest(array[
  'rearrange', 'plus_one', 'fireworks', 'heartbeat',
  'gravity', 'slot_machine', 'black_hole', 'water_drop',
  'equalizer', 'snake', 'shooting_stars', 'aurora'
]) as name;
do $$
declare
  animation text;
  c_board uuid := (select board_id from public.devices where hardware_uid = 'AO_T93_000C');
  answer text;
  got_new text;
  got_old text;
begin
  for animation in select name from new_names loop
    delete from public.device_commands commands using public.devices devices
    where devices.id = commands.device_id and devices.hardware_uid like 'AO_T93_0%' and commands.kind = 'play_friend_celebration';
    answer := pg_temp.ask('a', format('select public.set_follow_flash(%L, true, %L)', c_board, animation));
    perform pg_temp.assert(
      (select flash_transition from public.board_follows where follower_user_id = pg_temp.u('a') and board_id = c_board) = animation,
      animation || ' cannot be chosen: ' || answer);
    update public.devices set last_seen_at = now() where hardware_uid like 'AO_T93_%';
    perform public.queue_friend_celebration_from_device('AO_T93_000C', 'AO_T93_000C-token', current_date,
      date_trunc('week', current_date)::date, 0, 5,
      (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)), 'classic', '{}'::jsonb, animation);
    select payload ->> 'transition_style' into got_new from public.device_commands
    where device_id = (select id from public.devices where hardware_uid = 'AO_T93_0NEW') and kind = 'play_friend_celebration';
    select payload ->> 'transition_style' into got_old from public.device_commands
    where device_id = (select id from public.devices where hardware_uid = 'AO_T93_0OLD') and kind = 'play_friend_celebration';
    perform pg_temp.assert(got_new = animation, 'the board that can play ' || animation || ' was sent ' || coalesce(got_new, 'nothing'));
    perform pg_temp.assert(got_old is not null and not exists (select 1 from new_names where name = got_old)
      and public.community_flash_transition_is_valid(got_old), 'an older board was sent ' || coalesce(got_old, 'nothing') || ' for ' || animation);
  end loop;
end;
$$;

-- Trying one from the app.
select pg_temp.ask('a', format('select (public.queue_device_command(%L, ''play_friend_celebration'', ''{"transition_style":"aurora"}''::jsonb, ''t93-new'')).payload ->> ''transition_style''', :'new_device')) as try_new \gset
select pg_temp.ask('a', format('select (public.queue_device_command(%L, ''play_friend_celebration'', ''{"transition_style":"aurora"}''::jsonb, ''t93-old'')).payload ->> ''transition_style''', :'old_device')) as try_old \gset
select pg_temp.assert(:'try_new' = 'aurora' and :'try_old' = 'diagonal_wave', format('the try-out sent %s to the new and %s to the old board', :'try_new', :'try_old'));

select pg_temp.assert(pg_temp.ask('a', format('select public.set_follow_flash(%L, true, ''disco'')', :'c_board')) is not null
  and (select flash_transition from public.board_follows where follower_user_id = pg_temp.u('a') and board_id = :'c_board') <> 'disco',
  'an unknown animation was accepted');

-- Random starts.
do $$
declare
  a_new integer;
  b_new integer;
  d_new integer;
begin
  select count(*) filter (where public.random_flash_transition(pg_temp.u('a')) in (select name from new_names)),
         count(*) filter (where public.random_flash_transition(pg_temp.u('b')) in (select name from new_names)),
         count(*) filter (where public.random_flash_transition(pg_temp.u('d')) in (select name from new_names))
  into a_new, b_new, d_new
  from generate_series(1, 200);
  perform pg_temp.assert(a_new = 0 and d_new = 0, 'someone whose boards cannot all play it starts with a new animation');
  perform pg_temp.assert(b_new > 0, 'the owner of a new board never starts with a new animation');
end;
$$;

-- A share-code friend chooses through the older function.
insert into public.board_follows (follower_user_id, board_id, source, flash_enabled) values (pg_temp.u('b'), :'old_board', 'legacy', true);
select id as b_membership from public.device_memberships where device_id = :'old_device' and user_id = pg_temp.u('b') \gset
select pg_temp.assert(pg_temp.ask('b', format('select (public.set_shared_board_celebration_preferences(%L, %L, true, ''snake'')).celebration_transition', :'old_device', :'b_membership')) = 'snake',
  'a share-code friend cannot choose a new animation');

select pg_temp.assert(pg_temp.ask('a', 'select public.board_plays_new_animations(gen_random_uuid())') = '42501', 'a client reached the helper');

-- An erased or restored board counts its revisions from low again: the newest
-- record decides, not the highest number.
update public.device_runtime_snapshots set generated_at = now() - interval '1 day', created_at = now() - interval '1 day' where device_id = :'old_device';
select pg_temp.assert(not public.board_plays_new_animations(:'old_device'), 'an older board counts as one that can play them');
insert into public.device_runtime_snapshots
select (jsonb_populate_record(snapshots, jsonb_build_object('id', gen_random_uuid(), 'revision', 1, 'generated_at', now(), 'created_at', now(),
  'settings', snapshots.settings || '{"animation_caps":1}'))).*
from public.device_runtime_snapshots snapshots where device_id = :'old_device' and revision = 4;
select pg_temp.assert(public.board_plays_new_animations(:'old_device'), 'an updated board that was erased still counts as an older one');

rollback;
