-- F1, the simple community (20261222200000).
--
-- Fails if: a board that existed before is shown before its owner answers; an
-- answer reaches someone else's boards; a board added after "show" is not
-- shown, or one added after "hide" is; following needs a join step; Everyone
-- lists an empty or a long quiet board, or not the followed ones first and
-- once; someone I don't follow can see or follow my hidden board; someone I
-- follow can't; they keep it after I stop following or after a block; the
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
-- d answered "show", but the board has no lit day.
select pg_temp.assert(length(pg_temp.everyone('e')) = 2 and pg_temp.everyone('e') ~ '^[ab]+$', 'Everyone is not a and b: ' || pg_temp.everyone('e'));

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

update public.boards set last_activity_at = now() - interval '10 days' where id = :'b_board';
select pg_temp.assert(pg_temp.everyone('e') = 'aab', 'Everyone is not newest first: ' || pg_temp.everyone('e'));
select pg_temp.assert(pg_temp.ask('e', format('select public.follow_person(%L)', pg_temp.u('b')))::jsonb ->> 'status' = 'following',
  'following needs more than being signed in');
select pg_temp.assert(pg_temp.everyone('e') = 'baa', 'the followed board is not first, or listed twice: ' || pg_temp.everyone('e'));
select pg_temp.assert(pg_temp.ask('e', format('select count(*) from public.list_community_boards(now() + interval ''1 hour'', %L) where owner_user_id = %L',
  '00000000-0000-0000-0000-000000000000', pg_temp.u('b'))) = '0', 'a later page repeats a followed board');
update public.boards set last_activity_at = now() - interval '148 days' where id = :'b_board';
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
select pg_temp.ask('3', format('select public.block_user(%L)', pg_temp.u('4'))) \g /dev/null
select pg_temp.assert(pg_temp.ask('4', 'select count(*) from public.search_community_boards(''zoe'')') = '0', 'search found someone who blocked me');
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
  'select public.board_has_lit_day(gen_random_uuid())',
  'select public.community_follows_person(gen_random_uuid(), gen_random_uuid())'
]) call;

rollback;
