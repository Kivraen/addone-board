-- C1 (community first version). A person who asked to follow a by-request
-- board learns nothing about it before the owner approves: no grid, habit,
-- metrics, snapshot, membership row, Realtime row or flash, and the
-- answers that refuse a follow are the same whatever the reason.
--
-- Fails if: any read path a signed-in client can reach (tables, the devices()
-- relationship, the metrics and owner RPCs, the community reads, the flash)
-- gives a requester anything about the board; a refused follow says why.
-- Also checks the legitimate path: after approval the follower sees the
-- board through list_following_boards (and nothing on the direct path,
-- second review N2) and, once the follower turns flashes on, its flash
-- reaches the follower's own board.
--
-- Every zero below has a positive control: the owner reads the same rows
-- (snapshot, day state, day event, habit era) before the requester is
-- checked, and the follower reads the board after approval through
-- list_following_boards, so a check cannot pass because the rows were never
-- there (security review finding 10).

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

-- The gateway calls the flash RPC with the service role.
create function pg_temp.as_service()
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', '', true),
    set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claims', '{"role":"service_role"}', true);
$$;

create function pg_temp.board_days()
returns jsonb language sql as $$
  select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21);
$$;

-- o: owner (by-request board), r: requester (owns a board that could
-- flash), s: stranger, x: never joined, b: blocked by the owner
insert into auth.users (id, email, aud, role) values
  ('25000000-0000-4000-8000-00000000000a', 't25-owner@example.test', 'authenticated', 'authenticated'),
  ('25000000-0000-4000-8000-00000000000b', 't25-requester@example.test', 'authenticated', 'authenticated'),
  ('25000000-0000-4000-8000-00000000000c', 't25-stranger@example.test', 'authenticated', 'authenticated'),
  ('25000000-0000-4000-8000-00000000000d', 't25-private@example.test', 'authenticated', 'authenticated'),
  ('25000000-0000-4000-8000-00000000000e', 't25-blocked@example.test', 'authenticated', 'authenticated');

select id as owner_device from public.register_factory_device('AO_T25_0001', 't25-owner-token', 'Secret habit') \gset
select id as requester_device from public.register_factory_device('AO_T25_0002', 't25-requester-token', 'Requester habit') \gset
select id as private_device from public.register_factory_device('AO_T25_0003', 't25-private-token', 'Private habit') \gset
select public.claim_device_for_user('25000000-0000-4000-8000-00000000000a', 'AO_T25_0001') is not null as c1 \gset
select public.claim_device_for_user('25000000-0000-4000-8000-00000000000b', 'AO_T25_0002') is not null as c2 \gset
select public.claim_device_for_user('25000000-0000-4000-8000-00000000000d', 'AO_T25_0003') is not null as c3 \gset

select set_config('t25.owner_device', :'owner_device', true) is not null as stored \gset

-- Everyone joins except x; x's board stays private and so does d's.
select pg_temp.sign_in('25000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.join_community('t25owner', 'Owner', true) ->> 'status' as j1 \gset
select (public.set_board_visibility(:'owner_device', 'by_request') ->> 'visibility') as vis \gset
reset role;
select pg_temp.assert(:'j1' = 'ok' and :'vis' = 'by_request', 'setup: owner could not join or open the board by request');

select pg_temp.sign_in('25000000-0000-4000-8000-00000000000b');
set local role authenticated;
select public.join_community('t25requester', 'Requester', true) ->> 'status' as j2 \gset
reset role;
select pg_temp.sign_in('25000000-0000-4000-8000-00000000000c');
set local role authenticated;
select public.join_community('t25stranger', 'Stranger', true) ->> 'status' as j3 \gset
reset role;
select pg_temp.sign_in('25000000-0000-4000-8000-00000000000d');
set local role authenticated;
select public.join_community('t25private', 'Private', true) ->> 'status' as j4 \gset
reset role;
select pg_temp.sign_in('25000000-0000-4000-8000-00000000000e');
set local role authenticated;
select public.join_community('t25blocked', 'Blocked', true) ->> 'status' as j5 \gset
reset role;
select pg_temp.assert(:'j2' = 'ok' and :'j3' = 'ok' and :'j4' = 'ok' and :'j5' = 'ok', 'setup: a person could not join');

-- The owner's board has a snapshot and history.
select pg_temp.sign_in(null);
set local role anon;
select revision as rev from public.upload_device_runtime_snapshot('AO_T25_0001', 't25-owner-token', 1,
  date_trunc('week', current_date)::date, 0, pg_temp.board_days()) \gset
reset role;

-- At least one day state and one day event in the board's active history
-- (the snapshot upload may already have written day states).
insert into public.device_day_states (device_id, local_date, is_done, effective_at, updated_from, history_era)
values (:'owner_device', current_date, true, now(), 'device', public.device_active_history_era(:'owner_device'))
on conflict do nothing;
insert into public.device_day_events (device_id, local_date, desired_state, source, device_event_id, history_era)
values (:'owner_device', current_date, true, 'device', 't25-event', public.device_active_history_era(:'owner_device'));

select pg_temp.sign_in('25000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.block_user('25000000-0000-4000-8000-00000000000e') ->> 'status' as blocked \gset
-- Positive control: the owner reads every row the requester must not.
select
  (select count(*) from public.device_runtime_snapshots where device_id = :'owner_device') as o_snapshots,
  (select count(*) from public.device_day_states where device_id = :'owner_device') as o_states,
  (select count(*) from public.device_day_events where device_id = :'owner_device') as o_events,
  (select count(*) from public.boards where owner_user_id = '25000000-0000-4000-8000-00000000000a') as o_boards \gset
reset role;
-- No client reads board_habit_eras (RLS, no policy); the rows exist.
select count(*) as o_eras from public.board_habit_eras eras join public.devices d on d.board_id = eras.board_id where d.id = :'owner_device' \gset
select pg_temp.assert(:o_snapshots = 1 and :o_states >= 1 and :o_events >= 1 and :o_boards = 1 and :o_eras >= 1,
  format('positive control: the owner does not read the rows the requester is checked against: snapshots=%s states=%s events=%s boards=%s eras=%s',
    :o_snapshots, :o_states, :o_events, :o_boards, :o_eras));

-- ---------------------------------------------------------------------------
-- The request
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('25000000-0000-4000-8000-00000000000b');
set local role authenticated;
select public.follow_person('25000000-0000-4000-8000-00000000000a') as follow_answer \gset
reset role;
select pg_temp.assert(:'follow_answer'::jsonb = '{"status": "requested"}'::jsonb, 'a follow of a by-request person did not answer requested only: ' || :'follow_answer');

-- ---------------------------------------------------------------------------
-- Nothing at board level for the requester
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('25000000-0000-4000-8000-00000000000b');
set local role authenticated;
select
  (select count(*) from public.device_memberships where device_id = :'owner_device') as r_memberships,
  (select count(*) from public.devices where id = :'owner_device') as r_devices,
  (select count(*) from public.device_runtime_snapshots where device_id = :'owner_device') as r_snapshots,
  (select count(*) from public.device_day_states where device_id = :'owner_device') as r_states,
  (select count(*) from public.device_day_events where device_id = :'owner_device') as r_events,
  (select count(*) from public.boards where owner_user_id = '25000000-0000-4000-8000-00000000000a') as r_boards,
  (select count(*) from public.board_habit_eras) as r_eras,
  (select count(*) from public.list_shared_board_history_metrics_for_user(array[:'owner_device'::uuid])) as r_metrics,
  (select count(*) from public.list_shared_board_owners(array[:'owner_device'::uuid])) as r_owner_rows,
  (select count(*) from public.device_share_requests) as r_share_requests,
  (select count(*) from public.devices(
     jsonb_populate_record(null::public.device_memberships,
       jsonb_build_object('device_id', :'owner_device', 'user_id', '25000000-0000-4000-8000-00000000000b', 'role', 'viewer', 'status', 'approved'))
   )) as r_embed \gset
select to_jsonb(f) as r_following from public.list_following() f \gset
select public.get_community_person('t25owner') as r_person \gset
select to_jsonb(s) as r_search from public.search_community('t25own') s \gset
reset role;

select pg_temp.assert(
  :r_memberships = 0 and :r_devices = 0 and :r_snapshots = 0 and :r_states = 0 and :r_events = 0
  and :r_boards = 0 and :r_eras = 0 and :r_metrics = 0 and :r_owner_rows = 0 and :r_embed = 0 and :r_share_requests = 0,
  format('a requester reads something of a by-request board: memberships=%s devices=%s snapshots=%s states=%s events=%s boards=%s eras=%s metrics=%s owner_rows=%s embed=%s share_requests=%s',
    :r_memberships, :r_devices, :r_snapshots, :r_states, :r_events, :r_boards, :r_eras, :r_metrics, :r_owner_rows, :r_embed, :r_share_requests)
);
select pg_temp.assert(
  (:'r_following'::jsonb ->> 'status') = 'requested' and (:'r_following'::jsonb -> 'board_id') = 'null'::jsonb
  and (:'r_following'::jsonb -> 'flash_enabled') = 'null'::jsonb,
  'list_following gives a requester a board id or settings: ' || :'r_following'
);
select pg_temp.assert(
  (:'r_person'::jsonb -> 'public_boards') = '[]'::jsonb
  and (:'r_person'::jsonb ->> 'has_request_boards') = 'true'
  and :'r_person' not like '%Secret habit%'
  and :'r_person' not like '%board_days%'
  and :'r_person' not like '%' || :'owner_device' || '%',
  'get_community_person shows a by-request board to a requester: ' || :'r_person'
);
select pg_temp.assert(
  :'r_search' not like '%Secret habit%' and :'r_search' not like '%' || :'owner_device' || '%'
  and (:'r_search'::jsonb ->> 'relation') = 'requested',
  'search shows a by-request board to a requester: ' || :'r_search'
);

-- Clients hold no privilege on the community tables, so nothing about a
-- request is readable or arrives over Realtime.
select pg_temp.assert(
  not has_table_privilege('authenticated', 'public.follow_requests', 'select')
  and not has_table_privilege('authenticated', 'public.board_follows', 'select')
  and not has_table_privilege('anon', 'public.follow_requests', 'select')
  and not has_table_privilege('anon', 'public.board_follows', 'select'),
  'a client role can read follow_requests or board_follows'
);
select pg_temp.assert(
  not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename in ('follow_requests', 'board_follows', 'follow_declines', 'user_blocks', 'user_reports',
                        'community_actions', 'community_settings', 'held_handles', 'reserved_handles',
                        'community_name_terms', 'community_moderation_log', 'boards')
  ),
  'a community table is in the Realtime publication'
);

-- ---------------------------------------------------------------------------
-- No flash for a requester
-- ---------------------------------------------------------------------------

update public.devices set last_seen_at = now() where id in (:'owner_device', :'requester_device');

select pg_temp.as_service();
set local role service_role;
select public.queue_friend_celebration_from_device('AO_T25_0001', 't25-owner-token', current_date,
  date_trunc('week', current_date)::date, 0, 5, pg_temp.board_days(), 'classic') as flash_before \gset
reset role;
-- The board itself (its credential, as the firmware calls) learns no count.
select pg_temp.sign_in(null);
set local role anon;
select public.queue_friend_celebration_from_device('AO_T25_0001', 't25-owner-token', current_date,
  date_trunc('week', current_date)::date, 0, 5, pg_temp.board_days(), 'classic', '{}'::jsonb, 'as-board') as flash_as_board \gset
reset role;
select pg_temp.assert(not (:'flash_as_board'::jsonb ? 'queued_count'), 'the flash answer tells the board how many followers are online: ' || :'flash_as_board');
select pg_temp.assert(
  (select count(*) from public.device_commands where device_id = :'requester_device' and kind = 'play_friend_celebration') = 0,
  'a flash command was queued for a requester'
);

-- ---------------------------------------------------------------------------
-- Same answer for every refusal
-- ---------------------------------------------------------------------------

-- A declined request starts the cooldown: use the stranger for that.
select pg_temp.sign_in('25000000-0000-4000-8000-00000000000c');
set local role authenticated;
select public.follow_person('25000000-0000-4000-8000-00000000000a') ->> 'status' as stranger_first \gset
reset role;
select pg_temp.sign_in('25000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.decline_follow_request('25000000-0000-4000-8000-00000000000c') ->> 'status' as declined \gset
reset role;

select pg_temp.sign_in('25000000-0000-4000-8000-00000000000c');
set local role authenticated;
select public.follow_person('25000000-0000-4000-8000-00000000000a') as a_cooldown \gset
select public.follow_person('25000000-0000-4000-8000-00000000000d') as a_private \gset
select public.follow_person('25000000-0000-4000-8000-0000000000ff') as a_unknown \gset
select public.follow_person('25000000-0000-4000-8000-00000000000c') as a_self \gset
reset role;
select pg_temp.sign_in('25000000-0000-4000-8000-00000000000e');
set local role authenticated;
select public.follow_person('25000000-0000-4000-8000-00000000000a') as a_blocked \gset
reset role;

select pg_temp.assert(:'stranger_first' = 'requested' and :'declined' = 'ok', 'setup: the decline did not happen');
select pg_temp.assert(
  :'a_cooldown'::jsonb = '{"status": "unavailable"}'::jsonb
  and :'a_private'::jsonb = '{"status": "unavailable"}'::jsonb
  and :'a_unknown'::jsonb = '{"status": "unavailable"}'::jsonb
  and :'a_self'::jsonb = '{"status": "unavailable"}'::jsonb
  and :'a_blocked'::jsonb = '{"status": "unavailable"}'::jsonb,
  format('refusals differ: cooldown=%s private=%s unknown=%s self=%s blocked=%s', :'a_cooldown', :'a_private', :'a_unknown', :'a_self', :'a_blocked')
);

-- The blocked person, the private person and an unknown id are not found.
select pg_temp.sign_in('25000000-0000-4000-8000-00000000000e');
set local role authenticated;
select count(*) as blocked_search from public.search_community('t25owner') \gset
select public.get_community_person('t25owner') is null as blocked_person_hidden \gset
reset role;
select pg_temp.assert(:blocked_search = 0 and :'blocked_person_hidden' = 't', 'a blocked person can still find the owner');

-- ---------------------------------------------------------------------------
-- Legitimate path: approval opens the board, and its flash
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('25000000-0000-4000-8000-00000000000a');
set local role authenticated;
select count(*) as owner_sees_request from public.list_incoming_follow_requests() where requester_user_id = '25000000-0000-4000-8000-00000000000b' \gset
select public.approve_follow_request('25000000-0000-4000-8000-00000000000b') ->> 'status' as approved \gset
reset role;
select pg_temp.assert(:owner_sees_request = 1 and :'approved' = 'approved', 'legitimate path broken: the owner could not see or approve the request');

-- Community second review, N2: an approved community follower reads the
-- board through list_following_boards only. The direct paths stay empty
-- (the grant is there: the projection wrote a via_community viewer row).
select pg_temp.sign_in('25000000-0000-4000-8000-00000000000b');
set local role authenticated;
select
  (select count(*) from public.device_memberships where device_id = :'owner_device') as f_memberships,
  (select count(*) from public.device_runtime_snapshots where device_id = :'owner_device') as f_snapshots,
  (select count(*) from public.device_day_states where device_id = :'owner_device') as f_states,
  (select count(*) from public.device_day_events where device_id = :'owner_device') as f_events,
  (select count(*) from public.list_shared_board_history_metrics_for_user(array[:'owner_device'::uuid])) as f_metrics,
  (select count(*) from public.list_shared_board_owners(array[:'owner_device'::uuid])) as f_owners \gset
select coalesce((select habit_name from public.list_following_boards()), '') as f_habit,
  coalesce((select jsonb_array_length(board_days) from public.list_following_boards()), 0) as f_weeks \gset
reset role;
select pg_temp.assert(
  (select count(*) from public.device_memberships
   where device_id = :'owner_device' and user_id = '25000000-0000-4000-8000-00000000000b'
     and role = 'viewer' and status = 'approved' and via_community) = 1,
  'setup: approval did not project a community viewer row');
select pg_temp.assert(:f_memberships = 0 and :f_snapshots = 0 and :f_states = 0 and :f_events = 0 and :f_metrics = 0 and :f_owners = 0,
  format('an approved community follower still reads the board directly: memberships=%s snapshots=%s states=%s events=%s metrics=%s owners=%s',
    :f_memberships, :f_snapshots, :f_states, :f_events, :f_metrics, :f_owners));
select pg_temp.assert(:'f_habit' = 'Secret habit' and :f_weeks = 21,
  format('legitimate path broken after approval: list_following_boards habit=%s weeks=%s', :'f_habit', :f_weeks));

-- A community follow does not flash until the follower turns it on.
select pg_temp.as_service();
set local role service_role;
select public.queue_friend_celebration_from_device('AO_T25_0001', 't25-owner-token', current_date,
  date_trunc('week', current_date)::date, 0, 5, pg_temp.board_days(), 'classic', '{}'::jsonb, 'before-opt-in') is not null as q1 \gset
reset role;
select pg_temp.assert(
  (select count(*) from public.device_commands where device_id = :'requester_device' and kind = 'play_friend_celebration') = 0,
  'a community follow flashed before the follower turned flashes on'
);

select pg_temp.sign_in('25000000-0000-4000-8000-00000000000b');
set local role authenticated;
select public.set_follow_flash(board_id, true) ->> 'flash_enabled' as opted_in
from public.list_following() where status = 'following' \gset
reset role;

select pg_temp.as_service();
set local role service_role;
select public.queue_friend_celebration_from_device('AO_T25_0001', 't25-owner-token', current_date,
  date_trunc('week', current_date)::date, 0, 5, pg_temp.board_days(), 'classic', '{}'::jsonb, 'after-approval') is not null as q2 \gset
reset role;
select pg_temp.assert(:'opted_in' = 'true'
  and (select count(*) from public.device_commands where device_id = :'requester_device' and kind = 'play_friend_celebration') = 1,
  'legitimate path broken: an approved follower who turned flashes on got no flash');

rollback;
