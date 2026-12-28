-- A tap starts only a release that is offered to this board (20261231120000).
--
-- Fails if: the owner of a board outside the rollout can start the release, a
-- board inside it can't, an operator is held back, or a refused tap leaves the
-- board's page at "requested".

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.fails(p_sql text)
returns boolean language plpgsql as $$
begin
  execute p_sql;
  return false;
exception when others then
  return true;
end;
$$;

create function pg_temp.sign_in(p_user uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
    set_config('request.jwt.claim.role', case when p_user is null then 'service_role' else 'authenticated' end, true),
    set_config('request.jwt.claims', case when p_user is null then '{"role":"service_role"}'
      else jsonb_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
$$;

\set owner '11000000-0000-4000-8000-000000000001'
insert into auth.users (id, email) values (:'owner', 't110@example.invalid');
select id as device from public.register_factory_device('AO_T110_0001', 't110-token') \gset
select public.claim_device_for_user(:'owner', 'AO_T110_0001') is not null as claimed \gset
update public.devices set hardware_profile = 't110-profile', firmware_channel = 'beta', firmware_version = '2.2.1' where id = :'device';
insert into public.firmware_releases (
  release_id, firmware_version, hardware_profile, partition_layout, channel, status,
  artifact_url, artifact_sha256, artifact_size_bytes, minimum_partition_layout, previous_stable_release_id, rollout_mode
) values
  ('t110-old', '2.2.1', 't110-profile', 'addone-dual-ota-v1', 'beta', 'archived',
   'https://example.test/old.bin', repeat('a', 64), 1000, 'addone-dual-ota-v1', null, 'all'),
  ('t110-new', '2.2.2', 't110-profile', 'addone-dual-ota-v1', 'beta', 'active',
   'https://example.test/new.bin', repeat('b', 64), 1000, 'addone-dual-ota-v1', 't110-old', 'allowlist');

\set tap 'select * from public.begin_firmware_update(''' :device ''', ''t110-new'')'
select pg_temp.sign_in(:'owner');
savepoint fresh;
select pg_temp.assert(pg_temp.fails(:'tap'), 'a board outside the allowlist starts the release');
select pg_temp.assert((select count(*) = 0 from public.device_firmware_ota_statuses where device_id = :'device'), 'a refused tap left a state behind');
insert into public.firmware_release_rollout_allowlist (release_id, hardware_uid) values ('t110-new', 'AO_T110_0001');
select pg_temp.assert(not pg_temp.fails(:'tap'), 'a board on the allowlist cannot start the release');

rollback to savepoint fresh;
update public.firmware_releases set rollout_mode = 'percentage', rollout_value = public.device_rollout_bucket('AO_T110_0001', 't110-new') where release_id = 't110-new' and public.device_rollout_bucket('AO_T110_0001', 't110-new') > 0;
select pg_temp.assert(public.device_rollout_bucket('AO_T110_0001', 't110-new') = 0 or pg_temp.fails(:'tap'), 'a board outside the percentage starts the release');
update public.firmware_releases set rollout_mode = 'percentage', rollout_value = 100 where release_id = 't110-new';
select pg_temp.assert(not pg_temp.fails(:'tap'), 'at 100 percent it cannot be started');

rollback to savepoint fresh;
select pg_temp.sign_in(null);
select pg_temp.assert(request_status = 'requested', 'an operator is held back') from public.begin_firmware_update(:'device', 't110-new', gen_random_uuid(), 'operator');

rollback;
