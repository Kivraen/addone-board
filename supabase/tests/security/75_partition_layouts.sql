-- Firmware releases for the larger update slots (20261222100400).
--
-- Fails if: a board with the larger slots is refused a release made for the
-- smaller ones; a board with the smaller slots is offered a release that
-- needs the larger ones; an image too large for its slot can be registered;
-- or the owner's update card disagrees with the board.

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

create function pg_temp.release(p_id text, p_layout text, p_size bigint, p_status public.firmware_release_status, p_previous text)
returns void language sql as $$
  insert into public.firmware_releases (
    release_id, firmware_version, hardware_profile, partition_layout, channel, status,
    artifact_url, artifact_sha256, artifact_size_bytes, minimum_partition_layout,
    previous_stable_release_id, allow_downgrade_to_previous_stable
  ) values (
    p_id, '3.0.0', 't75-profile', p_layout, 'beta', p_status,
    'https://example.test/' || p_id || '.bin', repeat('a', 64), p_size, p_layout, p_previous, true
  );
$$;

create function pg_temp.refused(p_layout text, p_size bigint)
returns boolean language plpgsql as $$
begin
  perform pg_temp.release('t75-size', p_layout, p_size, 'draft', null);
  delete from public.firmware_releases where release_id = 't75-size';
  return false;
exception when check_violation then
  return true;
end;
$$;

create function pg_temp.check(p_layout text)
returns text language sql as $$
  select c.decision || '/' || c.reason
  from public.check_device_firmware_release('AO_T75_0001', 't75-token', '2.0.0', null, p_layout) c;
$$;

create function pg_temp.card()
returns text language sql as $$
  select s.availability_reason
  from public.get_device_firmware_update_summary((select id from public.devices where hardware_uid = 'AO_T75_0001'), '9.0.0') s;
$$;

select pg_temp.assert(not pg_temp.refused('addone-dual-ota-v1', 1310720), 'a v1 image that fits was refused');
select pg_temp.assert(pg_temp.refused('addone-dual-ota-v1', 1310721), 'a v1 image larger than its slot was accepted');
select pg_temp.assert(not pg_temp.refused('addone-dual-ota-v2', 2031616), 'a v2 image that fits was refused');
select pg_temp.assert(pg_temp.refused('addone-dual-ota-v2', 2031617), 'a v2 image larger than its slot was accepted');
select pg_temp.assert(pg_temp.refused('addone-dual-ota-v3', 1000), 'an unknown layout was accepted');

insert into auth.users (id, email, aud, role)
values ('75000000-0000-4000-8000-00000000000a', 't75@example.test', 'authenticated', 'authenticated');
select id as device_id from public.register_factory_device('AO_T75_0001', 't75-token') \gset
select public.claim_device_for_user('75000000-0000-4000-8000-00000000000a', 'AO_T75_0001') is not null as claimed \gset
update public.devices set hardware_profile = 't75-profile', firmware_channel = 'beta' where id = :'device_id';
select pg_temp.sign_in('75000000-0000-4000-8000-00000000000a');

select pg_temp.release('t75-old', 'addone-dual-ota-v1', 1000, 'archived', null);
select pg_temp.release('t75-v1', 'addone-dual-ota-v1', 1000, 'active', 't75-old');
select pg_temp.assert(pg_temp.check('addone-dual-ota-v1') = 'available/user_confirmation_required', 'v1 board, v1 release: ' || pg_temp.check('addone-dual-ota-v1'));
select pg_temp.assert(pg_temp.check('addone-dual-ota-v2') = 'available/user_confirmation_required', 'v2 board, v1 release: ' || pg_temp.check('addone-dual-ota-v2'));
select pg_temp.assert(pg_temp.card() = 'user_confirmation_required', 'the card hides a v1 release from a v2 board');
select pg_temp.assert(pg_temp.check('something-else') = 'blocked/partition_layout_mismatch', 'an unknown layout was offered a release');

update public.firmware_releases set status = 'archived' where release_id = 't75-v1';
select pg_temp.release('t75-v2', 'addone-dual-ota-v2', 2000000, 'active', 't75-old');
select pg_temp.assert(pg_temp.check('addone-dual-ota-v2') = 'available/user_confirmation_required', 'v2 board, v2 release: ' || pg_temp.check('addone-dual-ota-v2'));
select pg_temp.assert(pg_temp.card() = 'user_confirmation_required', 'the card hides a v2 release from a v2 board');
select pg_temp.assert(pg_temp.check('addone-dual-ota-v1') = 'blocked/partition_layout_mismatch', 'v1 board, v2 release: ' || pg_temp.check('addone-dual-ota-v1'));
select pg_temp.assert(pg_temp.card() = 'partition_layout_unknown', 'the card offers a v2 release to a v1 board');
update public.devices set partition_layout = null where id = :'device_id';
select pg_temp.assert(pg_temp.card() = 'partition_layout_unknown', 'a board that reported nothing counts as v2');

rollback;
