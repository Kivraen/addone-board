-- F1, the simple community (20261222200000).
--
-- Fails if: a board that existed before is shown before its owner answers; an
-- answer reaches someone else's boards; a board added after "show" is not
-- shown, or one added after "hide" is; following needs a join step; Everyone
-- lists a long quiet board, or not the followed ones first and
-- once; someone I don't follow can see or follow my hidden board; someone I
-- follow can't; they keep it after I stop following (also when I still follow
-- another of their boards by share code) or after a block; they lose it when
-- only a share-code follow of mine ends; the
-- answers carry a device id or time zone; a client can write the answer
-- directly or reach a helper.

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
returns uuid language sql immutable as $$ select ('80000000-0000-4000-8000-00000000000' || p_letter)::uuid; $$;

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

-- What Everyone shows this person, as owner letters in order.
create function pg_temp.everyone(p_letter text)
returns text language sql as $$
  select pg_temp.ask(p_letter, 'select coalesce(string_agg(right(owner_user_id::text, 1), '''' order by n), '''')
    from public.list_community_boards() with ordinality as page(board_id, owner_user_id, handle, display_name, avatar_url, habit_name,
      weekly_target, palette_preset, palette_custom, board_days, current_week_start, today_row, last_activity_at, is_following,
      recipe_id, day_log, anchor_date, n)
    where owner_user_id::text like ''80000000%''');
$$;

create function pg_temp.follower_boards(p_letter text)
returns text language sql as $$
  select pg_temp.ask(p_letter, 'select coalesce(string_agg(right(owner_user_id::text, 1), '''' order by owner_user_id), '''')
    from public.list_follower_boards()');
$$;

insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't80-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['a', 'b', 'c', 'd', 'e', 'f', '1', '2', '3', '4']) letter;
update public.profiles set display_name = 'Person ' || upper(right(user_id::text, 1))
where user_id in (pg_temp.u('a'), pg_temp.u('b'), pg_temp.u('c'), pg_temp.u('d'), pg_temp.u('e'));

-- a, b, c have a board; d has an empty one; e and f have none.
select pg_temp.board('a', 'AO_T80_000A') as a_board \gset
select pg_temp.board('b', 'AO_T80_000B') as b_board \gset
select pg_temp.board('c', 'AO_T80_000C') as c_board \gset
select pg_temp.board('d', 'AO_T80_000D', false) as d_board \gset

-- ---------------------------------------------------------------------------
-- Nothing is shown before the answer
-- ---------------------------------------------------------------------------

select pg_temp.assert(pg_temp.everyone('e') = '', 'a board is shown before its owner answered');
select pg_temp.assert(pg_temp.ask('a', 'select public.get_my_board_choice()')::jsonb - 'first_board'
  = '{"answered":false,"shown":false,"boards":1,"needs_name":false}'::jsonb, 'the question is not open for an existing board');
select pg_temp.assert(pg_temp.ask('f', 'select public.get_my_board_choice()')::jsonb ->> 'needs_name' = 'true', 'a missing name is not noticed');
select pg_temp.assert(pg_temp.ask('e', format('select public.follow_person(%L)', pg_temp.u('a')))::jsonb ->> 'status' = 'unavailable',
  'a hidden board could be followed');

-- ---------------------------------------------------------------------------
-- The answer
-- ---------------------------------------------------------------------------

select pg_temp.ask(letter, 'select public.set_my_boards_shown(true)') from unnest(array['a', 'b', 'd']) letter \g /dev/null
select pg_temp.ask('c', 'select public.set_my_boards_shown(false)') \g /dev/null

select pg_temp.assert((select visibility from public.boards where id = :'a_board') = 'public', '"show" did not show the board');
select pg_temp.assert((select visibility from public.boards where id = :'c_board') = 'private', '"hide" showed a board');
select pg_temp.assert(pg_temp.ask('c', 'select public.get_my_board_choice()')::jsonb ->> 'answered' = 'true', '"hide" would be asked again');
select pg_temp.assert((select community_joined_at is null from public.profiles where user_id = pg_temp.u('c')), '"hide" joined the community');
-- d's board has no lit day yet; it is new, so it is there (more in 107).
select pg_temp.assert(length(pg_temp.everyone('e')) = 3 and pg_temp.everyone('e') ~ '^[abd]+$', 'Everyone is not a, b and d: ' || pg_temp.everyone('e'));
update public.boards set last_check_in_at = now() - interval '148 days' where id = :'d_board';

-- A name with hidden characters is refused, and nothing is shown.
select pg_temp.assert(pg_temp.ask('f', 'select public.set_my_boards_shown(true, E''Ann\u202E'')')::jsonb ->> 'status' = 'display_name_invalid',
  'a bad name was accepted');
select pg_temp.assert(not exists (select 1 from public.board_choices where user_id = pg_temp.u('f')), 'a refused answer was stored');

-- Boards added later follow the answer.
select pg_temp.board('a', 'AO_T80_001A') as a_second \gset
select pg_temp.board('c', 'AO_T80_001C') as c_second \gset
select pg_temp.assert((select visibility from public.boards where id = :'a_second') = 'public', 'a board added after "show" is hidden');
select pg_temp.assert((select visibility from public.boards where id = :'c_second') = 'private', 'a board added after "hide" is shown');

-- ---------------------------------------------------------------------------
-- Everyone: followed first, once; quiet boards leave
-- ---------------------------------------------------------------------------

update public.boards set last_check_in_at = now() - interval '10 days' where id = :'b_board';
select pg_temp.assert(pg_temp.everyone('e') = 'aab', 'Everyone is not newest first: ' || pg_temp.everyone('e'));
select pg_temp.assert(pg_temp.ask('e', format('select public.follow_person(%L)', pg_temp.u('b')))::jsonb ->> 'status' = 'following',
  'following needs more than being signed in');
select pg_temp.assert(pg_temp.everyone('e') = 'baa', 'the followed board is not first, or listed twice: ' || pg_temp.everyone('e'));
select pg_temp.assert(pg_temp.ask('e', format('select count(*) from public.list_community_boards(now() + interval ''1 hour'', %L) where owner_user_id = %L',
  '00000000-0000-0000-0000-000000000000', pg_temp.u('b'))) = '0', 'a later page repeats a followed board');
update public.boards set last_check_in_at = now() - interval '148 days' where id = :'b_board';
select pg_temp.assert(pg_temp.everyone('e') = 'aa', 'a board quiet for 21 weeks is listed: ' || pg_temp.everyone('e'));

-- ---------------------------------------------------------------------------
-- Whoever I follow sees my hidden boards, and nobody else
-- ---------------------------------------------------------------------------

select pg_temp.assert(pg_temp.follower_boards('a') = '', 'a hidden board is seen without a follow');
select pg_temp.assert(pg_temp.ask('c', format('select public.follow_person(%L)', pg_temp.u('a')))::jsonb ->> 'status' = 'following',
  'a person with a hidden board could not follow');
select pg_temp.assert(pg_temp.follower_boards('a') = 'cc', 'the followed person does not see the follower''s hidden boards: ' || pg_temp.follower_boards('a'));
select pg_temp.assert(pg_temp.follower_boards('b') = '', 'someone else sees the hidden boards: ' || pg_temp.follower_boards('b'));
select pg_temp.assert(pg_temp.everyone('b') !~ 'c', 'Everyone shows a hidden board');
select pg_temp.assert(pg_temp.ask('b', format('select public.follow_person(%L)', pg_temp.u('c')))::jsonb ->> 'status' = 'unavailable',
  'someone else followed the hidden board');
select pg_temp.assert(pg_temp.ask('a', 'select string_agg(rows::text, '''') from public.list_follower_boards() rows') !~ 'Chatham|AO_T80',
  'the followers'' boards carry a time zone or a device id');

select pg_temp.assert(pg_temp.ask('a', format('select public.follow_person(%L)', pg_temp.u('c')))::jsonb ->> 'status' = 'following',
  'following back a hidden board failed');
select pg_temp.assert(pg_temp.ask('a', 'select count(*) from public.list_following_boards()') = '2', 'the followed-back boards are not readable');

select pg_temp.ask('c', format('select public.unfollow_person(%L)', pg_temp.u('a'))) \g /dev/null
select pg_temp.assert(pg_temp.follower_boards('a') = '', 'the hidden boards stay visible after the unfollow');
select pg_temp.assert(pg_temp.ask('a', 'select count(*) from public.list_following_boards()') = '0', 'the follow back outlives the unfollow');

-- A shown board stays followed when its owner stops following back.
select pg_temp.ask('b', format('select public.follow_person(%L)', pg_temp.u('a'))) \g /dev/null
select pg_temp.ask('a', format('select public.follow_person(%L)', pg_temp.u('b'))) \g /dev/null
select pg_temp.ask('b', format('select public.unfollow_person(%L)', pg_temp.u('a'))) \g /dev/null
select pg_temp.assert(pg_temp.ask('a', 'select count(*) from public.list_following_boards()') = '1', 'an unfollow ended the follow of a shown board');

-- A block ends it both ways.
select pg_temp.ask('c', format('select public.follow_person(%L)', pg_temp.u('a'))) \g /dev/null
select pg_temp.ask('c', format('select public.block_user(%L)', pg_temp.u('a'))) \g /dev/null
select pg_temp.assert(pg_temp.follower_boards('a') = '', 'a blocked person still sees the hidden boards');

-- ---------------------------------------------------------------------------
-- The same when a share-code follow stays, or the board is on 'by_request'
-- (20261223150000). 6 has the hidden boards, 7 and 8 the shown ones.
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't80-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['6', '7', '8']) letter;
update public.profiles set display_name = 'Friend ' || right(user_id::text, 1)
where user_id in (pg_temp.u('6'), pg_temp.u('7'), pg_temp.u('8'));
select pg_temp.board('6', 'AO_T80_0061') as h6_private \gset
select pg_temp.board('6', 'AO_T80_0062') as h6_request \gset
select pg_temp.board('7', 'AO_T80_0071') as h7_code \gset
select pg_temp.board('7', 'AO_T80_0072') as h7_people \gset
select pg_temp.board('8', 'AO_T80_0081') as h8_board \gset
select pg_temp.ask(letter, 'select public.set_my_boards_shown(true)') from unnest(array['7', '8']) letter \g /dev/null
select pg_temp.ask('6', 'select public.set_my_boards_shown(false)') \g /dev/null
update public.boards set visibility = 'by_request' where id = :'h6_request';

create function pg_temp.follow_rows(p_follower text, p_owner text)
returns text language sql as $$
  select coalesce(string_agg(boards.visibility || ' ' || follows.source, ',' order by boards.visibility::text, follows.source), '')
  from public.board_follows follows join public.boards boards on boards.id = follows.board_id
  where follows.follower_user_id = pg_temp.u(p_follower) and boards.owner_user_id = pg_temp.u(p_owner);
$$;

select pg_temp.ask('6', format('select public.follow_person(%L)', pg_temp.u(letter))) from unnest(array['7', '8']) letter \g /dev/null
select pg_temp.ask(letter, format('select public.follow_person(%L)', pg_temp.u('6'))) from unnest(array['7', '8']) letter \g /dev/null
select pg_temp.assert(pg_temp.follow_rows(letter, '6') = 'by_request community,private community',
  'the followed person does not have both hidden boards: ' || pg_temp.follow_rows(letter, '6')) from unnest(array['7', '8']) letter;

-- 6 unfollows 8: the board on 'by_request' leaves too, not only the private one.
select pg_temp.ask('6', format('select public.unfollow_person(%L)', pg_temp.u('8'))) \g /dev/null
select pg_temp.assert(pg_temp.follow_rows('8', '6') = '', 'a hidden board outlives the unfollow: ' || pg_temp.follow_rows('8', '6'));

-- 6 follows one board of 7 by share code, the other through People. That one ends.
update public.board_follows set source = 'legacy' where follower_user_id = pg_temp.u('6') and board_id = :'h7_code';
select pg_temp.assert(pg_temp.follow_rows('7', '6') <> '', 'the hidden boards left while a follow through People was there');
delete from public.board_follows where follower_user_id = pg_temp.u('6') and board_id = :'h7_people';
select pg_temp.assert(pg_temp.follow_rows('7', '6') = '', 'a share-code follow keeps the hidden boards open: ' || pg_temp.follow_rows('7', '6'));
select pg_temp.assert(pg_temp.follower_boards('7') = '' and pg_temp.ask('7', 'select count(*) from public.list_following_boards()') = '0',
  'the hidden boards are still readable next to a share-code follow');
select pg_temp.assert(pg_temp.follow_rows('6', '7') = 'public legacy', 'the share-code follow itself ended');

-- The end of a share-code follow closes nothing (20261223160000): 9 follows
-- both boards of 0 by share code only, 0 followed 9's board while it was shown.
insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't80-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['9', '0']) letter;
update public.profiles set display_name = 'Friend ' || right(user_id::text, 1) where user_id in (pg_temp.u('9'), pg_temp.u('0'));
select pg_temp.board('9', 'AO_T80_0091') as i9_board \gset
select pg_temp.board('0', 'AO_T80_0101') as i0_first \gset
select pg_temp.board('0', 'AO_T80_0102') as i0_second \gset
select pg_temp.ask(letter, 'select public.set_my_boards_shown(true)') from unnest(array['9', '0']) letter \g /dev/null
select pg_temp.ask('0', format('select public.follow_person(%L)', pg_temp.u('9'))) \g /dev/null
select pg_temp.ask('9', 'select public.set_my_boards_shown(false)') \g /dev/null
insert into public.board_follows (follower_user_id, board_id, source)
values (pg_temp.u('9'), :'i0_first', 'legacy'), (pg_temp.u('9'), :'i0_second', 'legacy');
select pg_temp.assert(pg_temp.follow_rows('0', '9') = 'private community', 'hiding a board dropped its follower: ' || pg_temp.follow_rows('0', '9'));

create function pg_temp.leave(p_letter text, p_board uuid)
returns text language sql as $$
  select pg_temp.ask(p_letter, format('select status from public.leave_shared_board(%L, %L)', memberships.device_id, memberships.id))
  from public.device_memberships memberships join public.devices devices on devices.id = memberships.device_id
  where devices.board_id = p_board and memberships.user_id = pg_temp.u(p_letter);
$$;
select pg_temp.leave('9', :'i0_first') \g /dev/null
select pg_temp.assert(pg_temp.follow_rows('9', '0') = 'public legacy', 'leaving one shared board did not end that follow: ' || pg_temp.follow_rows('9', '0'));
select pg_temp.assert(pg_temp.follow_rows('0', '9') = 'private community', 'one of two share-code follows ended and took a follower off a hidden board');
select pg_temp.leave('9', :'i0_second') \g /dev/null
select pg_temp.assert(pg_temp.follow_rows('9', '0') = '', 'leaving the last shared board did not end that follow');
select pg_temp.assert(pg_temp.follow_rows('0', '9') = 'private community', 'a single share-code follow ended and took a follower off a hidden board');

-- A follow through People that becomes a share-code follow has ended as such.
select pg_temp.ask('9', format('select public.follow_person(%L)', pg_temp.u('0'))) \g /dev/null
select pg_temp.assert(pg_temp.follow_rows('9', '0') = 'public community,public community', 'the follow through People is missing');
update public.board_follows set source = 'legacy' where follower_user_id = pg_temp.u('9') and board_id = :'i0_first';
select pg_temp.assert(pg_temp.follow_rows('0', '9') = 'private community', 'a hidden board closed while a follow through People was there');
update public.board_follows set source = 'legacy' where follower_user_id = pg_temp.u('9') and board_id = :'i0_second';
select pg_temp.assert(pg_temp.follow_rows('0', '9') = '', 'a hidden board stays open after the last follow through People became a share-code follow');

-- ---------------------------------------------------------------------------
-- Friends by share code: as before, and nothing more opens
-- ---------------------------------------------------------------------------

select pg_temp.board('1', 'AO_T80_0001') as g1_board \gset
select pg_temp.board('2', 'AO_T80_0002') as g2_board \gset
insert into public.board_follows (follower_user_id, board_id, source, flash_enabled)
values (pg_temp.u('2'), :'g1_board', 'legacy', true);
select pg_temp.assert(pg_temp.ask('2', 'select string_agg(board_id::text, '','') from public.list_following()') = :'g1_board',
  'the code friend lost the board');
select pg_temp.assert(pg_temp.ask('1', 'select count(*) from public.list_following()') = '0'
  and pg_temp.follower_boards('1') = ''
  and pg_temp.ask('1', format('select public.follow_person(%L)', pg_temp.u('2'))) like '%unavailable%',
  'a share-code follow opened a hidden board');

-- A friend who has not answered has a page: without a hidden board on it.
update public.profiles set username = 'person_one' where user_id = pg_temp.u('1');
select pg_temp.assert(pg_temp.ask('2', 'select public.get_community_person(''person_one'')->>''relation''') = 'following'
  and pg_temp.ask('2', 'select jsonb_array_length(public.get_community_person(''person_one'')->''public_boards'')') = '0',
  'the page of a code friend is missing or shows a hidden board');
select pg_temp.assert(pg_temp.ask('3', 'select public.get_community_person(''person_one'')') is null,
  'a stranger opened the page of someone who has not answered');

-- Friends both ways: a board I follow is under Followers too.
insert into public.board_follows (follower_user_id, board_id, source)
values (pg_temp.u('1'), :'g2_board', 'legacy');
select pg_temp.assert(pg_temp.follower_boards('1') = '2', 'a friend''s board I follow is missing under Followers');
delete from public.board_follows where follower_user_id = pg_temp.u('1');

-- Shown: then an old follower's board is like any other.
update public.boards set visibility = 'public' where id = :'g2_board';
select pg_temp.assert(pg_temp.follower_boards('1') = '2', 'a shown board of an old follower is missing');

-- ---------------------------------------------------------------------------
-- A board added or shown later reaches the people who follow me
-- ---------------------------------------------------------------------------

update public.profiles set display_name = 'Zoë Quill' where user_id = pg_temp.u('3');
update public.profiles set display_name = 'Person Four' where user_id = pg_temp.u('4');
select pg_temp.board('3', 'AO_T80_0003') as g3_board \gset
select pg_temp.board('4', 'AO_T80_0004') as g4_board \gset
select pg_temp.ask('3', 'select public.set_my_boards_shown(true)') \g /dev/null
select pg_temp.ask('4', format('select public.follow_person(%L)', pg_temp.u('3'))) \g /dev/null
select pg_temp.board('3', 'AO_T80_0005') as g5_board \gset
select pg_temp.assert(pg_temp.ask('4', 'select count(*) from public.list_following_boards()') = '2',
  'a board added later did not reach a follower');

-- ---------------------------------------------------------------------------
-- Search: shown boards by name or habit, also empty ones; never a hidden one
-- ---------------------------------------------------------------------------

select pg_temp.board('3', 'AO_T80_0007', false) as g7_board \gset
select pg_temp.assert(pg_temp.ask('4', 'select count(*) from public.search_community_boards(''zoe q'')') = '3',
  'search by name misses a shown board');
select pg_temp.assert(pg_temp.ask('4', 'select bool_and(is_following) from public.search_community_boards(''QUILL'')') = 'true',
  'search does not say whom I follow');
select pg_temp.assert(pg_temp.ask('4', format('select count(*) from public.search_community_boards(''habit'') where board_id = %L', :'g3_board')) = '1',
  'search by habit misses a shown board');
select pg_temp.assert(pg_temp.ask('3', 'select count(*) from public.search_community_boards(''person four'')') = '0'
  and pg_temp.ask('3', 'select count(*) from public.search_community_boards(''habit'') where owner_user_id::text like ''%4''') = '0',
  'search found a hidden board');
select pg_temp.assert(pg_temp.ask('4', 'select count(*) from public.search_community_boards(''%'')') = '0'
  and pg_temp.ask('4', 'select count(*) from public.search_community_boards(''__'')') = '0', 'search reads wildcards');
-- By @username: from its start, with or without the @, and with the @ nothing else.
select username as g3_name, left(username, 5) as g3_start, substr(username, 2) as g3_middle from public.profiles where user_id = pg_temp.u('3') \gset
update public.profiles set username = 'person_four' where user_id = pg_temp.u('4');
select username as g4_name from public.profiles where user_id = pg_temp.u('4') \gset
select pg_temp.assert(pg_temp.ask('4', format('select count(*) from public.search_community_boards(%L) where owner_user_id = %L', '@' || upper(:'g3_name'), pg_temp.u('3'))) = '3'
  and pg_temp.ask('4', format('select count(*) from public.search_community_boards(%L) where owner_user_id = %L', :'g3_name', pg_temp.u('3'))) = '3',
  'search by username misses a shown board');
select pg_temp.assert(pg_temp.ask('4', format('select count(*) from public.search_community_boards(%L) where owner_user_id = %L', '@' || :'g3_start', pg_temp.u('3'))) = '3',
  'search by the start of a username misses a shown board');
select pg_temp.assert(pg_temp.ask('4', format('select count(*) from public.search_community_boards(%L)', '@' || :'g3_middle')) = '0', 'search reads the middle of a username');
select pg_temp.assert(pg_temp.ask('4', 'select count(*) from public.search_community_boards(''@zoe'')') = '0'
  and pg_temp.ask('4', 'select count(*) from public.search_community_boards(''@habit'')') = '0', '@ also finds names or habits');
select pg_temp.assert(pg_temp.ask('3', format('select count(*) from public.search_community_boards(%L)', '@' || :'g4_name')) = '0', 'search by username found a hidden board');
select pg_temp.assert(pg_temp.ask('4', 'select count(*) from public.search_community_boards(''@'')') = '0'
  and pg_temp.ask('4', 'select count(*) from public.search_community_boards(''@%%'')') = '0', 'search by username reads wildcards');
select pg_temp.ask('3', format('select public.block_user(%L)', pg_temp.u('4'))) \g /dev/null
select pg_temp.assert(pg_temp.ask('4', 'select count(*) from public.search_community_boards(''zoe'')') = '0', 'search found someone who blocked me');
select pg_temp.assert(pg_temp.ask('4', format('select count(*) from public.search_community_boards(%L)', '@' || :'g3_name')) = '0', 'search by username found someone who blocked me');
select pg_temp.ask('3', format('select public.unblock_user(%L)', pg_temp.u('4'))) \g /dev/null

-- A hidden board added later doesn't reach a follower.
select pg_temp.ask('3', 'select public.set_my_boards_shown(false)') \g /dev/null
update public.boards set visibility = 'public' where id = :'g3_board';
select pg_temp.ask('4', format('select public.follow_person(%L)', pg_temp.u('3'))) \g /dev/null
select pg_temp.board('3', 'AO_T80_0006') as g6_board \gset
select pg_temp.assert(pg_temp.ask('4', 'select string_agg(board_id::text, '','') from public.list_following_boards()') = :'g3_board',
  'a hidden board reached a follower');

-- A follower's name is checked; a removed board is hidden with the others.
update public.profiles set display_name = 'AddOne Support' where user_id = pg_temp.u('e');
select pg_temp.assert(pg_temp.ask('e', format('select public.follow_person(%L)->>''status''', pg_temp.u('3'))) = 'name_not_allowed',
  'someone follows as AddOne Support');
update public.boards set visibility = 'public', archived_at = now() where id = :'g5_board';
select pg_temp.ask('3', 'select public.set_my_boards_shown(false)') \g /dev/null
select pg_temp.assert((select visibility from public.boards where id = :'g5_board') = 'private', 'a removed board stays shown after hide');
select pg_temp.assert(pg_temp.ask('4', 'select count(*) from public.search_community(''zoë'')') = '0', 'someone who hid their boards is still found');

-- A username or name that can't be shown doesn't block the answer.
update public.profiles set username = 'admin', display_name = 'AddOne User' where user_id = pg_temp.u('f');
select pg_temp.assert(pg_temp.ask('f', 'select public.get_my_board_choice()->>''needs_name''') = 'true', 'the name is not asked for');
select pg_temp.assert(pg_temp.ask('f', 'select public.set_my_boards_shown(true, ''Person F'')->>''status''') = 'ok',
  'a reserved username blocks the answer');

-- A card carries the goal the board reports, not the default one of its era.
select pg_temp.assert(
  (select weekly_target from public.community_board_card_rows(array[:'g4_board'::uuid])) = 3,
  'a card shows another goal than the board');

-- ---------------------------------------------------------------------------
-- No way around the functions
-- ---------------------------------------------------------------------------

select pg_temp.assert(pg_temp.ask('a', call) = '42501', 'a client reached: ' || call)
from unnest(array[
  'insert into public.board_choices (user_id, shown) values (auth.uid(), true)',
  'select count(*) from public.board_choices',
  'select public.board_has_reported(gen_random_uuid())',
  'select public.board_newest_lit_day(gen_random_uuid())',
  'select public.community_follows_person(gen_random_uuid(), gen_random_uuid())'
]) call;

rollback;
