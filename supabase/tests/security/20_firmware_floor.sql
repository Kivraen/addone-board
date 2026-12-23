-- R2 design test 19 (file 20). The firmware floor for boards with an
-- identity (3.9): check_device_firmware_release, begin_firmware_update,
-- operator_rollback_firmware_release and the new redeem.
--
-- Fails if: a board with an identity is offered, can start, or can be rolled
-- back to a release below identity_min_firmware_version, or the new redeem
-- accepts an older firmware version; or a board without an identity is
-- affected.

begin;

-- Shared helpers (copied into each R2 test). The board side is computed here
-- with pgcrypto directly, independent of the server's helpers.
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

create function pg_temp.as_service()
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', '', true),
    set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claims', '{"role":"service_role"}', true);
$$;

-- A board's proof key, from a seed.
create function pg_temp.k(p_seed text)
returns bytea language sql immutable as $$
  select extensions.digest(convert_to('r2-test-board:' || p_seed, 'UTF8'), 'sha256');
$$;

create function pg_temp.khex(p_seed text)
returns text language sql immutable as $$
  select encode(pg_temp.k(p_seed), 'hex');
$$;

create function pg_temp.uid(p_seed text)
returns text language sql immutable as $$
  select 'AK_' || upper(encode(substr(extensions.digest(convert_to('addone-uid-v1' || chr(10), 'UTF8') || pg_temp.k(p_seed), 'sha256'), 1, 12), 'hex'));
$$;

create function pg_temp.proof_k(p_key bytea, p_uid text, p_claim text, p_token text, p_epoch bigint)
returns text language sql immutable as $$
  select encode(extensions.hmac(convert_to(
    'addone-claim-v1' || chr(10) || p_uid || chr(10) || p_claim || chr(10)
    || encode(extensions.digest(convert_to(p_token, 'UTF8'), 'sha256'), 'hex') || chr(10) || p_epoch::text,
    'UTF8'), p_key, 'sha256'), 'hex');
$$;

create function pg_temp.session(p_user uuid, p_flow text default 'onboarding', p_device uuid default null)
returns text language plpgsql as $$
declare
  token text;
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  select s.claim_token into token
  from public.create_device_onboarding_session(null, null, '00:00:00', p_flow, p_device) s;
  reset role;
  return token;
end;
$$;

create function pg_temp.session_row(p_claim text)
returns public.device_onboarding_sessions language sql as $$
  select * from public.device_onboarding_sessions where claim_token_hash = public.hash_claim_token(p_claim);
$$;

create function pg_temp.session_status(p_claim text)
returns text language sql as $$
  select status::text from public.device_onboarding_sessions where claim_token_hash = public.hash_claim_token(p_claim);
$$;

create function pg_temp.bind(p_user uuid, p_claim text, p_uid text)
returns text language plpgsql as $$
declare
  result text;
  target_session uuid := (pg_temp.session_row(p_claim)).id;
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  begin
    perform public.bind_device_onboarding_session(target_session, p_uid);
    result := 'bound';
  exception when others then
    result := 'raised: ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

create function pg_temp.redeem(p_claim text, p_uid text, p_token text, p_epoch bigint, p_key_hex text, p_proof text, p_firmware text default '3.0.0')
returns jsonb language plpgsql as $$
declare
  result jsonb;
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  begin
    result := public.redeem_device_claim_with_identity(p_claim, p_uid, p_token, p_epoch, 'hmac-sha256-v1', p_key_hex, p_proof, null, p_firmware, null);
  exception when others then
    result := jsonb_build_object('status', 'raised', 'reason', sqlerrm);
  end;
  reset role;
  return result;
end;
$$;

-- The real board for seed p_seed answering a claim.
create function pg_temp.redeem_board(p_seed text, p_claim text, p_token text, p_epoch bigint default 0, p_send_key boolean default true, p_firmware text default '3.0.0')
returns jsonb language sql as $$
  select pg_temp.redeem(
    p_claim, pg_temp.uid(p_seed), p_token, p_epoch,
    case when p_send_key then pg_temp.khex(p_seed) end,
    pg_temp.proof_k(pg_temp.k(p_seed), pg_temp.uid(p_seed), p_claim, p_token, p_epoch),
    p_firmware);
$$;

-- An old AO_ board (MAC ID) on new firmware with key seed p_seed.
create function pg_temp.redeem_mac_board(p_seed text, p_uid text, p_claim text, p_token text, p_epoch bigint default 0, p_send_key boolean default true)
returns jsonb language sql as $$
  select pg_temp.redeem(
    p_claim, p_uid, p_token, p_epoch,
    case when p_send_key then pg_temp.khex(p_seed) end,
    pg_temp.proof_k(pg_temp.k(p_seed), p_uid, p_claim, p_token, p_epoch));
$$;

-- Shipped firmware: the old RPC. Returns the session status, or "raised: ...".
create function pg_temp.old_redeem(p_claim text, p_uid text, p_token text, p_epoch bigint default 0)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  begin
    select s.status::text into result
    from public.redeem_device_onboarding_claim(p_claim, p_uid, null, '2.0.0', null, p_token, p_epoch) s;
  exception when others then
    result := 'raised: ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

create function pg_temp.owner_of(p_uid text)
returns uuid language sql as $$
  select m.user_id
  from public.device_memberships m
  join public.devices d on d.id = m.device_id
  where d.hardware_uid = p_uid and m.role = 'owner' and m.status = 'approved';
$$;

create function pg_temp.device_id(p_uid text)
returns uuid language sql as $$
  select id from public.devices where hardware_uid = p_uid;
$$;

create function pg_temp.event_count(p_kind text default null)
returns bigint language sql as $$
  select count(*) from public.device_identity_events where p_kind is null or kind = p_kind;
$$;

-- A self-built board registered and claimed by p_user through the normal
-- flow (session, bind, redeem). Returns the answer.
create function pg_temp.register_board(p_user uuid, p_seed text, p_token text)
returns jsonb language plpgsql as $$
declare
  claim text := pg_temp.session(p_user);
begin
  perform pg_temp.bind(p_user, claim, pg_temp.uid(p_seed));
  return pg_temp.redeem_board(p_seed, claim, p_token);
end;
$$;

-- The tests age event rows to move a limit's window; the append-only guard
-- is switched off for that inside this rolled-back transaction only.
alter table public.device_identity_events disable trigger device_identity_events_append_only;

insert into auth.users (id, email, aud, role) values
  ('20000000-0000-4000-8000-00000000000a', 't20-owner@example.test', 'authenticated', 'authenticated');

create function pg_temp.release(p_id text, p_version text, p_status public.firmware_release_status, p_previous text)
returns void language sql as $$
  insert into public.firmware_releases (
    release_id, firmware_version, hardware_profile, partition_layout, channel, status,
    artifact_url, artifact_sha256, artifact_size_bytes, minimum_partition_layout,
    previous_stable_release_id, allow_downgrade_to_previous_stable
  ) values (
    p_id, p_version, 'addone-v1', 'addone-dual-ota-v1', 'beta', p_status,
    'https://example.test/' || p_id || '.bin', repeat('a', 64), 1000, 'addone-dual-ota-v1',
    p_previous, true
  );
$$;

create function pg_temp.check(p_uid text, p_token text, p_current text default '2.0.0', p_current_release text default null)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  select c.decision || '/' || c.reason into result
  from public.check_device_firmware_release(p_uid, p_token, p_current, p_current_release, 'addone-dual-ota-v1') c;
  reset role;
  return result;
end;
$$;

create function pg_temp.begin_update(p_user uuid, p_device uuid, p_release text)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  begin
    perform public.begin_firmware_update(p_device, p_release);
    result := 'started';
  exception when others then
    result := 'raised: ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

-- A board with an identity, and one without, both owned and on beta.
select pg_temp.register_board('20000000-0000-4000-8000-00000000000a', 't20-ak', 't20-ak-token') ->> 'status' as reg \gset
select pg_temp.uid('t20-ak') as uid_ak \gset
select pg_temp.device_id(:'uid_ak') as dev_ak \gset
select id as dev_ao from public.register_factory_device('AO_T20_0001', 't20-ao-token') \gset
select public.claim_device_for_user('20000000-0000-4000-8000-00000000000a', 'AO_T20_0001') is not null as claimed \gset
update public.devices set hardware_profile = 'addone-v1', firmware_channel = 'beta' where id in (:'dev_ak', :'dev_ao');

select pg_temp.release('t20-base', '1.0.0', 'archived', null) is not null as r \gset
select pg_temp.release('t20-low', '2.5.0', 'active', 't20-base') is not null as r \gset
update public.device_identity_settings set identity_min_firmware_version = '3.0.0';

-- ---------------------------------------------------------------------------
-- check_device_firmware_release
-- ---------------------------------------------------------------------------

select pg_temp.check(:'uid_ak', 't20-ak-token') as check_ak \gset
select pg_temp.check('AO_T20_0001', 't20-ao-token') as check_ao \gset
select pg_temp.assert(:'check_ak' = 'blocked/identity_floor', 'a board with an identity was offered a release below the floor: ' || :'check_ak');
select pg_temp.assert(:'check_ao' = 'available/user_confirmation_required', 'a board without an identity was affected by the floor: ' || :'check_ao');

-- An unreadable release version counts as below the floor.
update public.firmware_releases set firmware_version = 'nightly' where release_id = 't20-low';
select pg_temp.check(:'uid_ak', 't20-ak-token') as check_unreadable \gset
select pg_temp.assert(:'check_unreadable' = 'blocked/identity_floor', 'an unreadable version passed the floor: ' || :'check_unreadable');
update public.firmware_releases set firmware_version = '2.5.0' where release_id = 't20-low';

-- ---------------------------------------------------------------------------
-- begin_firmware_update
-- ---------------------------------------------------------------------------

select pg_temp.begin_update('20000000-0000-4000-8000-00000000000a', :'dev_ak', 't20-low') as begin_ak \gset
select pg_temp.begin_update('20000000-0000-4000-8000-00000000000a', :'dev_ao', 't20-low') as begin_ao \gset
select pg_temp.assert(:'begin_ak' like 'raised:%minimum version%', 'begin_firmware_update started a release below the floor: ' || :'begin_ak');
select pg_temp.assert(:'begin_ao' = 'started', 'begin_firmware_update refused a board without an identity: ' || :'begin_ao');

-- ---------------------------------------------------------------------------
-- The previous-stable (operator rollback) branch of the check
-- ---------------------------------------------------------------------------

update public.firmware_releases set status = 'paused' where release_id = 't20-low';
select pg_temp.release('t20-high', '3.1.0', 'rolled_back', 't20-low') is not null as r \gset
insert into public.device_firmware_update_requests (device_id, release_id, status, request_source, request_key)
values (:'dev_ak', 't20-low', 'requested', 'operator', 't20-operator-request');
select pg_temp.check(:'uid_ak', 't20-ak-token', '3.1.0', 't20-high') as check_rollback \gset
select pg_temp.assert(:'check_rollback' = 'blocked/identity_floor', 'the previous-stable branch installed a release below the floor: ' || :'check_rollback');
select pg_temp.assert(
  (select status = 'cancelled' from public.device_firmware_update_requests where request_key = 't20-operator-request'),
  'the refused operator request was left open'
);

-- Without the floor, the same branch installs.
update public.device_identity_settings set identity_min_firmware_version = null;
insert into public.device_firmware_update_requests (device_id, release_id, status, request_source, request_key)
values (:'dev_ak', 't20-low', 'requested', 'operator', 't20-operator-request-2');
select pg_temp.check(:'uid_ak', 't20-ak-token', '3.1.0', 't20-high') as check_rollback_no_floor \gset
select pg_temp.assert(:'check_rollback_no_floor' = 'install_ready/operator_rollback', 'setup: the rollback branch does not install without a floor: ' || :'check_rollback_no_floor');
update public.device_identity_settings set identity_min_firmware_version = '3.0.0';

-- ---------------------------------------------------------------------------
-- operator_rollback_firmware_release
-- ---------------------------------------------------------------------------

update public.firmware_releases set status = 'active' where release_id = 't20-high';
select pg_temp.as_service() is not null as service \gset
set local role service_role;
do $$
begin
  perform public.operator_rollback_firmware_release('t20-high');
  perform set_config('t20.rollback', 'done', true);
exception when others then
  perform set_config('t20.rollback', 'raised: ' || sqlerrm, true);
end;
$$;
reset role;
select pg_temp.assert(current_setting('t20.rollback') like 'raised:%minimum version%', 'a rollback below the floor was allowed with a board with an identity on the channel: ' || current_setting('t20.rollback'));
select pg_temp.assert((select status = 'active' from public.firmware_releases where release_id = 't20-high'), 'the refused rollback changed a release');

-- No board with an identity on the channel: allowed.
update public.devices set firmware_channel = 'stable' where id = :'dev_ak';
select pg_temp.as_service() is not null as service \gset
set local role service_role;
select rollback_target_status::text as rolled from public.operator_rollback_firmware_release('t20-high') \gset
reset role;
select pg_temp.assert(:'rolled' = 'active', 'a rollback with no board with an identity on the channel was refused');

-- ---------------------------------------------------------------------------
-- The new redeem refuses an older firmware version
-- ---------------------------------------------------------------------------

select pg_temp.session('20000000-0000-4000-8000-00000000000a') as c_old \gset
select pg_temp.redeem_board('t20-ak', :'c_old', 't20-ak-token-2', 0, false, '2.9.0') ->> 'reason' as old_fw \gset
select pg_temp.session('20000000-0000-4000-8000-00000000000a') as c_new \gset
select pg_temp.redeem_board('t20-ak', :'c_new', 't20-ak-token-2', 0, false, '3.0.0') ->> 'status' as new_fw \gset
select pg_temp.assert(:'old_fw' = 'firmware_too_old', 'the new redeem accepted firmware below the floor: ' || :'old_fw');
select pg_temp.assert(:'new_fw' = 'claimed', 'the new redeem refused firmware at the floor: ' || :'new_fw');

rollback;
