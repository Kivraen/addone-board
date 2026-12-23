-- C1. The legacy bridge and app v1.0.2.
--
-- Fails if:
--   * the bridge changes any existing relationship (same people, same rows,
--     same approval times and settings), makes anybody findable or joined, or
--     opens any board;
--   * the bridge runs over a board whose devices disagree about its viewers
--     (it must refuse, not merge);
--   * a share-code RPC of app v1.0.2 stops working or leaves the follow
--     tables out of step with the viewer rows (request, approve, reject,
--     celebration settings, revoke, leave);
--   * a query app v1.0.2 makes changes shape (the owned and shared board
--     loads with the devices()/boards embed, owners, viewers, requests,
--     share code, own profile).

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

-- Projection == follows, for every device with an owner and a board.
create function pg_temp.projection_consistent()
returns boolean language sql as $$
  select not exists (
    select 1
    from public.devices devices
    join public.device_memberships owners
      on owners.device_id = devices.id and owners.role = 'owner' and owners.status = 'approved'
    where devices.board_id is not null
      and (
        select coalesce(array_agg(m.user_id order by m.user_id), '{}')
        from public.device_memberships m
        where m.device_id = devices.id and m.role = 'viewer' and m.status = 'approved'
      ) is distinct from (
        select coalesce(array_agg(g.follower_user_id order by g.follower_user_id), '{}')
        from public.board_grant_set(devices.board_id, owners.user_id) g
      )
  );
$$;

-- o: owner of two boards; v: legacy viewer; w: second legacy viewer;
-- p: legacy pending requester; s: new share-code requester
insert into auth.users (id, email, aud, role) values
  ('29000000-0000-4000-8000-00000000000a', 't29-owner@example.test', 'authenticated', 'authenticated'),
  ('29000000-0000-4000-8000-00000000000b', 't29-viewer@example.test', 'authenticated', 'authenticated'),
  ('29000000-0000-4000-8000-00000000000c', 't29-viewer-two@example.test', 'authenticated', 'authenticated'),
  ('29000000-0000-4000-8000-00000000000d', 't29-pending@example.test', 'authenticated', 'authenticated'),
  ('29000000-0000-4000-8000-00000000000e', 't29-new-requester@example.test', 'authenticated', 'authenticated');

select id as d1 from public.register_factory_device('AO_T29_0001', 't29-one', 'Run') \gset
select id as d2 from public.register_factory_device('AO_T29_0002', 't29-two', 'Read') \gset
select public.claim_device_for_user('29000000-0000-4000-8000-00000000000a', 'AO_T29_0001') is not null as c1 \gset
select public.claim_device_for_user('29000000-0000-4000-8000-00000000000a', 'AO_T29_0002') is not null as c2 \gset
select board_id as b1 from public.devices where id = :'d1' \gset

-- Today's state, written the way the pre-C1 RPCs wrote it (no follow rows).
insert into public.device_memberships (device_id, user_id, role, status, approved_by_user_id, approved_at,
  celebration_enabled, celebration_transition, celebration_transition_speed, celebration_dwell_seconds)
values
  (:'d1', '29000000-0000-4000-8000-00000000000b', 'viewer', 'approved', '29000000-0000-4000-8000-00000000000a', now() - interval '40 days', false, 'matrix_rain', 'slow', 30),
  (:'d1', '29000000-0000-4000-8000-00000000000c', 'viewer', 'approved', '29000000-0000-4000-8000-00000000000a', now() - interval '20 days', true, 'column_wipe', 'balanced', 15),
  (:'d2', '29000000-0000-4000-8000-00000000000c', 'viewer', 'revoked', '29000000-0000-4000-8000-00000000000a', now() - interval '10 days', true, 'column_wipe', 'balanced', 15);
insert into public.device_share_codes (device_id, code) values (:'d1', 'TWNINEAA'), (:'d2', 'TWNINEBB')
on conflict (device_id) do update set code = excluded.code, is_active = true, expires_at = null;
insert into public.device_share_requests (device_id, requester_user_id, status)
values (:'d2', '29000000-0000-4000-8000-00000000000d', 'pending');

create temp table before_memberships as
select id, device_id, user_id, role, status, approved_by_user_id, approved_at, updated_at,
       celebration_enabled, celebration_transition, celebration_transition_speed, celebration_dwell_seconds
from public.device_memberships;

-- ---------------------------------------------------------------------------
-- The bridge
-- ---------------------------------------------------------------------------

select public.community_bridge_legacy_relationships() as bridge \gset

select pg_temp.assert(
  not exists (
    (select id, device_id, user_id, role, status, approved_by_user_id, approved_at, updated_at,
            celebration_enabled, celebration_transition, celebration_transition_speed, celebration_dwell_seconds
     from public.device_memberships)
    except
    (select * from before_memberships)
  )
  and (select count(*) from public.device_memberships) = (select count(*) from before_memberships),
  'the bridge changed a membership row'
);
select pg_temp.assert(
  (select count(*) from public.board_follows where board_id = :'b1' and source = 'legacy') = 2
  and (select flash_enabled = false and flash_transition = 'matrix_rain' and flash_dwell_seconds = 30
       from public.board_follows where follower_user_id = '29000000-0000-4000-8000-00000000000b'),
  'the bridge did not copy each viewer, with their settings, into board_follows: ' || :'bridge'
);
select pg_temp.assert(
  (select count(*) from public.follow_requests
   where requester_user_id = '29000000-0000-4000-8000-00000000000d'
     and owner_user_id = '29000000-0000-4000-8000-00000000000a'
     and legacy_board_id = (select board_id from public.devices where id = :'d2')) = 1,
  'the bridge did not copy the pending share request'
);
select pg_temp.assert(
  (select count(*) from public.profiles where community_joined_at is not null) = 0
  and (select count(*) from public.boards where visibility <> 'private') = 0,
  'the bridge joined somebody or opened a board'
);
select pg_temp.assert(pg_temp.projection_consistent(), 'after the bridge the viewer rows and the follows disagree');

-- A second run changes nothing.
select public.community_bridge_legacy_relationships() ->> 'follows_added' as second_run \gset
select pg_temp.assert(:'second_run' = '0', 'the bridge is not idempotent');

-- Nobody is findable.
select pg_temp.sign_in('29000000-0000-4000-8000-00000000000e');
set local role authenticated;
select public.join_community('t29_new', 'New', true) ->> 'status' as joined_new \gset
select count(*) as found from public.search_community('t29') where user_id <> auth.uid() \gset
select count(*) as everyone from public.list_community_boards() \gset
reset role;
select pg_temp.assert(:found = 0 and :everyone = 0, 'a legacy person or board became findable');

-- ---------------------------------------------------------------------------
-- App v1.0.2 queries keep their shape and answers
-- ---------------------------------------------------------------------------

-- Shared boards: device_memberships?select=id,device_id,celebration_*,device:devices(*, board:boards(history_era_started_at))
select pg_temp.sign_in('29000000-0000-4000-8000-00000000000b');
set local role authenticated;
select
  count(*) as shared_rows,
  bool_and(device.name = 'Run' and device.hardware_uid is null) as shared_masked,
  bool_and(not m.celebration_enabled and m.celebration_transition = 'matrix_rain') as shared_prefs
from public.device_memberships m
cross join lateral public.devices(m) device
where m.user_id = '29000000-0000-4000-8000-00000000000b' and m.role = 'viewer' and m.status = 'approved' \gset
select count(*) as owner_rows from public.list_shared_board_owners(array[:'d1'::uuid]) \gset
select count(*) as viewer_sees_owner_profile from public.profiles where user_id = '29000000-0000-4000-8000-00000000000a' \gset
reset role;
select pg_temp.assert(:shared_rows = 1 and :'shared_masked' = 't' and :'shared_prefs' = 't' and :owner_rows = 1 and :viewer_sees_owner_profile = 1,
  'legitimate path broken: a legacy viewer''s Friends load changed');

-- Owned boards, sharing panel.
select pg_temp.sign_in('29000000-0000-4000-8000-00000000000a');
set local role authenticated;
select count(*) as owned_rows
from public.device_memberships m
cross join lateral public.devices(m) device
where m.user_id = '29000000-0000-4000-8000-00000000000a' and m.role = 'owner' and m.status = 'approved'
  and device.hardware_uid is not null \gset
select count(*) as viewers_listed from public.list_device_viewers(:'d1') \gset
select count(*) as requests_listed from public.list_device_share_requests(:'d2') \gset
select count(*) as share_code_rows from public.device_share_codes where device_id = :'d1' \gset
select id as pending_request_id from public.device_share_requests where device_id = :'d2' and status = 'pending' \gset
reset role;
select pg_temp.assert(:owned_rows = 2 and :viewers_listed = 2 and :requests_listed = 1 and :share_code_rows = 1,
  format('legitimate path broken: owner panel owned=%s viewers=%s requests=%s code=%s', :owned_rows, :viewers_listed, :requests_listed, :share_code_rows));

-- ---------------------------------------------------------------------------
-- Share-code RPCs keep the new tables in step
-- ---------------------------------------------------------------------------

-- Approve the legacy request: the projection writes the viewer row.
select pg_temp.sign_in('29000000-0000-4000-8000-00000000000a');
set local role authenticated;
select status as approve_status from public.approve_device_view_request(:'pending_request_id') \gset
reset role;
select pg_temp.assert(:'approve_status' = 'approved'
  and (select status = 'approved' and approved_by_user_id = '29000000-0000-4000-8000-00000000000a' and approved_at is not null
       from public.device_memberships where device_id = :'d2' and user_id = '29000000-0000-4000-8000-00000000000d')
  and (select count(*) from public.follow_requests where requester_user_id = '29000000-0000-4000-8000-00000000000d') = 0,
  'approve_device_view_request did not grant through the projection');
select pg_temp.assert(pg_temp.projection_consistent(), 'after a legacy approve the viewer rows and the follows disagree');

-- A new share-code request writes a follow request; reject drops it.
select pg_temp.sign_in('29000000-0000-4000-8000-00000000000e');
set local role authenticated;
select id as new_request_id, status as new_request_status from public.request_device_view_access('twnineaa') \gset
reset role;
select pg_temp.assert(:'new_request_status' = 'pending'
  and (select legacy_board_id = :'b1'::uuid from public.follow_requests where requester_user_id = '29000000-0000-4000-8000-00000000000e'),
  'request_device_view_access did not record the follow request');
select pg_temp.sign_in('29000000-0000-4000-8000-00000000000a');
set local role authenticated;
select status as reject_status from public.reject_device_view_request(:'new_request_id') \gset
reset role;
select pg_temp.assert(:'reject_status' = 'rejected'
  and (select count(*) from public.follow_requests where requester_user_id = '29000000-0000-4000-8000-00000000000e') = 0,
  'reject_device_view_request left the follow request');

-- Celebration settings through the legacy RPC reach board_follows, so the
-- projection never puts the old value back.
select id as v_membership from public.device_memberships where device_id = :'d1' and user_id = '29000000-0000-4000-8000-00000000000b' \gset
select pg_temp.sign_in('29000000-0000-4000-8000-00000000000b');
set local role authenticated;
select celebration_enabled as legacy_pref from public.set_shared_board_celebration_preferences(
  p_device_id => :'d1', p_membership_id => :'v_membership', p_enabled => true, p_transition => 'venetian',
  p_transition_speed => 'fast', p_dwell_seconds => 20) \gset
reset role;
select public.sync_board_grants(:'d1') as resync \gset
select pg_temp.assert(:'legacy_pref' = 't'
  and (select flash_enabled and flash_transition = 'venetian' and flash_dwell_seconds = 20 from public.board_follows
       where follower_user_id = '29000000-0000-4000-8000-00000000000b' and board_id = :'b1')
  and (select celebration_enabled and celebration_transition = 'venetian' from public.device_memberships where id = :'v_membership'),
  'a celebration choice made with the legacy RPC was lost to the projection');

-- Revoke and leave remove the follow, and the viewer row with it.
select id as w_membership from public.device_memberships where device_id = :'d1' and user_id = '29000000-0000-4000-8000-00000000000c' \gset
select pg_temp.sign_in('29000000-0000-4000-8000-00000000000a');
set local role authenticated;
select status as revoke_status from public.revoke_device_viewer_membership(:'d1', :'w_membership') \gset
reset role;
select pg_temp.sign_in('29000000-0000-4000-8000-00000000000b');
set local role authenticated;
select status as leave_status from public.leave_shared_board(:'d1', :'v_membership') \gset
reset role;
select pg_temp.assert(:'revoke_status' = 'revoked' and :'leave_status' = 'revoked'
  and (select count(*) from public.board_follows where board_id = :'b1') = 0,
  'revoke or leave left a follow behind: ' || :'revoke_status' || ' / ' || :'leave_status');
select pg_temp.assert(pg_temp.projection_consistent(), 'after revoke and leave the viewer rows and the follows disagree');

-- An unrelated later sync does not bring them back.
update public.device_memberships set reminder_enabled = true where device_id = :'d1' and role = 'owner';
select public.sync_board_grants(:'d1') as resync2 \gset
select pg_temp.assert(
  (select count(*) from public.device_memberships where device_id = :'d1' and role = 'viewer' and status = 'approved') = 0,
  'a removed viewer came back on a later sync'
);

-- ---------------------------------------------------------------------------
-- The bridge refuses a board its devices disagree about
-- ---------------------------------------------------------------------------

update public.devices set board_id = :'b1' where id = :'d2';
-- d2 has p as viewer (from the approve above, now on board b1 by hand), d1 has none.
delete from public.board_follows;
insert into public.device_memberships (device_id, user_id, role, status)
values (:'d2', '29000000-0000-4000-8000-00000000000c', 'viewer', 'approved')
on conflict (device_id, user_id) do update set status = 'approved';
do $$
begin
  perform public.community_bridge_legacy_relationships();
  perform set_config('t29.conflict', 'ran', true);
exception when others then
  perform set_config('t29.conflict', sqlerrm, true);
end;
$$;
select pg_temp.assert(current_setting('t29.conflict') like 'Legacy bridge refused:%', 'the bridge merged two devices'' different viewers: ' || current_setting('t29.conflict'));

rollback;
