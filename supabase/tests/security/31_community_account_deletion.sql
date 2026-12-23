-- C1. Account deletion clears the community.
--
-- Fails if, after the deletion request's scrub: a follow by or of the person,
-- a request or decline either way, a block either way or a rate-limit row is
-- left; a follower still sees the person's board; the person is still
-- joined, findable or has a non-private board; the handle can be taken by
-- someone else within 30 days.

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

-- x: the person deleting their account; f: follows x; o: x follows o;
-- r: requests x; q: x requests q; k: x blocked k
insert into auth.users (id, email, aud, role) values
  ('31000000-0000-4000-8000-00000000000a', 't31-leaver@example.test', 'authenticated', 'authenticated'),
  ('31000000-0000-4000-8000-00000000000b', 't31-follower@example.test', 'authenticated', 'authenticated'),
  ('31000000-0000-4000-8000-00000000000c', 't31-followed@example.test', 'authenticated', 'authenticated'),
  ('31000000-0000-4000-8000-00000000000d', 't31-requester@example.test', 'authenticated', 'authenticated'),
  ('31000000-0000-4000-8000-00000000000e', 't31-requested@example.test', 'authenticated', 'authenticated'),
  ('31000000-0000-4000-8000-00000000000f', 't31-blocked@example.test', 'authenticated', 'authenticated');

select id as x_device from public.register_factory_device('AO_T31_000X', 't31-x') \gset
select id as o_device from public.register_factory_device('AO_T31_000O', 't31-o') \gset
select id as q_device from public.register_factory_device('AO_T31_000Q', 't31-q') \gset
select public.claim_device_for_user('31000000-0000-4000-8000-00000000000a', 'AO_T31_000X') is not null as c1 \gset
select public.claim_device_for_user('31000000-0000-4000-8000-00000000000c', 'AO_T31_000O') is not null as c2 \gset
select public.claim_device_for_user('31000000-0000-4000-8000-00000000000e', 'AO_T31_000Q') is not null as c3 \gset
select board_id as x_board from public.devices where id = :'x_device' \gset

do $$
declare
  person text;
begin
  foreach person in array array['a', 'b', 'c', 'd', 'e', 'f'] loop
    perform pg_temp.sign_in(('31000000-0000-4000-8000-00000000000' || person)::uuid);
    set local role authenticated;
    perform public.join_community(case when person = 'a' then 'leaver' else 't31_' || person end, 'Person ' || person, true);
    reset role;
  end loop;
end;
$$;

select pg_temp.sign_in('31000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.set_board_visibility(:'x_device', 'by_request') ->> 'visibility' as xv \gset
reset role;
select pg_temp.sign_in('31000000-0000-4000-8000-00000000000c');
set local role authenticated;
select public.set_board_visibility(:'o_device', 'public') ->> 'visibility' as ov \gset
reset role;
select pg_temp.sign_in('31000000-0000-4000-8000-00000000000e');
set local role authenticated;
select public.set_board_visibility(:'q_device', 'by_request') ->> 'visibility' as qv \gset
reset role;

-- f is approved on x's board; r is pending; x follows o, requests q, blocks k.
select pg_temp.sign_in('31000000-0000-4000-8000-00000000000b');
set local role authenticated;
select public.follow_person('31000000-0000-4000-8000-00000000000a') ->> 'status' as f_req \gset
reset role;
select pg_temp.sign_in('31000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.approve_follow_request('31000000-0000-4000-8000-00000000000b') ->> 'status' as f_ok \gset
select public.follow_person('31000000-0000-4000-8000-00000000000c') ->> 'status' as x_follows \gset
select public.follow_person('31000000-0000-4000-8000-00000000000e') ->> 'status' as x_requests \gset
select public.block_user('31000000-0000-4000-8000-00000000000f') ->> 'status' as x_blocks \gset
reset role;
select pg_temp.sign_in('31000000-0000-4000-8000-00000000000d');
set local role authenticated;
select public.follow_person('31000000-0000-4000-8000-00000000000a') ->> 'status' as r_req \gset
reset role;
select pg_temp.sign_in('31000000-0000-4000-8000-00000000000e');
set local role authenticated;
select public.decline_follow_request('31000000-0000-4000-8000-00000000000a') ->> 'status' as q_declines \gset
reset role;

select pg_temp.assert(:'f_ok' = 'approved' and :'x_follows' = 'following' and :'x_requests' = 'requested' and :'r_req' = 'requested' and :'q_declines' = 'ok',
  'setup: the relationships were not all created');
select pg_temp.assert(
  (select status from public.device_memberships where device_id = :'x_device' and user_id = '31000000-0000-4000-8000-00000000000b') = 'approved',
  'setup: the follower has no grant'
);

-- ---------------------------------------------------------------------------
-- The deletion request's scrub
-- ---------------------------------------------------------------------------

select public.scrub_user_for_pending_deletion('31000000-0000-4000-8000-00000000000a') is null as scrubbed \gset

select pg_temp.assert(
  (select count(*) from public.board_follows where follower_user_id = '31000000-0000-4000-8000-00000000000a' or board_id = :'x_board') = 0,
  'a follow by or of the deleted person is left'
);
select pg_temp.assert(
  (select count(*) from public.follow_requests where '31000000-0000-4000-8000-00000000000a' in (requester_user_id, owner_user_id)) = 0
  and (select count(*) from public.follow_declines where '31000000-0000-4000-8000-00000000000a' in (requester_user_id, owner_user_id)) = 0
  and (select count(*) from public.user_blocks where '31000000-0000-4000-8000-00000000000a' in (blocker_user_id, blocked_user_id)) = 0
  and (select count(*) from public.community_actions where user_id = '31000000-0000-4000-8000-00000000000a') = 0,
  'a request, decline, block or rate-limit row of the deleted person is left'
);
select pg_temp.assert(
  (select count(*) from public.device_memberships where device_id = :'x_device' and role = 'viewer' and status = 'approved') = 0
  and (select count(*) from public.device_memberships where device_id = :'o_device' and user_id = '31000000-0000-4000-8000-00000000000a' and status = 'approved') = 0,
  'a viewer grant to or from the deleted person is left'
);
select pg_temp.assert(
  (select community_joined_at is null and username is null from public.profiles where user_id = '31000000-0000-4000-8000-00000000000a')
  and (select count(*) from public.boards where owner_user_id = '31000000-0000-4000-8000-00000000000a' and visibility <> 'private') = 0,
  'the deleted person is still joined, has a handle, or has a shared board'
);

-- The handle is held: nobody can take it and pose as them.
select pg_temp.sign_in('31000000-0000-4000-8000-00000000000d');
set local role authenticated;
select public.update_community_profile('leaver', null) ->> 'status' as take_handle \gset
select count(*) as found from public.search_community('leaver') \gset
reset role;
select pg_temp.assert(:'take_handle' = 'handle_unavailable', 'the deleted person''s handle was taken at once: ' || :'take_handle');
select pg_temp.assert(:found = 0, 'the deleted person is still found by search');
select pg_temp.assert(
  (select held_until > now() + interval '29 days' from public.held_handles where handle = 'leaver'),
  'the handle is not held for 30 days'
);

rollback;
