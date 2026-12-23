-- C1. Profiles: co-followers no longer read each other; community fields
-- change only through the community RPCs; handles follow their rules.
--
-- Fails if: two viewers of one board read each other's profile row; a client
-- sets its own community status, join date or handle date directly, or
-- changes a joined handle or name around the rules; a reserved or held handle
-- can be taken; the handle can change twice inside 30 days; an over-long
-- community name is accepted.
-- Also checks the legitimate paths: owner and viewer of a share-code
-- relationship still read each other; the app v1.0.2 profile save (upsert
-- of own row with first, last and username) still works for a person who
-- has not joined. Community follows and profile rows: 35; the direct handle
-- path in depth: 37.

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

-- Runs p_sql as p_user and answers 'ok' or the error.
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
    result := sqlstate || ': ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

insert into auth.users (id, email, aud, role) values
  ('26000000-0000-4000-8000-00000000000a', 't26-owner@example.test', 'authenticated', 'authenticated'),
  ('26000000-0000-4000-8000-00000000000b', 't26-viewer-one@example.test', 'authenticated', 'authenticated'),
  ('26000000-0000-4000-8000-00000000000c', 't26-viewer-two@example.test', 'authenticated', 'authenticated'),
  ('26000000-0000-4000-8000-00000000000d', 't26-legacy-app@example.test', 'authenticated', 'authenticated');

select id as device_id from public.register_factory_device('AO_T26_0001', 't26-token', 'Board') \gset
select public.claim_device_for_user('26000000-0000-4000-8000-00000000000a', 'AO_T26_0001') is not null as claimed \gset
select board_id from public.devices where id = :'device_id' \gset

-- Two share-code followers of the same board (the grant comes from
-- board_follows).
insert into public.board_follows (follower_user_id, board_id, source) values
  ('26000000-0000-4000-8000-00000000000b', :'board_id', 'legacy'),
  ('26000000-0000-4000-8000-00000000000c', :'board_id', 'legacy');

select pg_temp.assert(
  (select count(*) from public.device_memberships where device_id = :'device_id' and role = 'viewer' and status = 'approved') = 2,
  'setup: the projection did not create two viewer rows'
);

-- ---------------------------------------------------------------------------
-- Co-followers
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('26000000-0000-4000-8000-00000000000b');
set local role authenticated;
select
  (select count(*) from public.profiles where user_id = '26000000-0000-4000-8000-00000000000c') as cofollower_rows,
  (select count(*) from public.profiles where user_id = '26000000-0000-4000-8000-00000000000a') as owner_rows_for_viewer \gset
reset role;
select pg_temp.sign_in('26000000-0000-4000-8000-00000000000a');
set local role authenticated;
select count(*) as viewer_rows_for_owner from public.profiles
where user_id in ('26000000-0000-4000-8000-00000000000b', '26000000-0000-4000-8000-00000000000c') \gset
reset role;

select pg_temp.assert(:cofollower_rows = 0, 'a follower can read the profile of another follower of the same board');
select pg_temp.assert(:owner_rows_for_viewer = 1 and :viewer_rows_for_owner = 2, 'legitimate path broken: owner and viewer cannot read each other''s profile');

-- ---------------------------------------------------------------------------
-- Direct writes to community fields
-- ---------------------------------------------------------------------------

select pg_temp.try_as('26000000-0000-4000-8000-00000000000b',
  $$update public.profiles set community_joined_at = now() where user_id = auth.uid()$$) as set_joined \gset
select pg_temp.try_as('26000000-0000-4000-8000-00000000000b',
  $$update public.profiles set community_status = 'active' where user_id = auth.uid()$$) as same_status \gset
select pg_temp.try_as('26000000-0000-4000-8000-00000000000b',
  $$update public.profiles set handle_changed_at = now() - interval '1 year' where user_id = auth.uid()$$) as set_handle_date \gset
select pg_temp.assert(:'set_joined' like '42501%' and :'set_handle_date' like '42501%', 'a client set its own join date or handle date directly: ' || :'set_joined' || ' / ' || :'set_handle_date');
select pg_temp.assert(:'same_status' = 'ok', 'a no-op update of the status column is refused: ' || :'same_status');

-- A suspended person cannot lift it.
update public.profiles set community_status = 'suspended' where user_id = '26000000-0000-4000-8000-00000000000c';
select pg_temp.try_as('26000000-0000-4000-8000-00000000000c',
  $$update public.profiles set community_status = 'active' where user_id = auth.uid()$$) as unsuspend \gset
select pg_temp.assert(:'unsuspend' like '42501%', 'a suspended person lifted their own suspension: ' || :'unsuspend');
select pg_temp.assert(
  (select status from public.device_memberships where device_id = :'device_id' and user_id = '26000000-0000-4000-8000-00000000000c') = 'revoked',
  'a suspended follower keeps the viewer grant'
);
update public.profiles set community_status = 'active' where user_id = '26000000-0000-4000-8000-00000000000c';
select pg_temp.assert(
  (select status from public.device_memberships where device_id = :'device_id' and user_id = '26000000-0000-4000-8000-00000000000c') = 'approved',
  'lifting a suspension did not restore the follower''s grant'
);

-- An insert of one's own row cannot carry community fields (profiles_insert_own).
delete from public.profiles where user_id = '26000000-0000-4000-8000-00000000000d';
select pg_temp.try_as('26000000-0000-4000-8000-00000000000d',
  $$insert into public.profiles (user_id, display_name, community_joined_at) values (auth.uid(), 'Sneaky', now())$$) as insert_joined \gset
select pg_temp.assert(:'insert_joined' like '42501%', 'a client inserted its own profile as joined: ' || :'insert_joined');

-- ---------------------------------------------------------------------------
-- The app v1.0.2 profile save, for a person who has not joined
-- ---------------------------------------------------------------------------

select pg_temp.try_as('26000000-0000-4000-8000-00000000000d',
  $$insert into public.profiles (user_id, display_name, first_name, last_name, username, avatar_url, updated_at)
    values (auth.uid(), 'Legacy Person', 'Legacy', 'Person', 'legacyperson', null, now())
    on conflict (user_id) do update set display_name = excluded.display_name, first_name = excluded.first_name,
      last_name = excluded.last_name, username = excluded.username, avatar_url = excluded.avatar_url, updated_at = excluded.updated_at$$) as legacy_insert \gset
select pg_temp.try_as('26000000-0000-4000-8000-00000000000d',
  $$insert into public.profiles (user_id, display_name, first_name, last_name, username, avatar_url, updated_at)
    values (auth.uid(), 'Legacy Renamed', 'Legacy', 'Renamed', 'legacyrenamed', null, now())
    on conflict (user_id) do update set display_name = excluded.display_name, first_name = excluded.first_name,
      last_name = excluded.last_name, username = excluded.username, avatar_url = excluded.avatar_url, updated_at = excluded.updated_at$$) as legacy_update \gset
select pg_temp.assert(:'legacy_insert' = 'ok' and :'legacy_update' = 'ok', 'legitimate path broken: the app v1.0.2 profile save fails: ' || :'legacy_insert' || ' / ' || :'legacy_update');
select pg_temp.assert(
  (select community_joined_at is null from public.profiles where user_id = '26000000-0000-4000-8000-00000000000d'),
  'saving a profile the old way joined the community'
);

-- The old way cannot take a reserved handle either (refused: the old
-- username stays).
select pg_temp.try_as('26000000-0000-4000-8000-00000000000d',
  $$update public.profiles set username = 'support' where user_id = auth.uid()$$) as legacy_reserved \gset
select pg_temp.assert(
  (select username from public.profiles where user_id = '26000000-0000-4000-8000-00000000000d') = 'legacyrenamed',
  'a reserved handle was taken through a direct profile update: ' || :'legacy_reserved');

-- ---------------------------------------------------------------------------
-- join_community and update_community_profile
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('26000000-0000-4000-8000-00000000000b');
set local role authenticated;
select public.join_community('support', 'Viewer', true) ->> 'status' as j_reserved \gset
select public.join_community('legacyrenamed', 'Viewer', true) ->> 'status' as j_taken \gset
select public.join_community('x', 'Viewer', true) ->> 'status' as j_short \gset
select public.join_community('viewer_one', repeat('n', 41), true) ->> 'status' as j_long_name \gset
select public.join_community('viewer_one', 'AddOne Official', true) ->> 'status' as j_denied_name \gset
select public.join_community('viewer_one', '  Viewer   One  ', true) as j_ok \gset
reset role;

select pg_temp.assert(:'j_reserved' = 'handle_unavailable' and :'j_taken' = 'handle_unavailable', 'a reserved or taken handle was accepted, or the answers differ: ' || :'j_reserved' || ' / ' || :'j_taken');
select pg_temp.assert(:'j_short' = 'handle_invalid', 'a malformed handle was accepted: ' || :'j_short');
select pg_temp.assert(:'j_long_name' = 'display_name_invalid' and :'j_denied_name' = 'display_name_unavailable', 'a 41-character or denied name was accepted: ' || :'j_long_name' || ' / ' || :'j_denied_name');
select pg_temp.assert((:'j_ok'::jsonb ->> 'status') = 'ok' and (:'j_ok'::jsonb ->> 'display_name') = 'Viewer One', 'legitimate path broken: joining failed: ' || :'j_ok');

-- A joined handle and name do not change directly (they keep their values;
-- the write itself succeeds, finding 7).
select pg_temp.try_as('26000000-0000-4000-8000-00000000000b',
  $$update public.profiles set username = 'someone_else' where user_id = auth.uid()$$) as direct_handle \gset
select pg_temp.try_as('26000000-0000-4000-8000-00000000000b',
  $$update public.profiles set display_name = 'Somebody Famous' where user_id = auth.uid()$$) as direct_name \gset
select pg_temp.assert(
  (select username = 'viewer_one' and display_name = 'Viewer One' from public.profiles where user_id = '26000000-0000-4000-8000-00000000000b'),
  'a joined handle or name changed directly: ' || :'direct_handle' || ' / ' || :'direct_name');

-- One handle change per 30 days; the old handle is held.
select pg_temp.sign_in('26000000-0000-4000-8000-00000000000b');
set local role authenticated;
select public.update_community_profile('viewer_new', null) ->> 'status' as first_change \gset
select public.update_community_profile('viewer_newer', null) ->> 'status' as second_change \gset
select public.update_community_profile(null, 'New Name') ->> 'status' as name_change \gset
reset role;
select pg_temp.assert(:'first_change' = 'ok' and :'second_change' = 'handle_change_too_soon', 'the handle changed twice inside 30 days: ' || :'first_change' || ' / ' || :'second_change');
select pg_temp.assert(:'name_change' = 'ok', 'legitimate path broken: a name change was refused: ' || :'name_change');

select pg_temp.sign_in('26000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.join_community('viewer_one', 'Owner', true) ->> 'status' as take_old_handle \gset
reset role;
select pg_temp.assert(:'take_old_handle' = 'handle_unavailable', 'a handle someone just moved away from was taken at once: ' || :'take_old_handle');

-- A suspended person cannot join.
update public.profiles set community_status = 'suspended' where user_id = '26000000-0000-4000-8000-00000000000c';
select pg_temp.sign_in('26000000-0000-4000-8000-00000000000c');
set local role authenticated;
select public.join_community('viewer_two', 'Two', true) ->> 'status' as suspended_join \gset
reset role;
select pg_temp.assert(:'suspended_join' = 'unavailable', 'a suspended person joined: ' || :'suspended_join');

-- Nobody but the service role runs the moderation function.
select pg_temp.try_as('26000000-0000-4000-8000-00000000000b',
  $$select public.moderate_community_user(auth.uid(), 'unsuspend', null)$$) as client_moderation \gset
select pg_temp.assert(:'client_moderation' like '42501%', 'a client ran moderate_community_user: ' || :'client_moderation');

rollback;
