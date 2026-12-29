-- A follow ends with the board it is for (20261231160000).
--
-- Fails if: somebody whose board row is deleted still sees the hidden board of a
-- person who followed only that board; or loses it while another board of theirs
-- is still followed; the board, or the account it belongs to, can't be deleted;
-- unfollowing or removing a follower ends more or less than before.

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
returns uuid language sql immutable as $$ select ('11400000-0000-4000-8000-00000000000' || p_letter)::uuid; $$;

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
select pg_temp.u(letter), 't114-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['a', 'b', 'c']) letter;
update public.profiles set display_name = 'Person ' || upper(right(user_id::text, 1)) where user_id::text like '11400000%';

-- a has a hidden board; b and c have two shown ones each.
select pg_temp.board('a', 'AO_T114_0A') as a1 \gset
select pg_temp.board('b', 'AO_T114_B1') as b1 \gset
select pg_temp.board('b', 'AO_T114_B2') as b2 \gset
select pg_temp.board('c', 'AO_T114_C1') as c1 \gset
select pg_temp.board('c', 'AO_T114_C2') as c2 \gset
select pg_temp.ask(letter, 'select public.set_my_boards_shown(true)') from unnest(array['a', 'b', 'c']) letter \g /dev/null
update public.boards set visibility = 'private' where id = :'a1';
select pg_temp.ask(letter, format('select public.follow_person(%L)', pg_temp.u('a'))) from unnest(array['b', 'c']) letter \g /dev/null
select pg_temp.assert(pg_temp.follows('b') = '' and pg_temp.follows('c') = '', 'a hidden board is seen by people that a doesn''t follow');

-- a picks one board of b, and both of c: they see the hidden board of a.
select pg_temp.assert(pg_temp.pick('a', 'b', :'b1') = 'following' and pg_temp.pick('a', 'c', :'c1', :'c2') = 'following', 'a can''t pick');
select pg_temp.ask(letter, format('select public.follow_person(%L)', pg_temp.u('a'))) from unnest(array['b', 'c']) letter \g /dev/null
select pg_temp.assert(pg_temp.follows('b') = 'AO_T114_0A' and pg_temp.follows('c') = 'AO_T114_0A', 'following doesn''t open the hidden board');

-- The rows go, as when a habit moves onto the board.
delete from public.boards where id in (:'b1', :'c1');
select pg_temp.assert(not exists (select 1 from public.boards where id in (:'b1', :'c1')), 'a followed board can''t be deleted');
select pg_temp.assert(pg_temp.follows('a') = 'AO_T114_C2+', 'the follows of a: ' || pg_temp.follows('a'));
select pg_temp.assert(pg_temp.follows('b') = '' and pg_temp.ask('b', 'select count(*)::text from public.list_following_boards()') = '0',
  'b still sees the hidden board of a, who no longer follows b');
select pg_temp.assert(pg_temp.follows('c') = 'AO_T114_0A', 'c lost a board although a still follows c');
select pg_temp.assert(not exists (
    select 1 from public.device_memberships memberships join public.devices devices on devices.id = memberships.device_id
    where devices.hardware_uid = 'AO_T114_0A' and memberships.user_id = pg_temp.u('b') and memberships.status = 'approved'
  ), 'b can still read the hidden board itself');

-- Unfollowing and removing end the same as before, on both sides.
select pg_temp.assert(pg_temp.ask('a', format('select public.unfollow_person(%L)->>''removed_boards''', pg_temp.u('c'))) = '1' and pg_temp.follows('a') = '' and pg_temp.follows('c') = '',
  'unfollowing: ' || pg_temp.follows('a') || '/' || pg_temp.follows('c'));
select pg_temp.ask('a', format('select public.follow_person(%L)', pg_temp.u('c'))) \g /dev/null
select pg_temp.ask('c', format('select public.follow_person(%L)', pg_temp.u('a'))) \g /dev/null
select pg_temp.assert(pg_temp.ask('c', format('select public.remove_follower(%L)->>''removed_boards''', pg_temp.u('a'))) = '1' and pg_temp.follows('a') = '' and pg_temp.follows('c') = '',
  'removing a follower: ' || pg_temp.follows('a') || '/' || pg_temp.follows('c'));

-- A whole account goes.
select pg_temp.ask('a', format('select public.follow_person(%L)', pg_temp.u('c'))) \g /dev/null
select pg_temp.ask('c', format('select public.follow_person(%L)', pg_temp.u('a'))) \g /dev/null
delete from public.boards where owner_user_id = pg_temp.u('c');
delete from auth.users where id = pg_temp.u('c');
select pg_temp.assert(pg_temp.follows('a') = '' and not exists (select 1 from public.board_follows where follower_user_id = pg_temp.u('c')), 'an account that is gone is still followed, or follows');

select pg_temp.assert(not has_function_privilege('authenticated', 'public.board_ends_its_follows()', 'execute')
  and has_function_privilege('authenticated', 'public.unfollow_person(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.unfollow_person(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.remove_follower(uuid)', 'execute'), 'the wrong people can call it');

rollback;
