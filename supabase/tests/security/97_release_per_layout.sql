-- One active firmware release per layout (20261224120000).
--
-- Fails if: a board is offered the release of the other layout although its
-- own has one; the owner's update card disagrees with the board; two releases
-- are active for one layout; or starting or taking back a release for one
-- layout changes the other.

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
    set_config('request.jwt.claim.sub', p_user_id::text, true),
    set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claims', json_build_object('sub', p_user_id, 'role', 'authenticated')::text, true);
$$;

create function pg_temp.release(p_id text, p_layout text, p_size bigint, p_status public.firmware_release_status, p_previous text, p_version text default '3.0.0')
returns void language sql as $$
  insert into public.firmware_releases (
    release_id, firmware_version, hardware_profile, partition_layout, channel, status,
    artifact_url, artifact_sha256, artifact_size_bytes, minimum_partition_layout,
    previous_stable_release_id, allow_downgrade_to_previous_stable
  ) values (
    p_id, p_version, 't97-profile', p_layout, 'beta', p_status,
    'https://example.test/' || p_id || '.bin', repeat('a', 64), p_size, p_layout, p_previous, true
  );
$$;

create function pg_temp.check(p_layout text)
returns text language sql as $$
  select c.decision || '/' || c.reason || '/' || coalesce(c.target_release_id, '-')
  from public.check_device_firmware_release('AO_T97_0001', 't97-token', '2.0.0', null, p_layout) c;
$$;

create function pg_temp.card()
returns text language sql as $$
  select s.availability_reason || '/' || coalesce(s.available_release_id, '-')
  from public.get_device_firmware_update_summary((select id from public.devices where hardware_uid = 'AO_T97_0001'), '9.0.0') s;
$$;


create function pg_temp.act_as_operator()
returns void language sql as $$
  select
    set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claims', '{"role":"service_role"}', true);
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

create function pg_temp.status(p_id text)
returns text language sql as $$
  select status::text from public.firmware_releases where release_id = p_id;
$$;

insert into auth.users (id, email, aud, role)
values ('97000000-0000-4000-8000-00000000000a', 't97@example.test', 'authenticated', 'authenticated');
select id as device_id from public.register_factory_device('AO_T97_0001', 't97-token') \gset
select public.claim_device_for_user('97000000-0000-4000-8000-00000000000a', 'AO_T97_0001') is not null as claimed \gset
update public.devices set hardware_profile = 't97-profile', firmware_channel = 'beta' where id = :'device_id';
select pg_temp.sign_in('97000000-0000-4000-8000-00000000000a');

select pg_temp.release('t97-old', 'addone-dual-ota-v1', 1000, 'archived', null, '2.1.0');
select pg_temp.release('t97-v1', 'addone-dual-ota-v1', 1000, 'active', 't97-old');
select pg_temp.release('t97-v2', 'addone-dual-ota-v2', 2000000, 'draft', 't97-old');
select pg_temp.release('t97-v2-next', 'addone-dual-ota-v2', 2000000, 'draft', 't97-v2', '3.1.0');
select pg_temp.release('t97-v1-next', 'addone-dual-ota-v1', 1000, 'draft', 't97-v1', '3.1.0');

select pg_temp.assert(pg_temp.check('addone-dual-ota-v2') = 'available/user_confirmation_required/t97-v1', 'without its own release a v2 board takes the v1 one: ' || pg_temp.check('addone-dual-ota-v2'));

select pg_temp.act_as_operator();
select pg_temp.assert(pg_temp.fails($$select * from public.operator_activate_firmware_release('t97-v2')$$), 'a first v2 release fell back to a release that is not active');
update public.firmware_releases set previous_stable_release_id = 't97-v1' where release_id = 't97-v2';
select release_id = 't97-v2' and archived_release_id is null as ok from public.operator_activate_firmware_release('t97-v2') \gset
select pg_temp.assert(:'ok', 'the first v2 release archived another one');
select pg_temp.assert(pg_temp.status('t97-v1') = 'active', 'the v1 release went away with the first v2 one');

select pg_temp.assert(pg_temp.fails($$select pg_temp.release('t97-second', 'addone-dual-ota-v1', 1000, 'active', 't97-old')$$), 'two active releases for one layout');

select pg_temp.sign_in('97000000-0000-4000-8000-00000000000a');
select pg_temp.assert(pg_temp.check('addone-dual-ota-v1') = 'available/user_confirmation_required/t97-v1', 'v1 board: ' || pg_temp.check('addone-dual-ota-v1'));
select pg_temp.assert(pg_temp.card() = 'user_confirmation_required/t97-v1', 'card of a v1 board: ' || pg_temp.card());
select pg_temp.assert(pg_temp.check('addone-dual-ota-v2') = 'available/user_confirmation_required/t97-v2', 'v2 board: ' || pg_temp.check('addone-dual-ota-v2'));
select pg_temp.assert(pg_temp.card() = 'user_confirmation_required/t97-v2', 'card of a v2 board: ' || pg_temp.card());
update public.devices set partition_layout = null where id = :'device_id';
select pg_temp.assert(pg_temp.card() = 'user_confirmation_required/t97-v1', 'card of a board that reported nothing: ' || pg_temp.card());
select pg_temp.assert(split_part(pg_temp.check('something-else'), '/', 2) = 'partition_layout_mismatch', 'an unknown layout was offered a release');

-- A v2 board outside the rollout of its own release isn't sent to the small one.
update public.firmware_releases set rollout_mode = 'allowlist' where release_id = 't97-v2';
select pg_temp.assert(pg_temp.check('addone-dual-ota-v2') = 'none/not_in_rollout/-', 'v2 board outside the rollout: ' || pg_temp.check('addone-dual-ota-v2'));

-- A board that reports an unknown layout gets the release before the rollout is
-- checked. The answer must not name the boards on the list.
insert into public.firmware_release_rollout_allowlist (release_id, hardware_uid) values ('t97-v2', 'AO_T97_SECRET'), ('t97-v1', 'AO_T97_SECRET');
update public.firmware_releases set rollout_mode = 'allowlist' where release_id = 't97-v1';
select pg_temp.assert((
  select c.reason = 'partition_layout_mismatch' and c.release -> 'rollout' = '{"mode": "allowlist"}'::jsonb and c.release::text !~ 'SECRET'
  from public.check_device_firmware_release('AO_T97_0001', 't97-token', '2.0.0', null, 'something-else') c
), 'the answer to a board names other boards');
select pg_temp.assert(not exists (
  select 1 from public.firmware_releases releases where public.build_firmware_release_envelope(releases.release_id)::text ~ 'AO_'
), 'an envelope holds a hardware ID');
delete from public.firmware_release_rollout_allowlist where hardware_uid = 'AO_T97_SECRET';
update public.firmware_releases set rollout_mode = 'all' where release_id in ('t97-v1', 't97-v2');

-- An owner's own build refuses our updates, so nothing is offered.
savepoint before_own_build;
update public.devices set firmware_version = '2.0.1-mine.1', partition_layout = 'addone-dual-ota-v2' where id = :'device_id';
select pg_temp.assert(pg_temp.card() = 'up_to_date/t97-v2', 'card of an own build: ' || pg_temp.card());
select pg_temp.assert((
  select c.decision || '/' || c.reason from public.check_device_firmware_release('AO_T97_0001', 't97-token', '2.0.1-mine.1', null, 'addone-dual-ota-v2') c
) = 'none/up_to_date', 'an own build was offered a release');
select pg_temp.assert(not public.is_own_firmware_build('2.0.0-mineral.1') and not public.is_own_firmware_build('2.2.0') and public.is_own_firmware_build('2.0.1-mine'), 'which versions are own builds');
rollback to savepoint before_own_build;

-- Both releases have version 3.0.0: the records name the one the board has.
savepoint before_records;
create function pg_temp.recorded(p_layout text, p_state public.device_firmware_ota_state, p_target text)
returns text language plpgsql as $$
declare
  board uuid := (select id from public.devices where hardware_uid = 'AO_T97_0001');
begin
  update public.devices set firmware_version = '3.0.0', partition_layout = p_layout where id = board;
  delete from public.device_firmware_ota_statuses where device_id = board;
  insert into public.device_firmware_ota_statuses (device_id, current_state, target_release_id, reported_firmware_version)
  values (board, p_state, p_target, '2.0.0');
  perform public.device_heartbeat('AO_T97_0001', 't97-token', '3.0.0');
  return (select current_state || '/' || confirmed_release_id from public.device_firmware_ota_statuses where device_id = board);
end;
$$;
update public.firmware_releases set created_at = now() + interval '1 hour' where release_id = 't97-v2';
select pg_temp.assert(pg_temp.recorded('addone-dual-ota-v1', 'rebooting', 't97-v1') = 'succeeded/t97-v1', 'record of a v1 board');
select pg_temp.assert(pg_temp.recorded('addone-dual-ota-v2', 'rebooting', 't97-v2') = 'succeeded/t97-v2', 'record of a v2 board');
select pg_temp.assert(pg_temp.recorded('addone-dual-ota-v2', 'rebooting', 't97-v1') = 'succeeded/t97-v1', 'record of a v2 board that installed the small file');
select pg_temp.assert(pg_temp.recorded('addone-dual-ota-v1', 'available', null) = 'succeeded/t97-v1', 'record of a v1 board without a target');
select pg_temp.assert(pg_temp.recorded('addone-dual-ota-v2', 'available', null) = 'succeeded/t97-v2', 'record of a v2 board without a target');
rollback to savepoint before_records;

-- Taken back, v2 boards have the v1 release again and v1 boards notice nothing.
select pg_temp.act_as_operator();
savepoint before_rollback;
select rollback_target_release_id = 't97-v1' and rollback_target_status = 'active' as ok from public.operator_rollback_firmware_release('t97-v2') \gset
select pg_temp.assert(:'ok' and pg_temp.status('t97-v2') = 'rolled_back', 'the first v2 release could not be taken back');
select pg_temp.sign_in('97000000-0000-4000-8000-00000000000a');
select pg_temp.assert(pg_temp.check('addone-dual-ota-v2') = 'available/user_confirmation_required/t97-v1', 'v2 board after the rollback: ' || pg_temp.check('addone-dual-ota-v2'));
rollback to savepoint before_rollback;

-- The next release of one layout replaces only that one, and comes back alone.
select pg_temp.act_as_operator();
select archived_release_id = 't97-v1' as ok from public.operator_activate_firmware_release('t97-v1-next') \gset
select pg_temp.assert(:'ok' and pg_temp.status('t97-v2') = 'active', 'the next v1 release touched the v2 one');
select pg_temp.assert(pg_temp.fails($$select * from public.operator_rollback_firmware_release('t97-v2')$$), 'a rollback brought an old v1 release back over a newer one');
select archived_release_id = 't97-v2' as ok from public.operator_activate_firmware_release('t97-v2-next') \gset
select pg_temp.assert(:'ok' and pg_temp.status('t97-v1-next') = 'active', 'the next v2 release touched the v1 one');
select rollback_target_release_id = 't97-v2' as ok from public.operator_rollback_firmware_release('t97-v2-next') \gset
select pg_temp.assert(:'ok' and pg_temp.status('t97-v2') = 'active' and pg_temp.status('t97-v1-next') = 'active', 'taking back the next v2 release');

rollback;
