-- Community confirmation review (B, C). approve_follow_request on a request
-- that came with a share code (legacy_board_id) from someone who already
-- follows that board through the community turns the follow into a
-- share-code one, as approve_device_view_request does; both keep the
-- follower's own flash choice.
--
-- Fails if: the approval grants nothing and leaves the community follow
-- (the share-code route closed with nothing granted); the follow is not
-- legacy afterwards; flashes are turned on without the follower's choice,
-- or turned off when the follower had them on.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.try_as(p_user uuid, p_sql text)
returns text language plpgsql as $$
declare
  result text;
begin
  perform set_config('request.jwt.claim.sub', p_user::text, true),
    set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    execute p_sql into result;
  exception when others then
    result := 'error ' || sqlstate || ': ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

-- o owns a public board; c (flashes off) and d (flashes on) follow it
-- through the community, then ask with its share code.
insert into auth.users (id, email, aud, role) values
  ('70000000-0000-4000-8000-00000000000a', 't70-o@example.test', 'authenticated', 'authenticated'),
  ('70000000-0000-4000-8000-00000000000c', 't70-c@example.test', 'authenticated', 'authenticated'),
  ('70000000-0000-4000-8000-00000000000d', 't70-d@example.test', 'authenticated', 'authenticated');
select id as d1 from public.register_factory_device('AO_T70_0001', 't70-token-1') \gset
select public.claim_device_for_user('70000000-0000-4000-8000-00000000000a', 'AO_T70_0001') is not null as c1 \gset
select board_id as b1 from public.devices where id = :'d1' \gset
select pg_temp.try_as('70000000-0000-4000-8000-00000000000a', $$select (public.join_community('t70o', 'Owner', true) ->> 'status') || '/' || (public.set_board_visibility('$$ || :'d1' || $$', 'public') ->> 'visibility')$$) as s1 \gset
select pg_temp.try_as('70000000-0000-4000-8000-00000000000a', $$select code from public.rotate_device_share_code('$$ || :'d1' || $$')$$) as code \gset
select pg_temp.try_as('70000000-0000-4000-8000-00000000000c', $$select (public.join_community('t70c', 'C', true) ->> 'status') || '/' || (public.follow_person('70000000-0000-4000-8000-00000000000a') ->> 'status') || '/' || (public.set_follow_flash('$$ || :'b1' || $$', false) is not null)$$) as s2 \gset
select pg_temp.try_as('70000000-0000-4000-8000-00000000000d', $$select (public.join_community('t70d', 'D', true) ->> 'status') || '/' || (public.follow_person('70000000-0000-4000-8000-00000000000a') ->> 'status') || '/' || (public.set_follow_flash('$$ || :'b1' || $$', true) is not null)$$) as s3 \gset
select pg_temp.try_as('70000000-0000-4000-8000-00000000000c', $$select status::text from public.request_device_view_access('$$ || :'code' || $$')$$) as c_asked \gset
select pg_temp.try_as('70000000-0000-4000-8000-00000000000d', $$select status::text from public.request_device_view_access('$$ || :'code' || $$')$$) as d_asked \gset
select pg_temp.assert(:'s1' = 'ok/public' and :'s2' = 'ok/following/true' and :'s3' = 'ok/following/true' and :'c_asked' = 'pending' and :'d_asked' = 'pending',
  format('setup failed: %s %s %s %s %s', :'s1', :'s2', :'s3', :'c_asked', :'d_asked'));
select pg_temp.assert(
  (select count(*) from public.follow_requests where owner_user_id = '70000000-0000-4000-8000-00000000000a' and legacy_board_id = :'b1') = 2,
  'setup: both requests should carry the share-code board');

-- c through the community request list, d through the share-code list.
select pg_temp.try_as('70000000-0000-4000-8000-00000000000a', $$select public.approve_follow_request('70000000-0000-4000-8000-00000000000c')::text$$) as c_approved \gset
select pg_temp.try_as('70000000-0000-4000-8000-00000000000a',
  $$select (public.approve_device_view_request(id)).status::text from public.device_share_requests where requester_user_id = '70000000-0000-4000-8000-00000000000d' and status = 'pending'$$) as d_approved \gset

select pg_temp.assert(
  (:'c_approved')::jsonb ->> 'status' = 'approved' and ((:'c_approved')::jsonb ->> 'granted_boards')::integer >= 1
  and (select source || ':' || flash_enabled from public.board_follows where follower_user_id = '70000000-0000-4000-8000-00000000000c' and board_id = :'b1') = 'legacy:false'
  and (select not via_community and not celebration_enabled from public.device_memberships where device_id = :'d1' and user_id = '70000000-0000-4000-8000-00000000000c'),
  'approve_follow_request did not turn the community follow into a share-code one, or changed its flash: ' || :'c_approved');
select pg_temp.assert(
  :'d_approved' = 'approved'
  and (select source || ':' || flash_enabled from public.board_follows where follower_user_id = '70000000-0000-4000-8000-00000000000d' and board_id = :'b1') = 'legacy:true'
  and (select not via_community and celebration_enabled from public.device_memberships where device_id = :'d1' and user_id = '70000000-0000-4000-8000-00000000000d'),
  'approve_device_view_request did not keep the follower''s flashes on: ' || :'d_approved');

rollback;
