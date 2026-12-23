-- Community second review, N6. A community request does not become a
-- share-code (legacy) grant when the requester also uses a share code
-- later: the community request stays a community request, approving it
-- gives community follows only (flash off, no profile rows), and the
-- legacy grant comes only through the share-code approval.
--
-- Fails if: the open community request picks up the share-code board
-- (legacy_board_id) or approving it creates a legacy follow, a flashing
-- follow or a profile-row grant. Also checks the share-code paths: a
-- request made with the share code alone still shows "with your code" and
-- its approval grants the legacy follow; approve_device_view_request still
-- grants it.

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

-- o: owner with a by-request board (b1) and a private one (b2, share code);
-- c: asks through the community, then uses the code; s: uses the code only.
insert into auth.users (id, email, aud, role) values
  ('55000000-0000-4000-8000-00000000000a', 't55-o@example.test', 'authenticated', 'authenticated'),
  ('55000000-0000-4000-8000-00000000000b', 't55-c@example.test', 'authenticated', 'authenticated'),
  ('55000000-0000-4000-8000-00000000000c', 't55-s@example.test', 'authenticated', 'authenticated');

select id as d1 from public.register_factory_device('AO_T55_0001', 't55-token-1', 'Open habit') \gset
select id as d2 from public.register_factory_device('AO_T55_0002', 't55-token-2', 'Code habit') \gset
select public.claim_device_for_user('55000000-0000-4000-8000-00000000000a', 'AO_T55_0001') is not null as c1 \gset
select public.claim_device_for_user('55000000-0000-4000-8000-00000000000a', 'AO_T55_0002') is not null as c2 \gset
select board_id as b1 from public.devices where id = :'d1' \gset
select board_id as b2 from public.devices where id = :'d2' \gset

select pg_temp.try_as('55000000-0000-4000-8000-00000000000a', $$select (public.join_community('t55o', 'Owner', true) ->> 'status') || '/' || (public.set_board_visibility('$$ || :'d1' || $$', 'by_request') ->> 'visibility')$$) as s1 \gset
select pg_temp.try_as('55000000-0000-4000-8000-00000000000a', $$select code from public.rotate_device_share_code('$$ || :'d2' || $$')$$) as code \gset
select pg_temp.try_as('55000000-0000-4000-8000-00000000000b', $$select (public.join_community('t55c', 'Community', true) ->> 'status') || '/' || (public.follow_person('55000000-0000-4000-8000-00000000000a') ->> 'status')$$) as s2 \gset
select pg_temp.assert(:'s1' = 'ok/by_request' and :'s2' = 'ok/requested', format('setup failed: %s %s', :'s1', :'s2'));

-- c also uses the share code of the private board.
select pg_temp.try_as('55000000-0000-4000-8000-00000000000b', $$select status::text from public.request_device_view_access('$$ || :'code' || $$')$$) as c_code \gset
select pg_temp.assert(:'c_code' = 'pending', 'setup: the share-code request failed: ' || :'c_code');
select pg_temp.assert(
  (select legacy_board_id from public.follow_requests
   where requester_user_id = '55000000-0000-4000-8000-00000000000b' and owner_user_id = '55000000-0000-4000-8000-00000000000a') is null,
  'the open community request picked up the share-code board');
select pg_temp.try_as('55000000-0000-4000-8000-00000000000a',
  $$select string_agg(coalesce(legacy_board_id::text, 'none'), ',') from public.list_incoming_follow_requests() where requester_user_id = '55000000-0000-4000-8000-00000000000b'$$) as listed \gset
select pg_temp.assert(:'listed' = 'none', 'the owner''s list shows the community request as one made with the code: ' || :'listed');

-- The owner approves the community request.
select pg_temp.try_as('55000000-0000-4000-8000-00000000000a', $$select public.approve_follow_request('55000000-0000-4000-8000-00000000000b') ->> 'status'$$) as approved \gset
select pg_temp.assert(:'approved' = 'approved', 'setup: the approval failed: ' || :'approved');
select pg_temp.assert(
  (select string_agg(board_id::text || ':' || source || ':' || flash_enabled, ',') from public.board_follows
   where follower_user_id = '55000000-0000-4000-8000-00000000000b') = :'b1' || ':community:false',
  'approving the community request gave more than a community follow of the by-request board: '
  || (select string_agg(board_id::text || ':' || source || ':' || flash_enabled, ',') from public.board_follows where follower_user_id = '55000000-0000-4000-8000-00000000000b'));
select pg_temp.try_as('55000000-0000-4000-8000-00000000000b',
  $$select count(*)::text from public.profiles where user_id = '55000000-0000-4000-8000-00000000000a'$$) as c_reads_owner \gset
select pg_temp.assert(:'c_reads_owner' = '0', 'the community follower reads the owner''s profile row');

-- The share-code approval is the way to the legacy grant (the private
-- board), and it still works.
select pg_temp.try_as('55000000-0000-4000-8000-00000000000a',
  $$select public.approve_device_view_request(id)::text from public.device_share_requests where requester_user_id = '55000000-0000-4000-8000-00000000000b' and status = 'pending'$$) as share_approved \gset
select pg_temp.assert(
  (select source || ':' || flash_enabled from public.board_follows where follower_user_id = '55000000-0000-4000-8000-00000000000b' and board_id = :'b2') = 'legacy:true',
  'the share-code approval did not grant the legacy follow: ' || :'share_approved');

-- A request made with the share code alone still is one ("with your code")
-- and its approval grants the legacy follow.
select pg_temp.try_as('55000000-0000-4000-8000-00000000000c', $$select status::text from public.request_device_view_access('$$ || :'code' || $$')$$) as s_code \gset
select pg_temp.try_as('55000000-0000-4000-8000-00000000000a',
  $$select string_agg(coalesce(legacy_board_id::text, 'none'), ',') from public.list_incoming_follow_requests() where requester_user_id = '55000000-0000-4000-8000-00000000000c'$$) as s_listed \gset
select pg_temp.try_as('55000000-0000-4000-8000-00000000000a', $$select public.approve_follow_request('55000000-0000-4000-8000-00000000000c') ->> 'status'$$) as s_approved \gset
select pg_temp.assert(:'s_code' = 'pending' and :'s_listed' = :'b2' and :'s_approved' = 'approved'
  and (select source from public.board_follows where follower_user_id = '55000000-0000-4000-8000-00000000000c' and board_id = :'b2') = 'legacy',
  format('the share-code-only request broke: code=%s listed=%s approved=%s', :'s_code', :'s_listed', :'s_approved'));

rollback;
