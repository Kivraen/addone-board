-- Community third review. The old app's shared-board RPCs act on share-code
-- viewer rows only: set_shared_board_celebration_preferences,
-- set_shared_board_celebration_enabled and leave_shared_board refuse a
-- community follow's viewer row (via_community) as if it did not exist.
-- Community follows change flashes with set_follow_flash and end with
-- unfollow_person.
--
-- Fails if: any of the three changes a community follow's row or follow;
-- or a share-code viewer can no longer use them.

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
    result := coalesce(result, 'ok');
  exception when others then
    result := 'error ' || sqlstate || ': ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

insert into auth.users (id, email, aud, role) values
  ('67000000-0000-4000-8000-00000000000a', 't67-o@example.test', 'authenticated', 'authenticated'),
  ('67000000-0000-4000-8000-00000000000c', 't67-c@example.test', 'authenticated', 'authenticated'),
  ('67000000-0000-4000-8000-00000000000d', 't67-l@example.test', 'authenticated', 'authenticated');
select id as d1 from public.register_factory_device('AO_T67_0001', 't67-token-1') \gset
select public.claim_device_for_user('67000000-0000-4000-8000-00000000000a', 'AO_T67_0001') is not null as c1 \gset
select board_id as b1 from public.devices where id = :'d1' \gset
insert into public.board_follows (follower_user_id, board_id, source, flash_enabled) values
  ('67000000-0000-4000-8000-00000000000c', :'b1', 'community', false),
  ('67000000-0000-4000-8000-00000000000d', :'b1', 'legacy', true);
select id as c_membership from public.device_memberships where device_id = :'d1' and user_id = '67000000-0000-4000-8000-00000000000c' \gset
select id as l_membership from public.device_memberships where device_id = :'d1' and user_id = '67000000-0000-4000-8000-00000000000d' \gset

-- The community follower, with its own row id.
select pg_temp.try_as('67000000-0000-4000-8000-00000000000c', format(
  $$select (public.set_shared_board_celebration_preferences(%L, %L, true, 'matrix_rain', 'slow', 30)).celebration_enabled::text$$, :'d1', :'c_membership')) as c_prefs \gset
select pg_temp.try_as('67000000-0000-4000-8000-00000000000c', format(
  $$select (public.set_shared_board_celebration_enabled(%L, %L, true)).celebration_enabled::text$$, :'d1', :'c_membership')) as c_enabled \gset
select pg_temp.try_as('67000000-0000-4000-8000-00000000000c', format(
  $$select (public.leave_shared_board(%L, %L)).status::text$$, :'d1', :'c_membership')) as c_leave \gset
select pg_temp.assert(
  :'c_prefs' like 'error P0001: Shared board membership not found.%'
  and :'c_enabled' like 'error P0001: Shared board membership not found.%'
  and :'c_leave' like 'error P0001: Shared board membership not found.%',
  format('a shared-board RPC accepted a community follow: %s / %s / %s', :'c_prefs', :'c_enabled', :'c_leave'));
select pg_temp.assert(
  (select not flash_enabled from public.board_follows where follower_user_id = '67000000-0000-4000-8000-00000000000c' and board_id = :'b1')
  and (select status = 'approved' and not celebration_enabled and celebration_transition is distinct from 'matrix_rain'
       from public.device_memberships where id = :'c_membership'),
  'a refused call still changed the community follow');

-- The share-code viewer: unchanged.
select pg_temp.try_as('67000000-0000-4000-8000-00000000000d', format(
  $$select (public.set_shared_board_celebration_preferences(%L, %L, false, 'matrix_rain', 'slow', 30)).celebration_transition$$, :'d1', :'l_membership')) as l_prefs \gset
select pg_temp.try_as('67000000-0000-4000-8000-00000000000d', format(
  $$select (public.set_shared_board_celebration_enabled(%L, %L, true)).celebration_enabled::text$$, :'d1', :'l_membership')) as l_enabled \gset
select pg_temp.try_as('67000000-0000-4000-8000-00000000000d', format(
  $$select (public.leave_shared_board(%L, %L)).status::text$$, :'d1', :'l_membership')) as l_leave \gset
select pg_temp.assert(:'l_prefs' = 'matrix_rain' and :'l_enabled' = 'true' and :'l_leave' = 'revoked'
  and not exists (select 1 from public.board_follows where follower_user_id = '67000000-0000-4000-8000-00000000000d'),
  format('a share-code viewer can no longer use the shared-board RPCs: %s / %s / %s', :'l_prefs', :'l_enabled', :'l_leave'));

rollback;
