-- C1. A block removes access both ways and keeps it removed.
--
-- Fails if: after A blocks B, either still sees the other's board (viewer
-- row, snapshot), a follow or request between them survives, either can
-- follow, request with a share code or find the other again, or an unblock
-- quietly brings the access back. Also: blocking or reporting an id that is
-- no account answers the same as a real one and writes nothing.
-- Security review finding 8: the block also revokes viewer rows between the
-- two on devices that carry no board (share-code viewers with no follow
-- behind them), both ways, and leaves other people's share-code access on
-- such a device alone, through the block and any later projection.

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
  result text := 'ok';
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  begin
    execute p_sql;
  exception when others then
    result := sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

insert into auth.users (id, email, aud, role) values
  ('27000000-0000-4000-8000-00000000000a', 't27-a@example.test', 'authenticated', 'authenticated'),
  ('27000000-0000-4000-8000-00000000000b', 't27-b@example.test', 'authenticated', 'authenticated'),
  ('27000000-0000-4000-8000-00000000000c', 't27-c@example.test', 'authenticated', 'authenticated');

select id as a_device from public.register_factory_device('AO_T27_000A', 't27-a-token', 'A habit') \gset
select id as b_device from public.register_factory_device('AO_T27_000B', 't27-b-token', 'B habit') \gset
select public.claim_device_for_user('27000000-0000-4000-8000-00000000000a', 'AO_T27_000A') is not null as c1 \gset
select public.claim_device_for_user('27000000-0000-4000-8000-00000000000b', 'AO_T27_000B') is not null as c2 \gset
select set_config('t27.a_device', :'a_device', true) is not null as s1 \gset
select set_config('t27.b_device', :'b_device', true) is not null as s2 \gset

-- Both join; both boards public; each follows the other.
select pg_temp.sign_in('27000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.join_community('t27_a', 'A', true) ->> 'status' as ja \gset
select public.set_board_visibility(:'a_device', 'public') ->> 'visibility' as va \gset
reset role;
select pg_temp.sign_in('27000000-0000-4000-8000-00000000000b');
set local role authenticated;
select public.join_community('t27_b', 'B', true) ->> 'status' as jb \gset
select public.set_board_visibility(:'b_device', 'public') ->> 'visibility' as vb \gset
select public.follow_person('27000000-0000-4000-8000-00000000000a') ->> 'status' as b_follows_a \gset
reset role;
select pg_temp.sign_in('27000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.follow_person('27000000-0000-4000-8000-00000000000b') ->> 'status' as a_follows_b \gset
reset role;

select pg_temp.assert(:'b_follows_a' = 'following' and :'a_follows_b' = 'following', 'setup: public follows failed: ' || :'b_follows_a' || ' / ' || :'a_follows_b');
select pg_temp.assert(
  (select count(*) from public.device_memberships where role = 'viewer' and status = 'approved'
     and ((device_id = :'a_device' and user_id = '27000000-0000-4000-8000-00000000000b')
       or (device_id = :'b_device' and user_id = '27000000-0000-4000-8000-00000000000a'))) = 2,
  'setup: the projection did not grant both follows'
);

-- A's board has a lit day, so Everyone lists it until the block.
select pg_temp.sign_in(null);
set local role anon;
select public.upload_device_runtime_snapshot('AO_T27_000A', 't27-a-token', 1,
  date_trunc('week', current_date)::date, 0,
  (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21))) is not null as lit \gset
reset role;
select pg_temp.sign_in('27000000-0000-4000-8000-00000000000b');
set local role authenticated;
select count(*) as everyone_before from public.list_community_boards() where owner_user_id = '27000000-0000-4000-8000-00000000000a' \gset
reset role;
select pg_temp.assert(:everyone_before = 1, 'setup: Everyone does not list the board before the block');

-- A share code of A's board, for the share-code check below.
insert into public.device_share_codes (device_id, code) values (:'a_device', 'TWSEVENA')
on conflict (device_id) do nothing;
select code as a_code from public.device_share_codes where device_id = :'a_device' \gset
select set_config('t27.a_code', :'a_code', true) is not null as s3 \gset

-- Devices with no board (from before boards existed): A's carries share-
-- code viewers B and C, B's carries A.
select id as a_old_device from public.register_factory_device('AO_T27_00AO', 't27-ao-token') \gset
select id as b_old_device from public.register_factory_device('AO_T27_00BO', 't27-bo-token') \gset
select public.claim_device_for_user('27000000-0000-4000-8000-00000000000a', 'AO_T27_00AO') is not null as c3 \gset
select public.claim_device_for_user('27000000-0000-4000-8000-00000000000b', 'AO_T27_00BO') is not null as c4 \gset
update public.devices set board_id = null where id in (:'a_old_device', :'b_old_device');
-- A and B follow each other, so these boards reached them as they were added.
delete from public.device_memberships where role = 'viewer' and device_id in (:'a_old_device', :'b_old_device');
insert into public.device_memberships (device_id, user_id, role, status, approved_by_user_id, approved_at) values
  (:'a_old_device', '27000000-0000-4000-8000-00000000000b', 'viewer', 'approved', '27000000-0000-4000-8000-00000000000a', now()),
  (:'a_old_device', '27000000-0000-4000-8000-00000000000c', 'viewer', 'approved', '27000000-0000-4000-8000-00000000000a', now()),
  (:'b_old_device', '27000000-0000-4000-8000-00000000000a', 'viewer', 'approved', '27000000-0000-4000-8000-00000000000b', now());

-- A projection run on such a device leaves its share-code viewers alone.
select public.sync_board_grants(:'a_old_device') as old_sync \gset
select pg_temp.assert(
  (select count(*) from public.device_memberships where device_id = :'a_old_device' and role = 'viewer' and status = 'approved') = 2,
  'the projection revoked share-code viewers of a device with no board'
);

-- ---------------------------------------------------------------------------
-- A blocks B
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('27000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.block_user('27000000-0000-4000-8000-00000000000b') ->> 'status' as blocked \gset
reset role;

select pg_temp.assert(
  (select count(*) from public.device_memberships where role = 'viewer' and status = 'approved'
     and device_id in (:'a_device', :'b_device')) = 0,
  'a viewer grant between two people survived a block'
);
select pg_temp.assert(
  (select count(*) from public.board_follows) = 0 and (select count(*) from public.follow_requests) = 0,
  'a follow or request between two people survived a block'
);
select pg_temp.assert(
  (select count(*) from public.device_memberships where role = 'viewer' and status = 'approved'
     and ((device_id = :'a_old_device' and user_id = '27000000-0000-4000-8000-00000000000b')
       or (device_id = :'b_old_device' and user_id = '27000000-0000-4000-8000-00000000000a'))) = 0,
  'a viewer row on a device with no board survived a block'
);
select public.sync_board_grants(:'a_old_device') as old_sync_after \gset
select pg_temp.assert(
  (select status from public.device_memberships where device_id = :'a_old_device' and user_id = '27000000-0000-4000-8000-00000000000c') = 'approved',
  'a block, or the projection after it, removed a third person''s share-code access'
);

select pg_temp.sign_in('27000000-0000-4000-8000-00000000000b');
set local role authenticated;
select count(*) as b_reads_a from public.device_runtime_snapshots where device_id = :'a_device' \gset
select count(*) as b_profile_of_a from public.profiles where user_id = '27000000-0000-4000-8000-00000000000a' \gset
select public.follow_person('27000000-0000-4000-8000-00000000000a') ->> 'status' as b_refollow \gset
select count(*) as b_finds_a from public.search_community('t27_a') \gset
select count(*) as b_everyone_a from public.list_community_boards() where owner_user_id = '27000000-0000-4000-8000-00000000000a' \gset
reset role;
select pg_temp.sign_in('27000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.follow_person('27000000-0000-4000-8000-00000000000b') ->> 'status' as a_refollow \gset
select count(*) as a_finds_b from public.search_community('t27_b') \gset
reset role;

select pg_temp.assert(:b_reads_a = 0 and :b_profile_of_a = 0, 'the blocked person still reads the blocker''s board or profile');
select pg_temp.assert(:'b_refollow' = 'unavailable' and :'a_refollow' = 'unavailable', 'a follow across a block was accepted: ' || :'b_refollow' || ' / ' || :'a_refollow');
select pg_temp.assert(:b_finds_a = 0 and :a_finds_b = 0 and :b_everyone_a = 0, 'a blocked pair still find each other in search or Everyone');

select pg_temp.try_as('27000000-0000-4000-8000-00000000000b',
  format('select public.request_device_view_access(%L)', current_setting('t27.a_code'))) as share_code_answer \gset
select pg_temp.assert(:'share_code_answer' = 'Share code is invalid or expired.', 'a share code worked across a block: ' || :'share_code_answer');

-- A follow row written behind the RPCs' back (or by an old path) still
-- grants nothing across a block.
insert into public.board_follows (follower_user_id, board_id)
select '27000000-0000-4000-8000-00000000000b', board_id from public.devices where id = :'a_device';
select pg_temp.assert(
  (select count(*) from public.device_memberships where device_id = :'a_device' and role = 'viewer' and status = 'approved') = 0,
  'the projection granted a board across a block'
);
delete from public.board_follows;

-- ---------------------------------------------------------------------------
-- Unblock brings nothing back
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('27000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.unblock_user('27000000-0000-4000-8000-00000000000b') ->> 'status' as unblocked \gset
reset role;
select pg_temp.assert(
  (select count(*) from public.device_memberships where role = 'viewer' and status = 'approved' and device_id in (:'a_device', :'b_device')) = 0,
  'an unblock restored access by itself'
);
select pg_temp.sign_in('27000000-0000-4000-8000-00000000000b');
set local role authenticated;
select public.follow_person('27000000-0000-4000-8000-00000000000a') ->> 'status' as after_unblock \gset
reset role;
select pg_temp.assert(:'after_unblock' = 'following', 'legitimate path broken: following again after an unblock failed: ' || :'after_unblock');

-- ---------------------------------------------------------------------------
-- Ids that are no account
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('27000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.block_user('27000000-0000-4000-8000-0000000000ff') as ghost_block \gset
select public.report_user('27000000-0000-4000-8000-0000000000ff', 'spam') as ghost_report \gset
select public.report_user('27000000-0000-4000-8000-00000000000b', 'spam') as real_report \gset
reset role;
select pg_temp.assert(:'ghost_block'::jsonb = '{"status": "ok"}'::jsonb and :'ghost_report' = :'real_report', 'blocking or reporting a made-up id answers differently: ' || :'ghost_block' || ' / ' || :'ghost_report' || ' / ' || :'real_report');
select pg_temp.assert(
  (select count(*) from public.user_blocks where blocked_user_id = '27000000-0000-4000-8000-0000000000ff') = 0
  and (select count(*) from public.user_reports where reported_user_id = '27000000-0000-4000-8000-0000000000ff') = 0,
  'a block or report row was written for a made-up id'
);

rollback;
