-- Moved habits and new owners (20261222200100).
--
-- Fails if: moving a shown habit onto a hidden board shows any of the hidden
-- board's days, before or after the board took the habit over; the moved
-- habit's own days don't come back once it did; someone who followed a board
-- can't use it after it became theirs; or a request key finds the command of
-- someone else's board.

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
returns uuid language sql immutable as $$ select ('87000000-0000-4000-8000-00000000000' || p_letter)::uuid; $$;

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
    result := sqlstate || ' ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

-- p_lit days are done this week and the weeks before, one each.
create function pg_temp.upload(p_uid text, p_revision bigint, p_lit integer)
returns void language plpgsql as $$
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.upload_device_runtime_snapshot(
    p_hardware_uid => p_uid, p_device_auth_token => p_uid || '-token', p_revision => p_revision,
    p_current_week_start => date_trunc('week', current_date)::date, p_today_row => 0,
    p_board_days => (
      select jsonb_agg(jsonb_build_array(week <= p_lit, false, false, false, false, false, false) order by week)
      from generate_series(1, 21) week
    ),
    p_settings => '{"name":"Habit","weekly_target":3}'::jsonb,
    p_generated_at => now());
  reset role;
end;
$$;

create function pg_temp.board(p_letter text, p_uid text, p_lit integer)
returns uuid language plpgsql as $$
begin
  perform public.register_factory_device(p_uid, p_uid || '-token');
  perform public.claim_device_for_user(pg_temp.u(p_letter), p_uid);
  perform pg_temp.upload(p_uid, 4, p_lit);
  return (select devices.board_id from public.devices devices where devices.hardware_uid = p_uid);
end;
$$;

-- The done days a stranger finds on one board, or null when it shows none.
create function pg_temp.seen_by(p_letter text, p_board uuid)
returns integer language sql as $$
  select pg_temp.ask(p_letter, format('select (select count(*) from jsonb_array_elements(board_days) weeks(week),
      jsonb_array_elements(weeks.week) days(day) where days.day = ''true''::jsonb)
    from public.search_community_boards(''Person A'') where board_id = %L and board_days is not null', p_board))::integer;
$$;

insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't87-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['a', 'b', 'c']) letter;
update public.profiles set display_name = 'Person ' || upper(right(user_id::text, 1))
where user_id::text like '87000000%';
update public.community_settings set community_enabled = true;

-- 1. D1. The shown board has 2 done days, the hidden one 9.
select pg_temp.board('a', 'AO_T87_SHOWN', 2) as shown \gset
select pg_temp.board('a', 'AO_T87_HIDDEN', 9) as hidden \gset
select pg_temp.ask('a', 'select public.set_my_boards_shown(true)') \gset
select id as target from public.devices where hardware_uid = 'AO_T87_HIDDEN' \gset
select pg_temp.ask('a', format('select public.set_board_visibility(%L, ''private'')', :'target')) as made_private \gset
select pg_temp.assert(:'made_private' like '%private%', 'could not hide the second board: ' || :'made_private');
select pg_temp.assert(pg_temp.seen_by('b', :'shown') = 2, 'the shown board is not found');
select pg_temp.assert(pg_temp.seen_by('b', :'hidden') is null, 'the hidden board is found');

select pg_temp.ask('a', format('select public.restore_owned_board_to_device_from_app(%L, %L)', :'target', :'shown')) as moved \gset
select pg_temp.assert(:'moved' like '%command_id%', 'the move failed: ' || :'moved');
select pg_temp.assert(pg_temp.seen_by('b', :'shown') is null, 'the hidden board''s days show right after the move');
select pg_temp.upload('AO_T87_HIDDEN', 5, 9);
select pg_temp.assert(pg_temp.seen_by('b', :'shown') is null, 'the hidden board''s days show while it waits for the move');

-- The board answers before its next snapshot arrives.
select id as command, (payload ->> 'source_snapshot_revision')::bigint + 1 as revision
from public.device_commands where device_id = :'target' and kind = 'restore_board_backup' \gset
select pg_temp.sign_in(null);
set local role anon;
select (public.ack_device_command('AO_T87_HIDDEN', 'AO_T87_HIDDEN-token', :'command', 'applied')).status \gset
reset role;
select pg_temp.assert(pg_temp.seen_by('b', :'shown') is null, 'the hidden board''s days show between the move and its next snapshot');
select pg_temp.upload('AO_T87_HIDDEN', :revision, 2);
select pg_temp.assert(pg_temp.seen_by('b', :'shown') = 2, 'the moved habit does not come back');

-- A restore the board refused, after which the owner keeps the board's days.
select pg_temp.ask('a', format('select public.restore_owned_board_to_device_from_app(%L, %L)', :'target', :'shown')) \gset
select id as command from public.device_commands where device_id = :'target' and kind = 'restore_board_backup' and status = 'queued' \gset
select pg_temp.sign_in(null);
set local role anon;
select (public.ack_device_command('AO_T87_HIDDEN', 'AO_T87_HIDDEN-token', :'command', 'failed', 'Failed to apply restored device settings.')).status \gset
reset role;
select pg_temp.assert(pg_temp.seen_by('b', :'shown') is null, 'the board shows while it waits for the owner''s choice');
select pg_temp.ask('a', format('select public.keep_board_days_from_app(%L)', :'target')) \gset
select pg_temp.upload('AO_T87_HIDDEN', :revision + 1, 4);
select pg_temp.assert(pg_temp.seen_by('b', :'shown') = 4, 'a refused restore hides the board for good');

-- 2. D2. B follows C's board, C lets it go, B adds it.
select pg_temp.board('c', 'AO_T87_SOLD', 3) \gset
select id as sold from public.devices where hardware_uid = 'AO_T87_SOLD' \gset
select pg_temp.ask('c', 'select public.set_my_boards_shown(true)') \gset
select pg_temp.ask('b', format('select public.follow_person(%L)', pg_temp.u('c'))) \gset
select pg_temp.assert((select via_community from public.device_memberships where device_id = :'sold' and user_id = pg_temp.u('b')), 'the test needs a follower''s row');
select pg_temp.ask('c', format('select public.remove_device_from_account_from_app(%L, gen_random_uuid(), true)', :'sold')) \gset
select pg_temp.sign_in(null);
select (public.report_device_factory_reset('AO_T87_SOLD', 'AO_T87_SOLD-token', 1)) is null as reported \gset
select public.claim_device_for_user(pg_temp.u('b'), 'AO_T87_SOLD') is null as claimed \gset
select pg_temp.assert(pg_temp.ask('b', format('select public.is_device_owner(%L)::text', :'sold')) = 'true', 'the new owner is still treated as a follower');
select pg_temp.assert(pg_temp.ask('b', format('select count(*)::text from public.devices where id = %L', :'sold')) = '1', 'the new owner does not see the board');

-- 3. D3. The same key for two people's boards.
select id as mine from public.devices where hardware_uid = 'AO_T87_SHOWN' \gset
select pg_temp.ask('b', format('select (public.queue_device_command(%L, ''request_runtime_snapshot'', ''{"note": "of B"}'', ''T87-KEY'')).id', :'sold')) as first \gset
select pg_temp.assert(pg_temp.ask('b', format('select (public.queue_device_command(%L, ''request_runtime_snapshot'', ''{}'', ''T87-KEY'')).id', :'sold')) = :'first', 'the same request was queued twice');
select pg_temp.assert(pg_temp.ask('a', format('select (public.queue_device_command(%L, ''request_runtime_snapshot'', ''{}'', ''T87-KEY''))::text', :'target')) not like '%of B%', 'a request key found someone else''s command');

rollback;
