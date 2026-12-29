-- Follow one board or the whole person (20261231150000).
--
-- Fails if: a picked board brings other boards of that person along, now or
-- later; the whole person no longer gets later boards; switching between the
-- two loses or adds a board; asking for a hidden board answers differently from
-- one that doesn't exist, or changes what is followed; boards of somebody else
-- can be followed or ended through it; a block, a stop or a limit doesn't hold;
-- the lists don't say which it is; a client can reach a helper.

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
returns uuid language sql immutable as $$ select ('11200000-0000-4000-8000-00000000000' || p_letter)::uuid; $$;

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

create function pg_temp.pick(p_letter text, p_person text, variadic p_boards uuid[])
returns text language sql as $$
  select coalesce(nullif(pg_temp.ask(p_letter, format('select public.follow_boards(%L, %L::uuid[])->>''status''', pg_temp.u(p_person), p_boards)), ''), 'null');
$$;
-- The boards someone follows, "+" where they were picked.
create function pg_temp.follows(p_letter text)
returns text language sql as $$
  select coalesce(string_agg(devices.hardware_uid || case when follows.chosen then '+' else '' end, ' ' order by devices.hardware_uid), '')
  from public.board_follows follows join public.devices devices on devices.board_id = follows.board_id
  where follows.follower_user_id = pg_temp.u(p_letter);
$$;

insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't112-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['a', 'b', 'c', 'e', 'f']) letter;
update public.profiles set display_name = 'Person ' || upper(right(user_id::text, 1)) where user_id::text like '11200000%';

-- a has three boards, the third one hidden; b has one.
select pg_temp.board('a', 'AO_T112_01') as a1 \gset
select pg_temp.board('a', 'AO_T112_02') as a2 \gset
select pg_temp.board('a', 'AO_T112_03') as a3 \gset
select pg_temp.board('b', 'AO_T112_0B') as b1 \gset
select pg_temp.ask(letter, 'select public.set_my_boards_shown(true)') from unnest(array['a', 'b']) letter \g /dev/null
update public.boards set visibility = 'private' where id = :'a3';

-- One board.
select pg_temp.assert(pg_temp.pick('e', 'a', :'a1') = 'following' and pg_temp.follows('e') = 'AO_T112_01+', 'one board: ' || pg_temp.follows('e'));
select pg_temp.assert(pg_temp.ask('e', 'select bool_and(only_these) from public.list_following()') = 'true', 'the app is not told that a board was picked');
-- The page and Everyone say which one.
select pg_temp.assert(pg_temp.ask('e', format('select string_agg(is_following::text, '','' order by board_id = %L desc) from public.list_community_boards() where owner_user_id = %L', :'a1', pg_temp.u('a'))) = 'true,false',
  'Everyone doesn''t say which board is followed');

-- A hidden board and one that doesn't exist answer the same, and change nothing.
select pg_temp.assert(pg_temp.pick('e', 'a', :'a3') = 'unavailable' and pg_temp.pick('e', 'a', gen_random_uuid()) = 'unavailable', 'a hidden board answers differently from none');
select pg_temp.assert(pg_temp.pick('c', 'a', :'a3') = 'unavailable' and pg_temp.pick('c', 'a', gen_random_uuid()) = 'unavailable' and pg_temp.follows('c') = '',
  'a hidden board answers a stranger differently from none');
select pg_temp.assert(pg_temp.pick('e', 'a', :'a1', :'a3') = 'following' and pg_temp.follows('e') = 'AO_T112_01+', 'a hidden board was followed or ended another: ' || pg_temp.follows('e'));
-- Nor a board of somebody else, and theirs stays.
select pg_temp.assert(pg_temp.pick('e', 'a', :'b1') = 'unavailable' and pg_temp.follows('e') = 'AO_T112_01+', 'the board of somebody else came through this person');
select pg_temp.ask('e', format('select public.follow_person(%L)', pg_temp.u('b'))) \g /dev/null

-- Another, and only that one. The one from b is untouched.
select pg_temp.assert(pg_temp.pick('e', 'a', :'a1', :'a2') = 'following' and pg_temp.follows('e') = 'AO_T112_01+ AO_T112_02+ AO_T112_0B', 'two boards: ' || pg_temp.follows('e'));
select pg_temp.assert(pg_temp.pick('e', 'a', :'a2') = 'following' and pg_temp.follows('e') = 'AO_T112_02+ AO_T112_0B', 'only the other: ' || pg_temp.follows('e'));

-- What cheers, flashes and notices go by: only the board picked, for an app that names the person too.
select pg_temp.assert((select string_agg(devices.hardware_uid, ' ' order by devices.hardware_uid) from public.device_memberships viewers join public.devices devices on devices.id = viewers.device_id
    where viewers.user_id = pg_temp.u('e') and viewers.role = 'viewer' and viewers.status = 'approved') = 'AO_T112_02 AO_T112_0B',
  'a board that wasn''t picked is open to cheers and notices');

-- Later boards: shown now, or new. Only the whole person brings them along.
select pg_temp.ask('c', format('select public.follow_person(%L)', pg_temp.u('a'))) \g /dev/null
select pg_temp.assert(pg_temp.follows('c') = 'AO_T112_01 AO_T112_02', 'the whole person: ' || pg_temp.follows('c'));
update public.boards set visibility = 'public' where id = :'a3';
select pg_temp.board('a', 'AO_T112_04') as a4 \gset
select pg_temp.assert(pg_temp.follows('c') = 'AO_T112_01 AO_T112_02 AO_T112_03 AO_T112_04', 'a later board did not reach a follower of the person: ' || pg_temp.follows('c'));
select pg_temp.assert(pg_temp.follows('e') = 'AO_T112_02+ AO_T112_0B', 'a later board joined someone who picked theirs: ' || pg_temp.follows('e'));

-- Hidden and shown again, and one more: nothing comes back to who picked.
update public.boards set visibility = 'private' where id = :'a1';
update public.boards set visibility = 'public' where id = :'a1';
insert into public.boards (owner_user_id, visibility) values (pg_temp.u('a'), 'public') returning id as a5 \gset
select pg_temp.assert(pg_temp.follows('e') = 'AO_T112_02+ AO_T112_0B' and not exists (select 1 from public.board_follows where follower_user_id = pg_temp.u('e') and board_id = :'a5')
  and exists (select 1 from public.board_follows where follower_user_id = pg_temp.u('c') and board_id = :'a5'), 'a board left out came back, or the whole person misses one');
delete from public.boards where id = :'a5';
-- The owner sees who picked, and who follows everything.
select pg_temp.assert(pg_temp.ask('a', 'select string_agg(distinct right(follower_user_id::text, 1) || only_these::text, '','') from public.list_my_followers()') = 'cfalse,etrue',
  'the owner can''t tell who picked boards');

-- From picked to the whole person and back.
select pg_temp.assert(pg_temp.ask('e', format('select public.follow_person(%L)->>''status''', pg_temp.u('a'))) = 'following'
  and pg_temp.follows('e') = 'AO_T112_01 AO_T112_02 AO_T112_03 AO_T112_04 AO_T112_0B', 'back to the whole person: ' || pg_temp.follows('e'));
select pg_temp.assert(pg_temp.pick('e', 'a', :'a1', :'a2', :'a3', :'a4') = 'following' and pg_temp.follows('e') = 'AO_T112_01+ AO_T112_02+ AO_T112_03+ AO_T112_04+ AO_T112_0B',
  'all of today''s boards, without later ones: ' || pg_temp.follows('e'));

-- The flash of a board that stays is kept.
select pg_temp.ask('e', format('select public.set_follow_flash(%L, false)', :'a1')) \g /dev/null
select pg_temp.assert(pg_temp.pick('e', 'a', :'a1') = 'following' and not (select flash_enabled from public.board_follows where follower_user_id = pg_temp.u('e') and board_id = :'a1'),
  'a change of boards changed the flash');

-- a follows e: hidden boards are open to a, as with the whole person, and close again with the last one.
select pg_temp.board('e', 'AO_T112_0E') as e1 \gset
select pg_temp.assert((select visibility from public.boards where id = :'e1') = 'private', 'e has a hidden board');
select pg_temp.assert(pg_temp.ask('a', format('select public.follow_person(%L)->>''status''', pg_temp.u('e'))) = 'following' and pg_temp.follows('a') = 'AO_T112_0E',
  'someone I follow by one board can''t follow back');
-- Taking one away needs no turn of the daily limit; adding one does.
insert into public.community_settings (id) values (true) on conflict (id) do nothing;
select pg_temp.pick('e', 'a', :'a1', :'a2') \g /dev/null
update public.community_settings set follow_actions_per_day = 1;
select pg_temp.assert(pg_temp.pick('e', 'a', :'a2') = 'following' and pg_temp.pick('e', 'a', :'a1', :'a2') = 'rate_limited' and pg_temp.follows('e') = 'AO_T112_02+ AO_T112_0B',
  'the daily limit: ' || pg_temp.follows('e'));
update public.community_settings set follow_actions_per_day = 1000;
select pg_temp.assert(pg_temp.ask('e', format('select public.unfollow_person(%L)->>''status''', pg_temp.u('a'))) = 'ok' and pg_temp.follows('e') = 'AO_T112_0B' and pg_temp.follows('a') = '',
  'unfollowing left a board, or my hidden one open');
select pg_temp.assert(pg_temp.ask('e', format('select public.follow_person(%L)->>''status''', pg_temp.u('a'))) = 'following'
  and pg_temp.follows('e') = 'AO_T112_01 AO_T112_02 AO_T112_03 AO_T112_04 AO_T112_0B', 'an earlier choice came back with a new follow');

-- The one picked is gone: no longer followed.
select pg_temp.pick('e', 'a', :'a4') \g /dev/null
delete from public.boards where id = :'a4';
select pg_temp.assert(pg_temp.follows('e') = 'AO_T112_0B', 'a removed board is still followed');

-- By share code: that one board, never "all"; picking it changes nothing about it.
insert into public.board_follows (follower_user_id, board_id, source, flash_enabled) values (pg_temp.u('f'), :'b1', 'legacy', true);
select pg_temp.assert(pg_temp.ask('f', 'select only_these from public.list_following()') = 'true' and pg_temp.pick('f', 'b', :'b1') = 'following'
  and (select source from public.board_follows where follower_user_id = pg_temp.u('f')) = 'legacy', 'a follow by share code changed');

-- The owner removes one follower, or all of one board.
select pg_temp.pick('e', 'a', :'a1', :'a2') \g /dev/null
select pg_temp.ask('a', format('select public.remove_all_board_followers(%L)', (select id from public.devices where hardware_uid = 'AO_T112_01'))) \g /dev/null
select pg_temp.assert(pg_temp.follows('e') = 'AO_T112_02+ AO_T112_0B', 'removing all followers of one board: ' || pg_temp.follows('e'));
select pg_temp.ask('a', format('select public.remove_follower(%L)', pg_temp.u('e'))) \g /dev/null
select pg_temp.assert(pg_temp.follows('e') = 'AO_T112_0B', 'a removed follower keeps a picked board');

-- Blocked: nothing goes.
select pg_temp.pick('e', 'a', :'a1') \g /dev/null
select pg_temp.ask('a', format('select public.block_user(%L)', pg_temp.u('e'))) \g /dev/null
select pg_temp.assert(pg_temp.follows('e') = 'AO_T112_0B' and pg_temp.pick('e', 'a', :'a1') = 'unavailable', 'a block doesn''t hold for one board');

-- Where a follow comes from, and an empty place in the choice.
select pg_temp.assert(pg_temp.ask('f', 'select string_agg(distinct source, '','') from public.list_following()') = 'legacy'
  and pg_temp.ask('f', format('select public.follow_boards(%L, array[%L, null]::uuid[])->>''followed_boards''', pg_temp.u('b'), :'b1')) = '1'
  and pg_temp.ask('f', format('select public.follow_boards(%L, array[null]::uuid[])', pg_temp.u('b'))) = 'P0001', 'the source of a follow, or an empty place in the choice');
-- Too few or many, nobody, myself.
select pg_temp.assert(pg_temp.ask('e', format('select public.follow_boards(%L, ''{}'')', pg_temp.u('b'))) = 'P0001'
  and pg_temp.ask('e', format('select public.follow_boards(%L, null)', pg_temp.u('b'))) = 'P0001'
  and pg_temp.ask('e', format('select public.follow_boards(%L, array(select gen_random_uuid() from generate_series(1, 51)))', pg_temp.u('b'))) = 'P0001', 'the number of boards is not checked');
select pg_temp.assert(pg_temp.pick('b', 'b', :'b1') = 'unavailable' and pg_temp.pick('b', '9', :'b1') = 'unavailable', 'myself or nobody can be followed');

-- Who may call what.
select pg_temp.assert(not has_function_privilege('authenticated', 'public.community_follow(uuid, uuid[])', 'execute')
  and not has_function_privilege('anon', 'public.follow_boards(uuid, uuid[])', 'execute')
  and not has_function_privilege('anon', 'public.follow_person(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.list_following()', 'execute')
  and has_function_privilege('authenticated', 'public.follow_boards(uuid, uuid[])', 'execute')
  and has_function_privilege('authenticated', 'public.list_following()', 'execute'), 'the wrong people can call it');
update public.community_settings set community_enabled = false;
select pg_temp.assert(not has_function_privilege('authenticated', 'public.follow_boards(uuid, uuid[])', 'execute'), 'following stays open while People is off');

rollback;
