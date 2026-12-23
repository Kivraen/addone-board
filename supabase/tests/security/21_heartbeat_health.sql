-- R2 design test 20 (file 21). The heartbeat reports storage usage without
-- breaking shipped callers.
--
-- Fails if: the five-argument call (shipped firmware, gateway) no longer
-- resolves; the new fields are not stored; more than one device_heartbeat
-- function exists (PostgREST could not choose).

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
  ('21000000-0000-4000-8000-00000000000a', 't21-owner@example.test', 'authenticated', 'authenticated');

select id as dev from public.register_factory_device('AO_T21_0001', 't21-token') \gset
select public.claim_device_for_user('21000000-0000-4000-8000-00000000000a', 'AO_T21_0001') is not null as claimed \gset

select pg_temp.assert(
  (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'device_heartbeat') = 1,
  'more than one device_heartbeat function exists'
);
select pg_temp.assert(
  has_function_privilege('anon', 'public.device_heartbeat(text, text, text, text, timestamptz, integer, integer)', 'execute')
  and has_function_privilege('authenticated', 'public.device_heartbeat(text, text, text, text, timestamptz, integer, integer)', 'execute'),
  'device_heartbeat is not executable by the device roles'
);

select pg_temp.sign_in(null) is not null as signed \gset
set local role anon;
-- Shipped firmware: five positional arguments.
select firmware_version as v1 from public.device_heartbeat('AO_T21_0001', 't21-token', '2.0.0', 'addone-v1', now()) \gset
-- The gateway and others: named arguments, some left out.
select firmware_version as v2 from public.device_heartbeat(p_hardware_uid => 'AO_T21_0001', p_device_auth_token => 't21-token', p_firmware_version => '2.0.1') \gset
reset role;
select pg_temp.assert(:'v1' = '2.0.0' and :'v2' = '2.0.1', 'old heartbeat calls did not resolve');
select pg_temp.assert((select count(*) from public.device_health where device_id = :'dev') = 0, 'a heartbeat without storage fields wrote a health row');

set local role anon;
select id is not null as ok from public.device_heartbeat('AO_T21_0001', 't21-token', '3.0.0', null, now(), 120, 380) \gset
reset role;
select pg_temp.assert(
  (select nvs_used_entries = 120 and nvs_free_entries = 380 and reported_at > now() - interval '1 minute' from public.device_health where device_id = :'dev'),
  'the storage fields were not stored'
);

set local role anon;
select id is not null as ok from public.device_heartbeat(p_hardware_uid => 'AO_T21_0001', p_device_auth_token => 't21-token', p_nvs_used_entries => 130, p_nvs_free_entries => -5) \gset
reset role;
select pg_temp.assert(
  (select nvs_used_entries = 130 and nvs_free_entries is null from public.device_health where device_id = :'dev'),
  'storage fields were not updated, or an impossible value was stored'
);

-- A wrong credential is still refused.
set local role anon;
do $$
begin
  perform public.device_heartbeat('AO_T21_0001', 'wrong', null, null, now(), 1, 1);
  perform set_config('t21.wrong', 'accepted', true);
exception when others then
  perform set_config('t21.wrong', 'refused', true);
end;
$$;
reset role;
select pg_temp.assert(current_setting('t21.wrong') = 'refused', 'a heartbeat with a wrong credential was accepted');

rollback;
