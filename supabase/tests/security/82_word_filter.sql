-- F2, the word filter (20261222201000).
--
-- Fails if: a listed word gets through in a name, a handle or a shown habit
-- name, also when it is disguised; an ordinary name or habit is caught; a
-- habit with a listed word can be searched for, or its owner's own name for it
-- changes; a client can read the list or ask the filter.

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
returns uuid language sql immutable as $$ select ('82000000-0000-4000-8000-00000000000' || p_letter)::uuid; $$;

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


-- ---------------------------------------------------------------------------
-- What it catches, and what it leaves alone
-- ---------------------------------------------------------------------------

select pg_temp.assert(not public.community_text_allowed(phrase), 'let through: ' || phrase)
from unnest(array[
  'fuck', 'Fuck this', 'FUCKING run', 'fuuuuck', 'f u c k', 'f.u.c.k', 'f*ck', 'fuck_you', 'fuckyou99', 'SH1T', '$hit', 'shit!', 'shits',
  'Bítch', 'сука', 'Хуй', 'No porn', 'n1gger', 'p0rn', 'Kill yourself', 'пизда', 'whóre', 'c u n t'
]) phrase;

select pg_temp.assert(public.community_text_allowed(phrase), 'caught: ' || phrase)
from unnest(array[
  'Scunthorpe', 'Dick Smith', 'Cockburn', 'Pornthip', 'Kike', 'Matsushita', 'Shiitake soup', 'Cassandra', 'Assess', 'Essex', 'Niger',
  'Run 455 m', 'No sugar', 'Kick ass', 'Read a b c', 'Grapes', 'Drapery', 'Therapist', 'Practise Japanese', 'Wake up at 5!', 'Gym', 'Оксана',
  'Meditation', 'Не курить', 'Пить воду', 'Скука', '読書', 'Mississippi', '100', '', 'Habit', 'Vitamin D', 'Put away phone', 'Computation'
]) phrase;
select pg_temp.assert(public.community_text_allowed(null), 'no text is caught');

do $$
begin
  insert into public.community_blocked_words (term) values ('123');
  raise exception 'SECURITY TEST FAILED: a term without letters is accepted';
exception when check_violation then null;
end;
$$;

-- ---------------------------------------------------------------------------
-- Names
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't82-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['a', 'b', 'c']) letter;
update public.profiles set display_name = 'Ann' where user_id = pg_temp.u('a');
update public.profiles set display_name = 'Bob' where user_id = pg_temp.u('b');
update public.profiles set display_name = 'Sh1t' where user_id = pg_temp.u('c');

select pg_temp.board('a', 'AO_T82_000A') as a_board \gset
select pg_temp.board('c', 'AO_T82_000C') as c_board \gset
select pg_temp.assert(pg_temp.ask('c', 'select public.set_my_boards_shown(true)') like '%display_name_unavailable%', 'a board is shown under a listed name');
select pg_temp.assert(pg_temp.ask('c', 'select public.get_my_board_choice() ->> ''needs_name''') = 'true', 'the question does not ask for another name');
select pg_temp.ask('a', 'select public.set_my_boards_shown(true)') \g /dev/null
select pg_temp.assert(pg_temp.ask('c', format('select public.follow_person(%L)', pg_temp.u('a'))) like '%name_not_allowed%', 'a listed name can follow');
select pg_temp.assert(public.community_handle_problem(pg_temp.u('b'), 'fuck_you') = 'unavailable', 'a listed handle is available');

-- ---------------------------------------------------------------------------
-- Habits
-- ---------------------------------------------------------------------------

create function pg_temp.habit(p_letter text, p_query text)
returns text language sql as $$
  select pg_temp.ask(p_letter, format('select coalesce(string_agg(habit_name, '',''), '''') from public.search_community_boards(%L)', p_query));
$$;

update public.board_habit_eras set habit_name = 'Morning run' where board_id = :'a_board';
select pg_temp.assert(pg_temp.habit('b', 'morning') = 'Morning run', 'an ordinary habit is not found');

update public.board_habit_eras set habit_name = 'Fucking run' where board_id = :'a_board';
select pg_temp.assert(pg_temp.habit('b', 'ann') = 'Habit', 'the habit name is shown: ' || pg_temp.habit('b', 'ann'));
select pg_temp.assert(pg_temp.habit('b', 'fucking') = '', 'the habit is found by its listed word');
select pg_temp.assert(pg_temp.ask('b', format('select habit_name from public.list_community_boards() where owner_user_id = %L', pg_temp.u('a'))) = 'Habit',
  'Everyone shows the habit name');
select pg_temp.assert((select habit_name from public.board_habit_eras where board_id = :'a_board') = 'Fucking run', 'the owner''s own name for it changed');

-- A name from before a word was listed is up for review.
select pg_temp.assert(not exists (select 1 from public.community_names_to_review()), 'an allowed name is up for review');
insert into public.community_blocked_words (term) values ('ann');
select pg_temp.assert((select count(*) from public.community_names_to_review() where user_id = pg_temp.u('a')) = 1, 'a name is not up for review');

-- ---------------------------------------------------------------------------
-- No client reaches it
-- ---------------------------------------------------------------------------

select pg_temp.assert(pg_temp.ask('b', 'select count(*) from public.community_blocked_words') = '42501', 'a client reads the list');
select pg_temp.assert(pg_temp.ask('b', 'select public.community_text_allowed(''x'')') = '42501', 'a client asks the filter');
select pg_temp.assert(pg_temp.ask('b', 'select count(*) from public.community_names_to_review()') = '42501', 'a client reads the review');

rollback;
