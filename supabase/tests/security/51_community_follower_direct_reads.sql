-- Community second review, N2. A community follower (one-tap on a public
-- board, or approved on a by-request board) reads a followed board only
-- through list_following_boards: no device row through the devices()
-- embed, no snapshot (settings, generated time), no day state or day event
-- (check-in times, actor, source), no reward artwork, no membership row,
-- no shared-board metrics or owner rows. Realtime applies the same SELECT
-- policies, so it delivers none of those rows either. The owner does not
-- read a community follower's membership row (reminder settings). A
-- share-code (legacy) follower of the same board keeps every direct read.
--
-- Fails if: any of those direct reads answers a row to a community
-- follower; the legacy follower loses one (positive control); the owner
-- reads a community follower's membership row; a client can set or clear
-- via_community; list_following_boards returns a column beyond the card
-- data, includes a legacy follow, shows an activity time finer than the
-- hour, or is not rate-limited.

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

create function pg_temp.try_as(p_user uuid, p_sql text)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  begin
    execute p_sql into result;
    result := coalesce(result, 'ok');
  exception when others then
    result := 'error ' || sqlstate || ': ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

-- What one person reads directly about a device.
create function pg_temp.direct_reads(p_user uuid, p_device uuid)
returns jsonb language plpgsql as $$
declare
  result jsonb;
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  select jsonb_build_object(
    'memberships', (select count(*) from public.device_memberships where device_id = p_device and user_id = p_user),
    'embed', (select count(*) from public.device_memberships m cross join lateral public.devices(m) d where m.device_id = p_device),
    'embed_timezone', (select d.timezone from public.device_memberships m cross join lateral public.devices(m) d where m.device_id = p_device limit 1),
    'snapshots', (select count(*) from public.device_runtime_snapshots where device_id = p_device),
    'states', (select count(*) from public.device_day_states where device_id = p_device),
    'events', (select count(*) from public.device_day_events where device_id = p_device),
    'artworks', (select count(*) from public.reward_artworks where device_id = p_device),
    'metrics', (select count(*) from public.list_shared_board_history_metrics_for_user(array[p_device])),
    'owners', (select count(*) from public.list_shared_board_owners(array[p_device]))
  ) into result;
  reset role;
  return result;
end;
$$;

create function pg_temp.board_days()
returns jsonb language sql as $$
  select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21);
$$;

-- o: owner of a public board, p: owner of a by-request board,
-- c: community follower of both, l: share-code (legacy) follower of o's board.
insert into auth.users (id, email, aud, role) values
  ('51000000-0000-4000-8000-00000000000a', 't51-o@example.test', 'authenticated', 'authenticated'),
  ('51000000-0000-4000-8000-00000000000b', 't51-p@example.test', 'authenticated', 'authenticated'),
  ('51000000-0000-4000-8000-00000000000c', 't51-c@example.test', 'authenticated', 'authenticated'),
  ('51000000-0000-4000-8000-00000000000d', 't51-l@example.test', 'authenticated', 'authenticated');

select id as o_device from public.register_factory_device('AO_T51_0001', 't51-o-token', 'Morning run') \gset
select id as p_device from public.register_factory_device('AO_T51_0002', 't51-p-token', 'Reading') \gset
select public.claim_device_for_user('51000000-0000-4000-8000-00000000000a', 'AO_T51_0001') is not null as c1 \gset
select public.claim_device_for_user('51000000-0000-4000-8000-00000000000b', 'AO_T51_0002') is not null as c2 \gset
select board_id as o_board from public.devices where id = :'o_device' \gset
select board_id as p_board from public.devices where id = :'p_device' \gset

select pg_temp.try_as('51000000-0000-4000-8000-00000000000a', $$select (public.join_community('t51o', 'Owner O', true) ->> 'status') || '/' || (public.set_board_visibility('$$ || :'o_device' || $$', 'public') ->> 'visibility')$$) as setup_o \gset
select pg_temp.try_as('51000000-0000-4000-8000-00000000000b', $$select (public.join_community('t51p', 'Owner P', true) ->> 'status') || '/' || (public.set_board_visibility('$$ || :'p_device' || $$', 'by_request') ->> 'visibility')$$) as setup_p \gset
select pg_temp.try_as('51000000-0000-4000-8000-00000000000c', $$select (public.join_community('t51c', 'Follower', true) ->> 'status')
  || '/' || (public.follow_person('51000000-0000-4000-8000-00000000000a') ->> 'status')
  || '/' || (public.follow_person('51000000-0000-4000-8000-00000000000b') ->> 'status')$$) as setup_c \gset
select pg_temp.try_as('51000000-0000-4000-8000-00000000000b', $$select public.approve_follow_request('51000000-0000-4000-8000-00000000000c') ->> 'status'$$) as setup_approve \gset
select pg_temp.assert(:'setup_o' = 'ok/public' and :'setup_p' = 'ok/by_request' and :'setup_c' = 'ok/following/requested' and :'setup_approve' = 'approved',
  format('setup failed: %s %s %s %s', :'setup_o', :'setup_p', :'setup_c', :'setup_approve'));

-- The share-code friend of o's board (a legacy follow, as the bridge or
-- approve_device_view_request writes it).
insert into public.board_follows (follower_user_id, board_id, source, flash_enabled)
values ('51000000-0000-4000-8000-00000000000d', :'o_board', 'legacy', true);

-- Board data: snapshots with settings, day states, a day event, an artwork.
update public.devices set timezone = 'Pacific/Chatham', day_reset_time = '04:30' where id = :'o_device';
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot('AO_T51_0001', 't51-o-token', 1,
  date_trunc('week', current_date)::date, 0, pg_temp.board_days(),
  '{"timezone":"Pacific/Chatham","brightness":40,"name":"Morning run"}'::jsonb) \gset
select revision from public.upload_device_runtime_snapshot('AO_T51_0002', 't51-p-token', 1,
  date_trunc('week', current_date)::date, 0, pg_temp.board_days(), '{"timezone":"Europe/Kyiv"}'::jsonb) \gset
reset role;
insert into public.device_day_events (device_id, local_date, desired_state, source, device_event_id, history_era)
values (:'o_device', current_date, true, 'device', 't51-event-o', public.device_active_history_era(:'o_device')),
       (:'p_device', current_date, true, 'device', 't51-event-p', public.device_active_history_era(:'p_device'));
insert into public.reward_artworks (owner_user_id, device_id, name, source, prompt)
values ('51000000-0000-4000-8000-00000000000a', :'o_device', 'Art', 'ai', 'a private prompt'),
       ('51000000-0000-4000-8000-00000000000b', :'p_device', 'Art', 'ai', 'another prompt');

-- The grants are in place: approved viewer rows, community ones marked.
select pg_temp.assert(
  (select count(*) from public.device_memberships where user_id = '51000000-0000-4000-8000-00000000000c'
     and role = 'viewer' and status = 'approved' and via_community and device_id in (:'o_device', :'p_device')) = 2
  and (select count(*) from public.device_memberships where user_id = '51000000-0000-4000-8000-00000000000d'
     and device_id = :'o_device' and role = 'viewer' and status = 'approved' and not via_community) = 1,
  'setup: the projection did not write the expected viewer rows');

-- ---------------------------------------------------------------------------
-- Positive control: the legacy follower reads everything directly
-- ---------------------------------------------------------------------------

select pg_temp.direct_reads('51000000-0000-4000-8000-00000000000d', :'o_device') as legacy_reads \gset
select pg_temp.assert(
  (:'legacy_reads')::jsonb @> '{"memberships":1,"embed":1,"embed_timezone":"Pacific/Chatham","snapshots":1,"events":1,"artworks":1,"metrics":1,"owners":1}'::jsonb
  and ((:'legacy_reads')::jsonb ->> 'states')::integer >= 1,
  'positive control: the share-code follower lost a direct read: ' || :'legacy_reads');

-- ---------------------------------------------------------------------------
-- The community follower reads nothing directly
-- ---------------------------------------------------------------------------

select pg_temp.direct_reads('51000000-0000-4000-8000-00000000000c', :'o_device') as public_reads \gset
select pg_temp.direct_reads('51000000-0000-4000-8000-00000000000c', :'p_device') as request_reads \gset
select pg_temp.assert(
  (:'public_reads')::jsonb = '{"memberships":0,"embed":0,"embed_timezone":null,"snapshots":0,"states":0,"events":0,"artworks":0,"metrics":0,"owners":0}'::jsonb,
  'a one-tap follower of a public board reads it directly: ' || :'public_reads');
select pg_temp.assert(
  (:'request_reads')::jsonb = '{"memberships":0,"embed":0,"embed_timezone":null,"snapshots":0,"states":0,"events":0,"artworks":0,"metrics":0,"owners":0}'::jsonb,
  'an approved by-request follower reads the board directly: ' || :'request_reads');

-- Nor any membership row of its own, on any device (no device ids).
select pg_temp.try_as('51000000-0000-4000-8000-00000000000c',
  $$select count(*)::text from public.device_memberships where role = 'viewer'$$) as c_viewer_rows \gset
select pg_temp.assert(:'c_viewer_rows' = '0', 'the community follower reads its own viewer rows: ' || :'c_viewer_rows');

-- ---------------------------------------------------------------------------
-- The owner does not read the community follower's membership row
-- ---------------------------------------------------------------------------

update public.device_memberships set reminder_enabled = true, reminder_time = '06:15'
where user_id = '51000000-0000-4000-8000-00000000000c';
select pg_temp.try_as('51000000-0000-4000-8000-00000000000a',
  $$select string_agg(user_id::text || ':' || role::text, ',' order by role, user_id) from public.device_memberships where device_id = '$$ || :'o_device' || $$'$$) as o_rows \gset
select pg_temp.assert(:'o_rows' = '51000000-0000-4000-8000-00000000000a:owner,51000000-0000-4000-8000-00000000000d:viewer',
  'the owner reads a community follower''s membership row (reminders): ' || :'o_rows');

-- ---------------------------------------------------------------------------
-- No client writes via_community or reaches a community row
-- ---------------------------------------------------------------------------

select pg_temp.try_as('51000000-0000-4000-8000-00000000000a',
  $$update public.device_memberships set via_community = true where user_id = '51000000-0000-4000-8000-00000000000d' returning 'changed'$$) as set_flag \gset
select pg_temp.try_as('51000000-0000-4000-8000-00000000000a',
  $$update public.device_memberships set via_community = false where user_id = '51000000-0000-4000-8000-00000000000c' returning 'changed'$$) as clear_flag \gset
select pg_temp.try_as('51000000-0000-4000-8000-00000000000c',
  $$update public.device_memberships set reminder_enabled = false where user_id = '51000000-0000-4000-8000-00000000000c' returning 'changed'$$) as c_update \gset
select pg_temp.assert(:'set_flag' like 'error 42501%' and :'clear_flag' = 'ok' and :'c_update' = 'ok'
  and (select count(*) from public.device_memberships where user_id = '51000000-0000-4000-8000-00000000000c' and via_community and reminder_enabled) = 2,
  format('a client changed via_community or a community row: set=%s clear=%s follower=%s', :'set_flag', :'clear_flag', :'c_update'));

-- ---------------------------------------------------------------------------
-- list_following_boards: the card data, community follows only
-- ---------------------------------------------------------------------------

select pg_temp.assert(
  (select string_agg(p.parameter_name, ',' order by p.ordinal_position)
   from information_schema.parameters p
   join information_schema.routines r on r.specific_name = p.specific_name
   where r.routine_schema = 'public' and r.routine_name = 'list_following_boards' and p.parameter_mode = 'OUT')
  = 'board_id,owner_user_id,handle,display_name,avatar_url,habit_name,weekly_target,palette_preset,palette_custom,board_days,current_week_start,today_row,last_activity_at,recipe_id,day_log,anchor_date,flash_enabled,flash_transition,flash_transition_speed,flash_dwell_seconds,since,last_check_in_at',
  'list_following_boards columns changed');

select pg_temp.try_as('51000000-0000-4000-8000-00000000000c',
  $$select string_agg(handle || ':' || habit_name || ':' || jsonb_array_length(board_days) || ':' || (last_activity_at = date_trunc('hour', last_activity_at, 'UTC')), ',' order by handle) from public.list_following_boards()$$) as c_cards \gset
select pg_temp.assert(:'c_cards' = 't51o:Morning run:21:true,t51p:Reading:21:true',
  'list_following_boards does not answer both community follows as cards rounded to the hour: ' || :'c_cards');

select pg_temp.try_as('51000000-0000-4000-8000-00000000000d',
  $$select count(*)::text from public.list_following_boards()$$) as l_cards \gset
select pg_temp.assert(:'l_cards' = '0', 'list_following_boards lists a share-code follow: ' || :'l_cards');

-- A blocked pair has no grant, so no card.
select pg_temp.try_as('51000000-0000-4000-8000-00000000000b', $$select public.block_user('51000000-0000-4000-8000-00000000000c') ->> 'status'$$) as blocked \gset
select pg_temp.try_as('51000000-0000-4000-8000-00000000000c',
  $$select string_agg(handle, ',') from public.list_following_boards()$$) as after_block \gset
select pg_temp.assert(:'blocked' = 'ok' and :'after_block' = 't51o', 'a blocked board still shows as a card: ' || :'after_block');

-- Rate limit: following_board_reads_per_hour.
select count(*) as reads_so_far from public.community_actions
where user_id = '51000000-0000-4000-8000-00000000000c' and action = 'following_boards' \gset
update public.community_settings set following_board_reads_per_hour = :reads_so_far;
select pg_temp.try_as('51000000-0000-4000-8000-00000000000c', $$select count(*)::text from public.list_following_boards()$$) as limited \gset
select pg_temp.assert(:'limited' like 'error 54000%' and :reads_so_far >= 2, 'list_following_boards is not rate-limited: ' || :'limited');

-- Anonymous callers have no access.
select pg_temp.assert(
  has_function_privilege('authenticated', 'public.list_following_boards()', 'execute')
  and not has_function_privilege('anon', 'public.list_following_boards()', 'execute'),
  'list_following_boards grants are wrong');

rollback;
