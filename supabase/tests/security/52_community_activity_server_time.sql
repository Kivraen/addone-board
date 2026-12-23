-- Community second review, N1 and N5, and "updated X ago" to the hour.
--
-- Fails if: a board's own generated_at (far in the future) reaches
-- boards.last_activity_at, the snapshot row or devices.last_snapshot_at;
-- such a board is first in Everyone; last_activity_at is not server time
-- rounded down to the hour; a second snapshot in the same hour writes the
-- board row again; going public takes a future or unrounded time; Everyone
-- or the person page shows a time finer than the hour.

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

create function pg_temp.board_days()
returns jsonb language sql as $$
  select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21);
$$;

insert into auth.users (id, email, aud, role) values
  ('52000000-0000-4000-8000-00000000000a', 't52-a@example.test', 'authenticated', 'authenticated'),
  ('52000000-0000-4000-8000-00000000000b', 't52-b@example.test', 'authenticated', 'authenticated'),
  ('52000000-0000-4000-8000-00000000000c', 't52-c@example.test', 'authenticated', 'authenticated');

select id as a_device from public.register_factory_device('AO_T52_0001', 't52-a-token', 'Cheater') \gset
select id as b_device from public.register_factory_device('AO_T52_0002', 't52-b-token', 'Honest') \gset
select public.claim_device_for_user('52000000-0000-4000-8000-00000000000a', 'AO_T52_0001') is not null as c1 \gset
select public.claim_device_for_user('52000000-0000-4000-8000-00000000000b', 'AO_T52_0002') is not null as c2 \gset
select board_id as a_board from public.devices where id = :'a_device' \gset
select board_id as b_board from public.devices where id = :'b_device' \gset

-- Board a uploaded "from the future" before it went public.
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot('AO_T52_0001', 't52-a-token', 1,
  date_trunc('week', current_date)::date, 0, pg_temp.board_days(), '{}'::jsonb, null, null, '2999-01-01T00:00:00Z') \gset
reset role;

select pg_temp.assert(
  (select generated_at <= now() from public.device_runtime_snapshots where device_id = :'a_device' and revision = 1)
  and (select last_snapshot_at <= now() from public.devices where id = :'a_device'),
  'a future generated_at was stored as is');

do $$
declare person record;
begin
  for person in select * from (values
    ('52000000-0000-4000-8000-00000000000a'::uuid, 't52a'),
    ('52000000-0000-4000-8000-00000000000b'::uuid, 't52b'),
    ('52000000-0000-4000-8000-00000000000c'::uuid, 't52c')) v(id, handle)
  loop
    perform pg_temp.sign_in(person.id);
    set local role authenticated;
    perform public.join_community(person.handle, 'Person', true);
    reset role;
  end loop;
end $$;

select pg_temp.sign_in('52000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.set_board_visibility(:'a_device', 'public') ->> 'visibility' as a_vis \gset
reset role;
select pg_temp.sign_in('52000000-0000-4000-8000-00000000000b');
set local role authenticated;
select public.set_board_visibility(:'b_device', 'public') ->> 'visibility' as b_vis \gset
reset role;

select pg_temp.assert(:'a_vis' = 'public' and :'b_vis' = 'public', 'setup: boards did not go public');
select pg_temp.assert(
  (select last_activity_at = date_trunc('hour', now(), 'UTC') from public.boards where id = :'a_board'),
  'going public did not set the current hour (server time, rounded down): '
  || (select last_activity_at::text from public.boards where id = :'a_board'));

-- Both boards were last active two hours ago; a then uploads again "from
-- the future", b honestly.
update public.boards set last_activity_at = date_trunc('hour', now(), 'UTC') - interval '2 hours' where id in (:'a_board', :'b_board');
update public.boards set last_activity_at = last_activity_at - interval '1 hour' where id = :'b_board';
-- now() is fixed inside this test transaction: move the device's own last
-- snapshot time back so the upload changes it, as a real later upload does.
update public.devices set last_snapshot_at = now() - interval '3 hours' where id = :'a_device';
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot('AO_T52_0001', 't52-a-token', 2,
  date_trunc('week', current_date)::date, 0, pg_temp.board_days(), '{}'::jsonb, null, null, '2999-01-01T00:00:00Z') \gset
reset role;
select pg_temp.assert(
  (select last_activity_at = date_trunc('hour', now(), 'UTC') from public.boards where id = :'a_board'),
  'a snapshot did not set server time rounded to the hour: ' || (select last_activity_at::text from public.boards where id = :'a_board'));

-- A second snapshot in the same hour does not write the board row.
update public.devices set last_snapshot_at = now() - interval '1 minute' where id = :'a_device';
select ctid::text as a_ctid from public.boards where id = :'a_board' \gset
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot('AO_T52_0001', 't52-a-token', 3,
  date_trunc('week', current_date)::date, 0, pg_temp.board_days()) \gset
reset role;
select pg_temp.assert((select ctid::text from public.boards where id = :'a_board') = :'a_ctid',
  'a second snapshot in the same hour wrote the board row again');

-- b uploads now too: both are in the current hour, so the order inside it
-- is by board id only.
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot('AO_T52_0002', 't52-b-token', 1,
  date_trunc('week', current_date)::date, 0, pg_temp.board_days()) \gset
reset role;

select pg_temp.sign_in('52000000-0000-4000-8000-00000000000c');
set local role authenticated;
select string_agg(handle || '@' || to_char(timezone('UTC', last_activity_at), 'HH24:MI:SS'), ',' order by last_activity_at desc, board_id desc) as everyone,
  bool_and(last_activity_at = date_trunc('hour', last_activity_at, 'UTC') and last_activity_at <= now()) as everyone_rounded
from public.list_community_boards() where handle in ('t52a', 't52b') \gset
select (public.get_community_person('t52a') -> 'public_boards' -> 0 ->> 'last_activity_at')::timestamptz as person_activity \gset
reset role;
select pg_temp.assert(:'everyone_rounded' = 't', 'Everyone shows an activity time finer than the hour, or in the future: ' || :'everyone');
select pg_temp.assert((:'person_activity')::timestamptz = date_trunc('hour', now(), 'UTC'),
  'the person page shows an activity time other than the hour: ' || :'person_activity');
select pg_temp.assert(
  :'everyone' = (case when :'a_board' > :'b_board' then 't52a' else 't52b' end) || '@' || to_char(timezone('UTC', date_trunc('hour', now(), 'UTC')), 'HH24:MI:SS')
    || ',' || (case when :'a_board' > :'b_board' then 't52b' else 't52a' end) || '@' || to_char(timezone('UTC', date_trunc('hour', now(), 'UTC')), 'HH24:MI:SS'),
  'Everyone does not order by the rounded hour then board id: ' || :'everyone');

rollback;
