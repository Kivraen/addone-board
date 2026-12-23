-- R2 design test 18 (file 19). Grants and row access for the identity tables
-- and functions.
--
-- Fails if: an API role can read proof keys, write identity events, read
-- storage health or settings (clients); an internal function is executable
-- by an API role; an owner can delete a device row directly; a viewer can
-- read reclaim_user_id.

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
  ('19000000-0000-4000-8000-00000000000a', 't19-owner@example.test', 'authenticated', 'authenticated'),
  ('19000000-0000-4000-8000-00000000000b', 't19-viewer@example.test', 'authenticated', 'authenticated');

create function pg_temp.try_as(p_role text, p_user uuid, p_sql text)
returns text language plpgsql as $$
declare
  result text;
begin
  if p_role = 'service_role' then
    perform pg_temp.as_service();
  else
    perform pg_temp.sign_in(p_user);
  end if;
  execute format('set local role %I', p_role);
  begin
    execute p_sql;
    result := 'allowed';
  exception when insufficient_privilege then
    result := 'denied';
  when others then
    result := 'error: ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

select pg_temp.register_board('19000000-0000-4000-8000-00000000000a', 't19-b1', 't19-token') ->> 'status' as reg \gset
select pg_temp.device_id(pg_temp.uid('t19-b1')) as dev1 \gset
select pg_temp.assert(:'reg' = 'claimed', 'setup: registration failed');

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

do $$
declare
  api_role text;
  outcome text;
begin
  foreach api_role in array array['anon', 'authenticated', 'service_role'] loop
    outcome := pg_temp.try_as(api_role, '19000000-0000-4000-8000-00000000000a', 'select * from public.device_identities');
    perform pg_temp.assert(outcome = 'denied', api_role || ' can read device_identities: ' || outcome);

    outcome := pg_temp.try_as(api_role, '19000000-0000-4000-8000-00000000000a',
      'insert into public.device_identity_events (kind) values (''claim'')');
    perform pg_temp.assert(outcome = 'denied', api_role || ' can write device_identity_events: ' || outcome);

    outcome := pg_temp.try_as(api_role, '19000000-0000-4000-8000-00000000000a',
      'update public.device_identity_events set user_id = null');
    perform pg_temp.assert(outcome = 'denied', api_role || ' can update device_identity_events: ' || outcome);

    outcome := pg_temp.try_as(api_role, '19000000-0000-4000-8000-00000000000a',
      'delete from public.device_identity_events');
    perform pg_temp.assert(outcome = 'denied', api_role || ' can delete device_identity_events: ' || outcome);

    outcome := pg_temp.try_as(api_role, '19000000-0000-4000-8000-00000000000a',
      'insert into public.device_health (device_id) select id from public.devices limit 1');
    perform pg_temp.assert(outcome = 'denied', api_role || ' can write device_health: ' || outcome);
  end loop;

  foreach api_role in array array['anon', 'authenticated'] loop
    outcome := pg_temp.try_as(api_role, '19000000-0000-4000-8000-00000000000a', 'select * from public.device_identity_events');
    perform pg_temp.assert(outcome = 'denied', api_role || ' can read device_identity_events: ' || outcome);
    outcome := pg_temp.try_as(api_role, '19000000-0000-4000-8000-00000000000a', 'select * from public.device_health');
    perform pg_temp.assert(outcome = 'denied', api_role || ' can read device_health: ' || outcome);
    outcome := pg_temp.try_as(api_role, '19000000-0000-4000-8000-00000000000a', 'select * from public.device_identity_settings');
    perform pg_temp.assert(outcome = 'denied', api_role || ' can read device_identity_settings: ' || outcome);
    outcome := pg_temp.try_as(api_role, '19000000-0000-4000-8000-00000000000a', 'update public.device_identity_settings set self_registration_enabled = false');
    perform pg_temp.assert(outcome = 'denied', api_role || ' can change device_identity_settings: ' || outcome);
  end loop;

  outcome := pg_temp.try_as('service_role', null, 'select * from public.device_identity_events');
  perform pg_temp.assert(outcome = 'allowed', 'service_role cannot read device_identity_events: ' || outcome);
  outcome := pg_temp.try_as('service_role', null, 'select * from public.device_health');
  perform pg_temp.assert(outcome = 'allowed', 'service_role cannot read device_health: ' || outcome);
  outcome := pg_temp.try_as('service_role', null, 'update public.device_identity_settings set debug_proof_echo = false');
  perform pg_temp.assert(outcome = 'allowed', 'service_role cannot update device_identity_settings: ' || outcome);
end;
$$;

-- Events are append-only even for the table owner.
alter table public.device_identity_events enable trigger device_identity_events_append_only;
do $$
begin
  update public.device_identity_events set user_id = null;
  perform set_config('t19.update', 'allowed', true);
exception when insufficient_privilege then
  perform set_config('t19.update', 'denied', true);
end;
$$;
alter table public.device_identity_events disable trigger device_identity_events_append_only;
select pg_temp.assert(current_setting('t19.update') = 'denied', 'device_identity_events rows can be updated');

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

do $$
declare
  signature text;
  api_role text;
begin
  foreach signature in array array[
    'public.device_identity_clean_token(text)',
    'public.device_identity_uid_is_wellformed(text)',
    'public.device_identity_uid_is_fingerprint_form(text)',
    'public.device_identity_key_from_hex(text)',
    'public.device_identity_uid_for_key(bytea)',
    'public.device_claim_message(text, text, text, bigint)',
    'public.device_claim_proof_is_valid(bytea, text, text, text, bigint, text)',
    'public.device_claim_message_sha256(text, text, text, bigint)',
    'public.device_claim_answer_message(text)',
    'public.device_claim_refusal(uuid, text, text, boolean, text, jsonb)',
    'public.firmware_version_below_identity_floor(text)',
    'public.redeem_device_claim_internal(boolean, text, text, text, bigint, text, text, text, text, text, text)',
    'public.record_device_identity_event(text, uuid, text, uuid, text)',
    'public.device_identity_current_settings()',
    'public.backfill_device_reclaim_user_ids()',
    'public.guard_device_identity_events_append_only()'
  ] loop
    foreach api_role in array array['public', 'anon', 'authenticated', 'service_role'] loop
      if api_role = 'public' then
        perform pg_temp.assert(
          not exists (
            select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
            where p.oid = signature::regprocedure and acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
          ),
          signature || ' is executable by PUBLIC'
        );
      else
        perform pg_temp.assert(not has_function_privilege(api_role, signature, 'execute'), signature || ' is executable by ' || api_role);
      end if;
    end loop;

    perform pg_temp.assert(
      (select prosecdef and proconfig @> array['search_path=public'] from pg_proc where oid = signature::regprocedure)
      or signature = 'public.guard_device_identity_events_append_only()',
      signature || ' is not SECURITY DEFINER with search_path = public'
    );
  end loop;
end;
$$;

-- Device- and app-facing grants.
select pg_temp.assert(
  has_function_privilege('anon', 'public.redeem_device_claim_with_identity(text, text, text, bigint, text, text, text, text, text, text)', 'execute')
  and has_function_privilege('authenticated', 'public.redeem_device_claim_with_identity(text, text, text, bigint, text, text, text, text, text, text)', 'execute')
  and has_function_privilege('anon', 'public.enroll_device_identity(text, text, text, text)', 'execute')
  and has_function_privilege('anon', 'public.redeem_device_onboarding_claim(text, text, text, text, text, text, bigint)', 'execute')
  and has_function_privilege('authenticated', 'public.bind_device_onboarding_session(uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.bind_device_onboarding_session(uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.operator_revoke_device_identity(uuid, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.operator_revoke_device_identity(uuid, text)', 'execute')
  and has_function_privilege('service_role', 'public.operator_revoke_device_identity(uuid, text)', 'execute'),
  'a device-, app- or operator-facing grant is wrong'
);

-- One function per device-facing name (no PostgREST ambiguity).
select pg_temp.assert(
  (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'redeem_device_onboarding_claim') = 1
  and (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'redeem_device_claim_with_identity') = 1
  and (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'enroll_device_identity') = 1,
  'a device-facing function has more than one overload'
);

-- ---------------------------------------------------------------------------
-- Direct delete of a device row by its owner
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('19000000-0000-4000-8000-00000000000a') is not null as signed \gset
set local role authenticated;
delete from public.devices where id = :'dev1';
reset role;
select pg_temp.assert(pg_temp.device_id(pg_temp.uid('t19-b1')) is not null, 'the owner deleted a device row directly');
select pg_temp.assert(
  not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'devices' and cmd = 'DELETE'),
  'a delete policy on devices still exists'
);

-- ---------------------------------------------------------------------------
-- A viewer sees reclaim_user_id as null
-- ---------------------------------------------------------------------------

insert into public.device_memberships (device_id, user_id, role, status, approved_by_user_id, approved_at)
values (:'dev1', '19000000-0000-4000-8000-00000000000b', 'viewer', 'approved', '19000000-0000-4000-8000-00000000000a', now());
-- Not a state a claim leaves, but it shows the column is masked.
update public.devices set reclaim_user_id = '19000000-0000-4000-8000-00000000000a' where id = :'dev1';

select pg_temp.sign_in('19000000-0000-4000-8000-00000000000b') is not null as signed \gset
set local role authenticated;
select coalesce((select (public.devices(m)).reclaim_user_id::text
                 from public.device_memberships m
                 where m.device_id = :'dev1' and m.user_id = '19000000-0000-4000-8000-00000000000b'), 'null') as viewer_sees \gset
select count(*) as viewer_direct from public.devices where id = :'dev1' \gset
reset role;
select pg_temp.assert(:'viewer_sees' = 'null', 'a viewer can read reclaim_user_id: ' || :'viewer_sees');
select pg_temp.assert(:viewer_direct = 0, 'a viewer can read the devices row directly');

select pg_temp.sign_in('19000000-0000-4000-8000-00000000000a') is not null as signed \gset
set local role authenticated;
select (select (public.devices(m)).reclaim_user_id::text
        from public.device_memberships m
        where m.device_id = :'dev1' and m.user_id = '19000000-0000-4000-8000-00000000000a') as owner_sees \gset
reset role;
select pg_temp.assert(:'owner_sees' = '19000000-0000-4000-8000-00000000000a', 'the owner''s view of reclaim_user_id is wrong');

rollback;
