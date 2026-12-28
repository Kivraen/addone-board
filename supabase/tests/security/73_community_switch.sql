-- The community off switch (20261222100100).
--
-- Fails if: the switch is on by default; a function that opens or reads the
-- community is callable while it is off, or a new one is not classified here;
-- a community follow still gives access while it is off; sharing by code
-- stops working while it is off; or switching on again does not restore
-- everything.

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
    set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claims', json_build_object('sub', p_user_id, 'role', 'authenticated')::text, true);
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
    result := sqlstate;
  end;
  reset role;
  return result;
end;
$$;

select pg_temp.assert(
  (select column_default = 'false' from information_schema.columns
   where table_schema = 'public' and table_name = 'community_settings' and column_name = 'community_enabled'),
  'the community is not off by default');

-- Callable whatever the switch says: they only take access away, or belong to
-- sharing by code, or are checks and helpers that show nobody else's data.
create temp table always_on (name text primary key);
insert into always_on values
  ('leave_community'), ('unfollow_person'), ('remove_follower'), ('remove_all_board_followers'),
  ('cancel_follow_request'), ('decline_follow_request'),
  ('block_user'), ('unblock_user'), ('list_blocked_users'), ('report_user'),
  ('community_enabled'), ('community_direct_handle_change'), ('community_direct_name_allowed'),
  ('set_board_flash_for_followers'), ('can_access_profile'), ('is_device_member'),
  ('request_device_view_access'), ('approve_device_view_request'), ('reject_device_view_request'),
  ('revoke_device_viewer_membership'), ('leave_shared_board'),
  ('list_device_viewers'), ('list_shared_board_owners'), ('list_shared_board_history_metrics_for_user'),
  ('set_shared_board_celebration_preferences'), ('set_shared_board_celebration_enabled'),
  ('queue_friend_celebration_from_device'), ('upload_device_runtime_snapshot'),
  -- Friend invites (20261222200000 onwards) work without the community.
  ('accept_friend_invite'), ('preview_friend_invite'), ('list_my_friends'), ('remove_friend'),
  -- Your own habit in the app (20261226120000).
  ('start_app_habit'), ('keep_habit_in_app');

update public.community_settings set community_enabled = false where id;

select coalesce(string_agg(distinct p.proname, ', '), '') as unclassified
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.prorettype <> 'trigger'::regtype
  and has_function_privilege('authenticated', p.oid, 'execute')
  and (p.proname ~ 'community|follow' or p.prosrc ~ 'community|board_follows|follow_requests|board_visibility')
  and p.proname not in (select name from always_on) \gset
select pg_temp.assert(:'unclassified' = '',
  'callable while the community is off, and not listed as always on: ' || :'unclassified');

select pg_temp.assert(
  (select count(distinct p.proname) from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname in (select public.community_switch_functions()))
  = (select count(*) from public.community_switch_functions()),
  'the switch lists a function that does not exist');

-- One board, one follower by code (b), one from the community (c).
insert into auth.users (id, email, aud, role) values
  ('73000000-0000-4000-8000-00000000000a', 't73-owner@example.test', 'authenticated', 'authenticated'),
  ('73000000-0000-4000-8000-00000000000b', 't73-code@example.test', 'authenticated', 'authenticated'),
  ('73000000-0000-4000-8000-00000000000c', 't73-community@example.test', 'authenticated', 'authenticated');
select id as device_id from public.register_factory_device('AO_T73_0001', 't73-token', 'Board') \gset
select public.claim_device_for_user('73000000-0000-4000-8000-00000000000a', 'AO_T73_0001') is not null as claimed \gset
select board_id from public.devices where id = :'device_id' \gset

create function pg_temp.viewers(p_device_id uuid)
returns text language sql as $$
  select coalesce(string_agg(right(user_id::text, 1), '' order by user_id), '')
  from public.device_memberships
  where device_id = p_device_id and role = 'viewer' and status = 'approved';
$$;

update public.community_settings set community_enabled = true where id;
insert into public.board_follows (follower_user_id, board_id, source, flash_enabled) values
  ('73000000-0000-4000-8000-00000000000b', :'board_id', 'legacy', true),
  ('73000000-0000-4000-8000-00000000000c', :'board_id', 'community', false);
select pg_temp.assert(pg_temp.viewers(:'device_id') = 'bc', 'on: both followers should have access');
select pg_temp.assert(pg_temp.try_as('73000000-0000-4000-8000-00000000000c', 'select * from public.list_following()') = 'ok',
  'on: the community reads should work');

update public.community_settings set community_enabled = false where id;
select pg_temp.assert(pg_temp.viewers(:'device_id') = 'b', 'off: only the follower by code should have access');
select pg_temp.assert(pg_temp.try_as('73000000-0000-4000-8000-00000000000c', call) = '42501', 'off: this still ran: ' || call)
from unnest(array[
  'select * from public.list_following()',
  'select * from public.list_following_boards()',
  'select * from public.list_community_boards(null, null)',
  'select * from public.search_community(''ann'')',
  'select * from public.get_community_person(''ann'')',
  'select public.follow_person(''73000000-0000-4000-8000-00000000000a'')',
  'select public.join_community(''someone73'', ''Someone'', true)'
]) call;

set local role authenticated;
select public.community_enabled() as client_sees \gset
reset role;
select pg_temp.assert(not :'client_sees'::boolean, 'off: the app is not told');

-- Off: a follow written now gives nothing; a new share-code request works.
insert into public.board_follows (follower_user_id, board_id, source) values
  ('73000000-0000-4000-8000-00000000000a', :'board_id', 'community') on conflict do nothing;
select public.sync_board_grants(:'device_id') as synced \gset
select pg_temp.assert(pg_temp.viewers(:'device_id') = 'b', 'off: a repair run gave community access back');
select pg_temp.assert(
  pg_temp.try_as('73000000-0000-4000-8000-00000000000b', format('select public.leave_shared_board(%L, null)', :'device_id')) <> '42501',
  'off: sharing by code was refused');

update public.community_settings set community_enabled = true where id;
select pg_temp.assert(pg_temp.viewers(:'device_id') like '%c', 'on again: the community follower was not restored');
select pg_temp.assert(
  (select not celebration_enabled from public.device_memberships
   where device_id = :'device_id' and user_id = '73000000-0000-4000-8000-00000000000c'),
  'on again: the follower''s flash choice was lost');
select pg_temp.assert(pg_temp.try_as('73000000-0000-4000-8000-00000000000c', 'select * from public.list_following()') = 'ok',
  'on again: the community reads should work');

rollback;
