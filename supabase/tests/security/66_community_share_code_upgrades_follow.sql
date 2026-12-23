-- Community third review. A person who follows a board through the
-- community and then asks with that board's share code (app v1.0.2) becomes
-- a share-code follower when the owner approves: the follow turns legacy,
-- so the old app shows the board, and keeps the follower's own flash
-- choice (confirmation review: never turned on without them).
--
-- Fails if: the share-code request is refused as "already linked"; the
-- approval leaves the follow a community one (the old app would show
-- nothing), or changes the follower's flash choice; the viewer row stays
-- via_community; the person cannot read the board directly afterwards; the
-- board stays in list_following_boards (community cards).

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

insert into auth.users (id, email, aud, role) values
  ('66000000-0000-4000-8000-00000000000a', 't66-o@example.test', 'authenticated', 'authenticated'),
  ('66000000-0000-4000-8000-00000000000c', 't66-c@example.test', 'authenticated', 'authenticated');
select id as d1 from public.register_factory_device('AO_T66_0001', 't66-token-1', 'Morning run') \gset
select public.claim_device_for_user('66000000-0000-4000-8000-00000000000a', 'AO_T66_0001') is not null as c1 \gset
select board_id as b1 from public.devices where id = :'d1' \gset
select pg_temp.try_as('66000000-0000-4000-8000-00000000000a', $$select (public.join_community('t66o', 'Owner', true) ->> 'status') || '/' || (public.set_board_visibility('$$ || :'d1' || $$', 'public') ->> 'visibility')$$) as s1 \gset
select pg_temp.try_as('66000000-0000-4000-8000-00000000000a', $$select code from public.rotate_device_share_code('$$ || :'d1' || $$')$$) as code \gset
select pg_temp.try_as('66000000-0000-4000-8000-00000000000c', $$select (public.join_community('t66c', 'Follower', true) ->> 'status') || '/' || (public.follow_person('66000000-0000-4000-8000-00000000000a') ->> 'status') || '/' || (public.set_follow_flash('$$ || :'b1' || $$', false) is not null)$$) as s2 \gset
select pg_temp.assert(:'s1' = 'ok/public' and :'s2' = 'ok/following/true', format('setup failed: %s %s', :'s1', :'s2'));
select pg_temp.assert(
  (select source || ':' || flash_enabled from public.board_follows where follower_user_id = '66000000-0000-4000-8000-00000000000c') = 'community:false'
  and (select via_community from public.device_memberships where device_id = :'d1' and user_id = '66000000-0000-4000-8000-00000000000c'),
  'setup: a community follow with flashes off expected');

-- The follower asks with the share code (the old app's path).
select pg_temp.try_as('66000000-0000-4000-8000-00000000000c', $$select status::text from public.request_device_view_access('$$ || :'code' || $$')$$) as asked \gset
select pg_temp.assert(:'asked' = 'pending', 'a community follower could not ask with the share code: ' || :'asked');

select pg_temp.try_as('66000000-0000-4000-8000-00000000000a',
  $$select public.approve_device_view_request(id)::text from public.device_share_requests where requester_user_id = '66000000-0000-4000-8000-00000000000c' and status = 'pending'$$) as approved \gset
select pg_temp.assert(
  (select source || ':' || flash_enabled from public.board_follows where follower_user_id = '66000000-0000-4000-8000-00000000000c') = 'legacy:false'
  and (select (not via_community) and not celebration_enabled and status = 'approved'
       from public.device_memberships where device_id = :'d1' and user_id = '66000000-0000-4000-8000-00000000000c'),
  'the share-code approval did not turn the community follow into a share-code one: ' || :'approved');

-- The old app's read (the devices(device_memberships) embed) now sees the
-- board; the community cards no longer
-- list it.
select pg_temp.try_as('66000000-0000-4000-8000-00000000000c',
  $$select count(*)::text from public.device_memberships m cross join lateral public.devices(m) d where m.user_id = auth.uid() and m.role = 'viewer' and d.name = 'Morning run'$$) as direct_read \gset
select pg_temp.try_as('66000000-0000-4000-8000-00000000000c',
  $$select count(*)::text from public.list_following_boards()$$) as cards \gset
select pg_temp.assert(:'direct_read' = '1' and :'cards' = '0',
  format('after the upgrade: direct read %s, community cards %s', :'direct_read', :'cards'));

rollback;
