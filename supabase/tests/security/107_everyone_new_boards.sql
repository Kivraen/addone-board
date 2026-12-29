-- Everyone shows new boards and puts the latest check-in first (20261230110000).
--
-- Fails if: a new board without a lit day is missing, or one that never
-- reported is listed; a report without a check-in moves a board up; a check-in
-- doesn't, or a day taken back still counts; a board stays past 21 weeks
-- without a check-in while it reports; a board that is being restored moves;
-- a habit started anew keeps the old place; "new" lasts longer than 7 days or
-- is missing from the search; signed-out callers can read either list.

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
returns uuid language sql immutable as $$ select ('10700000-0000-4000-8000-00000000000' || p_letter)::uuid; $$;

-- The board reports. p_lit: days before Monday of this week that are lit.
create function pg_temp.report(p_uid text, p_revision integer, p_lit integer[])
returns void language plpgsql as $$
begin
  -- now() stands still in a test: the last report was a while ago.
  update public.devices set last_snapshot_at = now() - interval '3 hours' where hardware_uid = p_uid;
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.upload_device_runtime_snapshot(
    p_hardware_uid => p_uid, p_device_auth_token => p_uid || '-token', p_revision => p_revision,
    p_current_week_start => date_trunc('week', current_date)::date, p_today_row => 0,
    p_board_days => (
      select jsonb_agg((select jsonb_agg((week * 7 - day) = any(p_lit) order by day) from generate_series(0, 6) day) order by week)
      from generate_series(0, 20) week
    ),
    p_settings => '{"name":"Habit107","timezone":"UTC","weekly_target":3}'::jsonb,
    p_generated_at => now());
  reset role;
end;
$$;

-- The owners' letters, in the order Everyone has them; a new board as a capital.
create function pg_temp.everyone(p_search boolean default false)
returns text language plpgsql as $$
declare
  answer text;
begin
  perform pg_temp.sign_in(pg_temp.u('e'));
  set local role authenticated;
  if p_search then
    select string_agg(case when is_new then upper(right(owner_user_id::text, 1)) else right(owner_user_id::text, 1) end, '' order by owner_user_id)
    into answer from public.search_community_boards('Habit107');
  else
    select string_agg(case when is_new then upper(right(owner_user_id::text, 1)) else right(owner_user_id::text, 1) end, '' order by last_activity_at desc, board_id desc)
    into answer from public.list_community_boards() where owner_user_id::text like '10700000%';
  end if;
  reset role;
  return coalesce(answer, '');
end;
$$;

create function pg_temp.checked_in(p_letter text)
returns timestamptz language sql as $$
  select last_check_in_at from public.boards where owner_user_id = pg_temp.u(p_letter);
$$;

insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't107-' || letter || '@example.test', 'authenticated', 'authenticated' from unnest(array['a', 'b', 'c', 'e']) letter;
update public.profiles set display_name = 'Person ' || right(user_id::text, 1) where user_id::text like '10700000%';
select public.register_factory_device('AO_T107_' || letter, 'AO_T107_' || letter || '-token') from unnest(array['a', 'b', 'c']) letter \g /dev/null
select public.claim_device_for_user(pg_temp.u(letter), 'AO_T107_' || letter) from unnest(array['a', 'b', 'c']) letter \g /dev/null
create function pg_temp.show(p_letter text) returns void language plpgsql as $$
begin
  perform pg_temp.sign_in(pg_temp.u(p_letter));
  set local role authenticated;
  perform public.set_my_boards_shown(true);
  reset role;
end;
$$;
select pg_temp.show(letter) from unnest(array['a', 'b', 'c']) letter \g /dev/null

-- ---------------------------------------------------------------------------
-- New boards
-- ---------------------------------------------------------------------------

-- a has lit days, b none, c never reported.
select pg_temp.report('AO_T107_a', 1, array[1, 9]) \g /dev/null
select pg_temp.report('AO_T107_b', 1, array[]::integer[]) \g /dev/null
select pg_temp.assert(pg_temp.everyone() in ('AB', 'BA'), 'a new board is missing, or one without a report is listed: ' || pg_temp.everyone());
select pg_temp.assert(pg_temp.everyone(true) = 'AB', 'the search doesn''t know what is new: ' || pg_temp.everyone(true));

update public.boards set created_at = now() - interval '200 days', history_era_started_at = now() - interval '200 days', last_check_in_at = now() - interval '5 days' where owner_user_id = pg_temp.u('a');
update public.boards set created_at = now() - interval '6 days 23 hours', history_era_started_at = now() - interval '6 days 23 hours', last_check_in_at = now() - interval '6 days 23 hours' where owner_user_id = pg_temp.u('b');
select pg_temp.assert(pg_temp.everyone() = 'aB', 'not new after 200 days, or new before 7 days are over: ' || pg_temp.everyone());
update public.boards set created_at = now() - interval '7 days 1 hour' where owner_user_id = pg_temp.u('b');
select pg_temp.assert(pg_temp.everyone() = 'ab' and pg_temp.everyone(true) = 'ab', 'still new after 7 days: ' || pg_temp.everyone());

-- ---------------------------------------------------------------------------
-- The order: by check-in, not by report
-- ---------------------------------------------------------------------------

select pg_temp.report('AO_T107_b', 2, array[]::integer[]) \g /dev/null
select pg_temp.assert(pg_temp.everyone() = 'ab', 'a report without a check-in moved a board up');
select pg_temp.assert((select last_activity_at from public.boards where owner_user_id = pg_temp.u('b')) = date_trunc('hour', now(), 'UTC'), 'the last report is not kept any more');

select pg_temp.report('AO_T107_b', 3, array[0]) \g /dev/null
select pg_temp.assert(pg_temp.everyone() = 'ba' and pg_temp.checked_in('b') = date_trunc('hour', now(), 'UTC'), 'a check-in did not move the board up: ' || pg_temp.everyone());

-- Taken back: as if nothing was pressed.
select pg_temp.report('AO_T107_b', 4, array[]::integer[]) \g /dev/null
select pg_temp.assert(pg_temp.everyone() = 'ab' and pg_temp.checked_in('b') < now() - interval '6 days', 'a day taken back still counts: ' || pg_temp.checked_in('b'));

-- An older day filled in is no check-in.
select pg_temp.report('AO_T107_a', 2, array[1, 9, 20]) \g /dev/null
select pg_temp.assert(pg_temp.checked_in('a') = now() - interval '5 days', 'an older day counted as a check-in');

-- Being restored: the days are not all there yet.
update public.devices set recovery_state = 'recovering' where hardware_uid = 'AO_T107_a';
select pg_temp.report('AO_T107_a', 3, array[]::integer[]) \g /dev/null
select pg_temp.assert(pg_temp.checked_in('a') = now() - interval '5 days', 'a board that is being restored moved');
update public.devices set recovery_state = 'ready' where hardware_uid = 'AO_T107_a';

-- ---------------------------------------------------------------------------
-- 21 weeks without a check-in, though it reports every night
-- ---------------------------------------------------------------------------

update public.boards set last_check_in_at = now() - interval '148 days', created_at = now() - interval '148 days', history_era_started_at = now() - interval '148 days' where owner_user_id = pg_temp.u('b');
select pg_temp.report('AO_T107_b', 5, array[]::integer[]) \g /dev/null
select pg_temp.assert(pg_temp.everyone() = 'a', 'a board without a check-in for 21 weeks is listed: ' || pg_temp.everyone());

-- A new habit on it starts from now.
update public.boards set active_history_era = active_history_era + 1, history_era_started_at = now() where owner_user_id = pg_temp.u('a');
select pg_temp.report('AO_T107_a', 4, array[]::integer[]) \g /dev/null
select pg_temp.assert(pg_temp.checked_in('a') = date_trunc('hour', now(), 'UTC'), 'a new habit keeps the place of the old one: ' || pg_temp.checked_in('a'));

-- Also when the habit before had no lit day at all: b left the list above.
update public.boards set active_history_era = active_history_era + 1, history_era_started_at = now() where owner_user_id = pg_temp.u('b');
select pg_temp.report('AO_T107_b', 6, array[]::integer[]) \g /dev/null
select pg_temp.assert(pg_temp.checked_in('b') = date_trunc('hour', now(), 'UTC') and pg_temp.everyone() in ('ab', 'ba'),
  'a new habit after one without a lit day stays off the list: ' || pg_temp.everyone());

-- Following has the same hour (20261231150000).
select pg_temp.sign_in(pg_temp.u('e')) \g /dev/null
set local role authenticated;
select public.follow_person(pg_temp.u('a')) \g /dev/null
select last_check_in_at as following_hour from public.list_following_boards() \gset
reset role;
select pg_temp.assert(:'following_hour'::timestamptz = pg_temp.checked_in('a'), 'Following has another hour than Everyone');

select pg_temp.assert(
  not has_function_privilege('anon', call, 'execute') and has_function_privilege('authenticated', call, 'execute'), 'the wrong people can call ' || call)
from unnest(array['public.list_community_boards(timestamptz, uuid)', 'public.search_community_boards(text)']) call;

rollback;
