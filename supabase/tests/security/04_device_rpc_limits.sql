-- R1 item 4. Adapted from audit run 1, v14 (upload_device_runtime_snapshot:
-- unbounded-settings-and-revision-rows), v18 (device-settings-unvalidated-
-- timezone-viewer-app) and v19 (friend-celebration-request-key-device-
-- controlled).
--
-- Fails if: a board with a valid credential can store an oversized or
-- non-object settings value, a timezone nobody can resolve, an absurd week
-- start, an unbounded number of snapshot rows, or more than five friend
-- celebrations to one friend's board in a day.
-- Also checks the legitimate path: a realistic snapshot is stored and updates
-- the board row, and a first celebration is delivered.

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

insert into auth.users (id, email, aud, role) values
  ('04000000-0000-4000-8000-00000000000a', 't04-owner@example.test', 'authenticated', 'authenticated'),
  ('04000000-0000-4000-8000-00000000000b', 't04-friend@example.test', 'authenticated', 'authenticated');

select id as source_device from public.register_factory_device('AO_T04_0001', 't04-token') \gset
select public.claim_device_for_user('04000000-0000-4000-8000-00000000000a', 'AO_T04_0001') is not null as claimed \gset

-- The friend owns a board of their own and follows the source board.
select id as friend_device from public.register_factory_device('AO_T04_0002', 't04-friend-token') \gset
select public.claim_device_for_user('04000000-0000-4000-8000-00000000000b', 'AO_T04_0002') is not null as claimed \gset
insert into public.device_memberships (device_id, user_id, role, status, approved_by_user_id, approved_at)
values (:'source_device', '04000000-0000-4000-8000-00000000000b', 'viewer', 'approved', '04000000-0000-4000-8000-00000000000a', now());
update public.devices set last_seen_at = now() where id = :'friend_device';

-- A 21x7 board and the settings object the firmware builds (buildSettingsJson).
select jsonb_agg('[true,true,false,false,false,false,false]'::jsonb) as board_days from generate_series(1, 21) \gset
select jsonb_build_object(
  'ambient_auto', true,
  'brightness', 70,
  'day_reset_time', '04:00:00',
  'name', 'Morning run',
  'palette_preset', 'classic',
  'reward_enabled', false,
  'reward_trigger', 'daily',
  'reward_type', 'paint',
  'timezone', 'Europe/Kyiv',
  'weekly_target', 5,
  'palette_custom', jsonb_build_object('done', '#FFFFFF', 'missed', '#101010', 'today', '#33AAFF')
) as real_settings \gset
select date_trunc('week', current_date)::date as week_start \gset

select set_config('t04.board_days', :'board_days', true) is not null as stored \gset
select set_config('t04.week_start', :'week_start', true) is not null as stored \gset

-- ---------------------------------------------------------------------------
-- Legitimate snapshot
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(null);
set local role anon;
select revision as real_revision
from public.upload_device_runtime_snapshot('AO_T04_0001', 't04-token', 1, :'week_start', 0, :'board_days', :'real_settings') \gset
reset role;

select pg_temp.assert(:real_revision = 1, 'legitimate path broken: a realistic snapshot was not stored');
select pg_temp.assert(
  (select timezone = 'Europe/Kyiv' and name = 'Morning run' and day_reset_time = '04:00:00' and last_runtime_revision = 1
   from public.devices where id = :'source_device'),
  'legitimate path broken: a realistic snapshot did not update the board row'
);
select pg_temp.assert(
  octet_length((:'real_settings')::jsonb::text) < 1024,
  'setup: the reference settings object is larger than a real one'
);

-- ---------------------------------------------------------------------------
-- Settings: must be an object, at most 8 KB
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(null);
set local role anon;
do $$
begin
  perform public.upload_device_runtime_snapshot('AO_T04_0001', 't04-token', 2, current_setting('t04.week_start')::date, 0,
    current_setting('t04.board_days')::jsonb, '[1, 2, 3]'::jsonb);
  perform set_config('t04.array_settings', 'stored', true);
exception when others then
  perform set_config('t04.array_settings', 'rejected', true);
end;
$$;
do $$
begin
  perform public.upload_device_runtime_snapshot('AO_T04_0001', 't04-token', 3, current_setting('t04.week_start')::date, 0,
    current_setting('t04.board_days')::jsonb, jsonb_build_object('name', 'x', 'padding', repeat('A', 200000)));
  perform set_config('t04.huge_settings', 'stored', true);
exception when others then
  perform set_config('t04.huge_settings', 'rejected', true);
end;
$$;
-- board_days that is the right shape but holds the strings "true"/"false"
-- instead of booleans (the old function cast them and stored the snapshot)
do $$
begin
  perform public.upload_device_runtime_snapshot('AO_T04_0001', 't04-token', 4, current_setting('t04.week_start')::date, 0,
    (select jsonb_agg(jsonb_build_array('true', 'true', 'false', 'false', 'false', 'false', 'false')) from generate_series(1, 21)),
    '{}'::jsonb);
  perform set_config('t04.bad_board_days', 'stored', true);
exception when others then
  perform set_config('t04.bad_board_days', 'rejected', true);
end;
$$;
-- a week start no client can render (v18, second trigger)
do $$
begin
  perform public.upload_device_runtime_snapshot('AO_T04_0001', 't04-token', 5, date '10000-01-03', 0,
    current_setting('t04.board_days')::jsonb, '{}'::jsonb);
  perform set_config('t04.far_week_start', 'stored', true);
exception when others then
  perform set_config('t04.far_week_start', 'rejected', true);
end;
$$;
reset role;

-- The earliest week a real board can report: the firmware treats its clock
-- as valid from 2020-01-01 UTC, and that week starts on Monday 2019-12-30.
select pg_temp.sign_in(null);
set local role anon;
select revision as old_week_revision
from public.upload_device_runtime_snapshot('AO_T04_0001', 't04-token', 5, date '2019-12-30', 0, :'board_days', '{}'::jsonb) \gset
reset role;
select pg_temp.assert(:old_week_revision = 5, 'legitimate path broken: a snapshot for the first week the firmware accepts was refused');

select pg_temp.assert(current_setting('t04.array_settings') = 'rejected', 'a non-object settings value was stored');
select pg_temp.assert(current_setting('t04.huge_settings') = 'rejected', 'a 200 KB settings value was stored');
select pg_temp.assert(current_setting('t04.bad_board_days') = 'rejected', 'a board_days value that is not a boolean matrix was stored');
select pg_temp.assert(current_setting('t04.far_week_start') = 'rejected', 'a week start in the year 10000 was stored');
select pg_temp.assert(
  (select coalesce(max(octet_length(settings::text)), 0) from public.device_runtime_snapshots where device_id = :'source_device') <= 8192,
  'a stored snapshot carries more than 8 KB of settings'
);

-- ---------------------------------------------------------------------------
-- Timezone: an unknown zone is ignored, not stored
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(null);
set local role anon;
select revision as bad_zone_revision
from public.upload_device_runtime_snapshot('AO_T04_0001', 't04-token', 6, :'week_start', 0, :'board_days',
  jsonb_build_object('timezone', 'Not/AZone', 'name', 'Evening run')) \gset
reset role;

select pg_temp.assert(:bad_zone_revision = 6, 'legitimate path broken: a snapshot with an unknown timezone should still be stored');
select pg_temp.assert(
  (select timezone from public.devices where id = :'source_device') = 'Europe/Kyiv',
  'an unknown timezone was written to the board row: ' || (select timezone from public.devices where id = :'source_device')
);
select pg_temp.assert(
  (select name from public.devices where id = :'source_device') = 'Evening run',
  'legitimate path broken: the other settings in that snapshot were dropped'
);
select pg_temp.assert(
  (select not (settings ? 'timezone') from public.device_runtime_snapshots where device_id = :'source_device' and revision = 6),
  'an unknown timezone was kept in the stored snapshot settings'
);

-- The app side: a setup session with an unknown timezone does not carry it.
select pg_temp.sign_in('04000000-0000-4000-8000-00000000000a');
set local role authenticated;
select id as bad_zone_session from public.create_device_onboarding_session(null, 'Not/AZone') \gset
select id as good_zone_session from public.create_device_onboarding_session(null, 'America/New_York') \gset
reset role;

select pg_temp.assert(
  (select bootstrap_timezone is null from public.device_onboarding_sessions where id = :'bad_zone_session'),
  'an unknown timezone was stored on a setup session'
);
select pg_temp.assert(
  (select bootstrap_timezone = 'America/New_York' from public.device_onboarding_sessions where id = :'good_zone_session'),
  'legitimate path broken: a valid timezone was dropped from a setup session'
);

-- ---------------------------------------------------------------------------
-- Snapshot rows per board are bounded
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(null);
set local role anon;
select count(*) as uploaded
from generate_series(100, 179) as revisions(revision),
  lateral public.upload_device_runtime_snapshot('AO_T04_0001', 't04-token', revisions.revision,
    current_setting('t04.week_start')::date, 0, current_setting('t04.board_days')::jsonb, '{}'::jsonb) \gset
reset role;

select pg_temp.assert(:uploaded = 80, 'setup: the 80 uploads did not all run');
select pg_temp.assert(
  (select count(*) from public.device_runtime_snapshots where device_id = :'source_device') <= 50,
  'one board stored more than 50 snapshot rows: '
    || (select count(*) from public.device_runtime_snapshots where device_id = :'source_device')
);
select pg_temp.assert(
  (select max(revision) from public.device_runtime_snapshots where device_id = :'source_device') = 179
  and (select last_runtime_revision from public.devices where id = :'source_device') = 179,
  'legitimate path broken: the newest snapshot was pruned'
);

-- ---------------------------------------------------------------------------
-- Friend celebrations: at most five per friend board per day
-- ---------------------------------------------------------------------------

-- The gateway makes this call with the service role.
select
  set_config('request.jwt.claim.sub', '', true),
  set_config('request.jwt.claim.role', 'service_role', true),
  set_config('request.jwt.claims', '{"role":"service_role"}', true);
set local role service_role;
select (public.queue_friend_celebration_from_device('AO_T04_0001', 't04-token', current_date, :'week_start', 0, 5,
  :'board_days', 'classic', '{}'::jsonb, 't04-first')) ->> 'queued_count' as first_queued \gset
select coalesce(sum((result ->> 'queued_count')::integer), 0) as next_four_queued
from generate_series(2, 5) as attempt(n),
  lateral public.queue_friend_celebration_from_device('AO_T04_0001', 't04-token', current_date,
    current_setting('t04.week_start')::date, 0, 5, current_setting('t04.board_days')::jsonb, 'classic', '{}'::jsonb,
    't04-repeat-' || attempt.n) as result \gset
select (public.queue_friend_celebration_from_device('AO_T04_0001', 't04-token', current_date, :'week_start', 0, 5,
  :'board_days', 'classic', '{}'::jsonb, 't04-repeat-6')) ->> 'queued_count' as sixth_queued \gset
select count(*) as attempts
from generate_series(7, 12) as attempt(n),
  lateral public.queue_friend_celebration_from_device('AO_T04_0001', 't04-token', current_date,
    current_setting('t04.week_start')::date, 0, 5, current_setting('t04.board_days')::jsonb, 'classic', '{}'::jsonb,
    't04-repeat-' || attempt.n) \gset
reset role;

select pg_temp.assert(:'first_queued' = '1', 'legitimate path broken: the first celebration was not queued for the friend board');
select pg_temp.assert(:next_four_queued = 4, 'legitimate path broken: celebrations two to five were not all queued (' || :next_four_queued || ' of 4)');
select pg_temp.assert(:'sixth_queued' = '0', 'a sixth celebration to the same friend board in a day was queued');
select pg_temp.assert(:attempts = 6, 'setup: the repeated celebration calls did not all run');
select pg_temp.assert(
  (select count(*) from public.device_commands where device_id = :'friend_device' and kind = 'play_friend_celebration') = 5,
  'expected exactly five celebrations on the friend board for the day, found '
    || (select count(*) from public.device_commands where device_id = :'friend_device' and kind = 'play_friend_celebration')
);

rollback;
