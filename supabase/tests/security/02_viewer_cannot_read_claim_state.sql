-- R1 item 2. Adapted from audit run 1, v01 (addone-devices-rls-viewer-claim-columns).
--
-- Fails if: a viewer can read a shared board's identity, claim, reset or
-- removal state, or any client can read a device credential hash.
-- Also checks the legitimate paths: the owner still reads the full row, and
-- a viewer still gets the display fields through the relationship the app
-- uses ("device:devices(*)" from device_memberships).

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

insert into auth.users (id, email, aud, role) values
  ('02000000-0000-4000-8000-00000000000a', 't02-owner@example.test', 'authenticated', 'authenticated'),
  ('02000000-0000-4000-8000-00000000000b', 't02-viewer@example.test', 'authenticated', 'authenticated'),
  ('02000000-0000-4000-8000-00000000000c', 't02-stranger@example.test', 'authenticated', 'authenticated');

select id as device_id from public.register_factory_device('AO_T02_0001', 't02-token', 'Morning run') \gset
select set_config('t02.device_id', :'device_id', true) is not null as stored \gset
select public.claim_device_for_user('02000000-0000-4000-8000-00000000000a', 'AO_T02_0001') is not null as claimed \gset

insert into public.device_memberships (device_id, user_id, role, status, approved_by_user_id, approved_at)
values (:'device_id', '02000000-0000-4000-8000-00000000000b', 'viewer', 'approved', '02000000-0000-4000-8000-00000000000a', now());

-- The state a viewer used to watch for: the owner's board has just reported
-- a factory reset.
update public.devices
set reset_epoch = 7, recovery_state = 'needs_recovery', last_factory_reset_at = now(), timezone = 'Europe/Kyiv'
where id = :'device_id';

-- ---------------------------------------------------------------------------
-- Viewer: no direct read of the devices row
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('02000000-0000-4000-8000-00000000000b');
set local role authenticated;
select count(*) as viewer_direct_rows from public.devices where id = :'device_id' \gset
reset role;

select pg_temp.assert(:viewer_direct_rows = 0, 'a viewer can read the devices row directly (hardware_uid, reset_epoch, recovery_state, last_factory_reset_at)');

-- ---------------------------------------------------------------------------
-- Viewer: the relationship the app embeds returns display fields only
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('02000000-0000-4000-8000-00000000000b');
set local role authenticated;
select
  count(*) as viewer_embed_rows,
  bool_and(device.name = 'Morning run' and device.timezone = 'Europe/Kyiv' and device.id = memberships.device_id) as viewer_display_ok,
  bool_and(
    device.hardware_uid is null
    and device.device_auth_token_hash is null
    and device.reset_epoch = 0
    and device.recovery_state = 'ready'
    and device.last_factory_reset_at is null
    and device.account_removal_state = 'active'
    and device.account_removal_requested_at is null
  ) as viewer_claim_state_hidden
from public.device_memberships memberships
cross join lateral public.devices(memberships) device
where memberships.user_id = '02000000-0000-4000-8000-00000000000b' \gset
reset role;

select pg_temp.assert(:viewer_embed_rows = 1, 'legitimate path broken: a viewer gets no device through the membership relationship');
select pg_temp.assert(:'viewer_display_ok' = 't', 'legitimate path broken: viewer display fields are missing');
select pg_temp.assert(:'viewer_claim_state_hidden' = 't', 'the membership relationship leaks claim state to a viewer');

-- ---------------------------------------------------------------------------
-- Owner: full row, directly and through the relationship; never the hash
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('02000000-0000-4000-8000-00000000000a');
set local role authenticated;
select
  count(*) as owner_direct_rows,
  bool_and(hardware_uid = 'AO_T02_0001' and reset_epoch = 7 and recovery_state = 'needs_recovery' and last_factory_reset_at is not null) as owner_direct_ok,
  bool_and(device_auth_token_hash is null) as owner_hash_hidden
from public.devices where id = :'device_id' \gset
select
  count(*) as owner_embed_rows,
  bool_and(device.hardware_uid = 'AO_T02_0001' and device.reset_epoch = 7 and device.recovery_state = 'needs_recovery') as owner_embed_ok
from public.device_memberships memberships
cross join lateral public.devices(memberships) device
where memberships.user_id = '02000000-0000-4000-8000-00000000000a' \gset
reset role;

select pg_temp.assert(:owner_direct_rows = 1 and :'owner_direct_ok' = 't', 'legitimate path broken: the owner cannot read their own device row');
select pg_temp.assert(:'owner_hash_hidden' = 't', 'the owner can read the device credential hash');
select pg_temp.assert(:owner_embed_rows = 1 and :'owner_embed_ok' = 't', 'legitimate path broken: the owner does not get the full row through the membership relationship');

-- ---------------------------------------------------------------------------
-- Stranger and anonymous callers get nothing, even with a made-up membership
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('02000000-0000-4000-8000-00000000000c');
set local role authenticated;
select count(*) as stranger_direct_rows from public.devices where id = :'device_id' \gset
select count(*) as stranger_embed_rows
from public.devices(
  jsonb_populate_record(
    null::public.device_memberships,
    jsonb_build_object('device_id', :'device_id', 'user_id', '02000000-0000-4000-8000-00000000000c', 'role', 'owner', 'status', 'approved')
  )
) \gset
reset role;

select pg_temp.assert(:stranger_direct_rows = 0 and :stranger_embed_rows = 0, 'a user with no membership can read a device');

select pg_temp.sign_in(null);
set local role anon;
select count(*) as anon_direct_rows from public.devices \gset
reset role;

select pg_temp.assert(:anon_direct_rows = 0, 'an anonymous caller can read devices');
select pg_temp.assert(
  not has_function_privilege('anon', 'public.devices(public.device_memberships)', 'execute'),
  'an anonymous caller can execute the membership relationship function'
);

-- ---------------------------------------------------------------------------
-- The credential hash is out of reach of every client role
-- ---------------------------------------------------------------------------

select pg_temp.assert(
  (select count(*) from public.devices where device_auth_token_hash is not null) = 0,
  'a device credential hash is still stored in public.devices'
);
select pg_temp.assert(
  (select token_hash is not null from public.device_auth_tokens where device_id = :'device_id'),
  'setup: the credential was not stored in the private table'
);
select pg_temp.assert(
  not has_table_privilege('anon', 'public.device_auth_tokens', 'select')
  and not has_table_privilege('authenticated', 'public.device_auth_tokens', 'select')
  and not has_table_privilege('authenticated', 'public.device_auth_tokens', 'insert, update, delete'),
  'a client role holds a privilege on the private credential table'
);
select pg_temp.assert(
  (select relrowsecurity from pg_class where oid = 'public.device_auth_tokens'::regclass),
  'row-level security is off on the private credential table'
);

-- device_current_truth_boundary returns the reset time. Without a user id it
-- skipped the membership check, so it must not be callable by anon.
select pg_temp.sign_in(null);
set local role anon;
do $$
begin
  perform set_config('t02.anon_boundary',
    coalesce(public.device_current_truth_boundary(current_setting('t02.device_id')::uuid)::text, 'null'), true);
exception
  when insufficient_privilege then
    perform set_config('t02.anon_boundary', 'denied', true);
end;
$$;
reset role;
select pg_temp.assert(
  current_setting('t02.anon_boundary') = 'denied',
  'anon read the reset time of a board through device_current_truth_boundary: ' || current_setting('t02.anon_boundary')
);

-- A signed-in stranger gets null from it; the snapshot policy that uses it
-- still lets a viewer read the board's snapshot.
select pg_temp.sign_in(null);
set local role anon;
select revision as snapshot_revision
from public.upload_device_runtime_snapshot('AO_T02_0001', 't02-token', 1, date_trunc('week', current_date)::date, 0,
  (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21))) \gset
reset role;

select pg_temp.sign_in('02000000-0000-4000-8000-00000000000c');
set local role authenticated;
select public.device_current_truth_boundary(:'device_id') is null as stranger_boundary_hidden \gset
select count(*) as stranger_snapshots from public.device_runtime_snapshots where device_id = :'device_id' \gset
reset role;
select pg_temp.sign_in('02000000-0000-4000-8000-00000000000b');
set local role authenticated;
select count(*) as viewer_snapshots from public.device_runtime_snapshots where device_id = :'device_id' \gset
reset role;

select pg_temp.assert(:'stranger_boundary_hidden' = 't' and :stranger_snapshots = 0, 'a signed-in stranger can read the board''s reset time or snapshot');
select pg_temp.assert(:viewer_snapshots = 1, 'legitimate path broken: a viewer can no longer read the shared board''s snapshot');

-- The board itself still authenticates.
select pg_temp.sign_in(null);
set local role anon;
select hardware_uid as authenticated_uid from public.authenticate_device('AO_T02_0001', 't02-token') \gset
reset role;
select pg_temp.assert(:'authenticated_uid' = 'AO_T02_0001', 'legitimate path broken: the board cannot authenticate');

rollback;
