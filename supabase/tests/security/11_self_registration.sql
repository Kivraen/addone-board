-- R2 design test 10 (file 11). Self-built (AK_) boards register themselves,
-- with no approval step, under automatic limits; they get no broker login
-- until the setting allows it.
--
-- Fails if: a registration succeeds without the key the ID is a fingerprint
-- of, leaves rows behind when refused, needs an approval step, ignores the
-- emergency switch, counts refused attempts towards a limit, lets the global
-- cap flip a setting or stay shut after its window, or a self-built board is
-- issued a broker login while the setting is off.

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

insert into auth.users (id, email, aud, role, created_at) values
  ('11000000-0000-4000-8000-00000000000a', 't11-a@example.test', 'authenticated', 'authenticated', now()),
  ('11000000-0000-4000-8000-00000000000b', 't11-b@example.test', 'authenticated', 'authenticated', now()),
  ('11000000-0000-4000-8000-00000000000c', 't11-old@example.test', 'authenticated', 'authenticated', now() - interval '40 days'),
  ('11000000-0000-4000-8000-00000000000d', 't11-d@example.test', 'authenticated', 'authenticated', now()),
  ('11000000-0000-4000-8000-00000000000e', 't11-e@example.test', 'authenticated', 'authenticated', now()),
  ('11000000-0000-4000-8000-00000000000f', 't11-f@example.test', 'authenticated', 'authenticated', now()),
  ('11000000-0000-4000-8000-000000000010', 't11-g@example.test', 'authenticated', 'authenticated', now());

create function pg_temp.mqtt(p_uid text, p_token text)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  begin
    perform public.issue_device_mqtt_credentials(p_uid, p_token);
    result := 'issued';
  exception when others then
    result := 'raised: ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

-- Defaults: open registration, no broker login for self-built boards, old
-- ownerless boards closed.
select pg_temp.assert(
  (select self_registration_enabled and not broker_login_for_self_registered_enabled and not legacy_ownerless_claim_enabled
          and max_registrations_per_account_30d = 5 and max_owned_devices_per_account = 5
          and max_claims_per_account_24h = 20 and global_registration_alert_24h = 300
          and global_registration_cap_24h = 3000 and global_cap_exempt_account_age_days = 30
          and identity_min_firmware_version is null and not debug_proof_echo
   from public.device_identity_settings),
  'device_identity_settings defaults differ from the design'
);

-- ---------------------------------------------------------------------------
-- A new account registers a board with no approval step
-- ---------------------------------------------------------------------------

select pg_temp.session('11000000-0000-4000-8000-00000000000a') as claim_a1 \gset
select pg_temp.bind('11000000-0000-4000-8000-00000000000a', :'claim_a1', pg_temp.uid('t11-a1')) as bound \gset
select pg_temp.assert(:'bound' = 'bound', 'setup: bind failed: ' || :'bound');
select pg_temp.redeem_board('t11-a1', :'claim_a1', 't11-token-a1') ->> 'status' as a1_status \gset
select pg_temp.assert(:'a1_status' = 'claimed', 'a bound session with the matching key and proof did not register: ' || :'a1_status');
select pg_temp.assert(pg_temp.owner_of(pg_temp.uid('t11-a1')) = '11000000-0000-4000-8000-00000000000a', 'the registering account is not the owner');
select pg_temp.assert(
  (select uid_kind = 'fingerprint' and origin = 'self_registered' and proof_key = pg_temp.k('t11-a1')
   from public.device_identities where device_id = pg_temp.device_id(pg_temp.uid('t11-a1'))),
  'the identity row is missing or wrong'
);
select pg_temp.assert(
  (select count(*) from public.device_identity_events where device_id = pg_temp.device_id(pg_temp.uid('t11-a1')) and kind = 'registered') = 1
  and (select count(*) from public.device_identity_events where device_id = pg_temp.device_id(pg_temp.uid('t11-a1')) and kind = 'claim') = 1,
  'registration did not write one registered and one claim event'
);
select pg_temp.assert(pg_temp.session_status(:'claim_a1') = 'claimed', 'the session is not claimed');
select pg_temp.assert(
  (select public.authenticate_device(pg_temp.uid('t11-a1'), 't11-token-a1')).id = pg_temp.device_id(pg_temp.uid('t11-a1')),
  'the board''s credential was not installed'
);

-- ---------------------------------------------------------------------------
-- A wrong key, or a key that is not the ID's fingerprint, leaves no rows
-- ---------------------------------------------------------------------------

select pg_temp.event_count() as events_before_wrong_key \gset
select pg_temp.session('11000000-0000-4000-8000-00000000000a') as claim_a2 \gset
select pg_temp.bind('11000000-0000-4000-8000-00000000000a', :'claim_a2', pg_temp.uid('t11-a2')) is not null as bound \gset

-- Someone else's key and a valid proof under it, for this ID.
select pg_temp.redeem(:'claim_a2', pg_temp.uid('t11-a2'), 't11-token-a2', 0, pg_temp.khex('t11-other'),
  pg_temp.proof_k(pg_temp.k('t11-other'), pg_temp.uid('t11-a2'), :'claim_a2', 't11-token-a2', 0)) as wrong_key \gset
-- The right key with a proof made by another key.
select pg_temp.redeem(:'claim_a2', pg_temp.uid('t11-a2'), 't11-token-a2', 0, pg_temp.khex('t11-a2'),
  pg_temp.proof_k(pg_temp.k('t11-other'), pg_temp.uid('t11-a2'), :'claim_a2', 't11-token-a2', 0)) as wrong_proof \gset

select pg_temp.assert(
  (:'wrong_key'::jsonb ->> 'reason') = 'identity_proof_invalid' and (:'wrong_proof'::jsonb ->> 'reason') = 'identity_proof_invalid',
  'a wrong key or proof was not refused as identity_proof_invalid: ' || :'wrong_key' || ' ' || :'wrong_proof'
);
select pg_temp.assert(pg_temp.device_id(pg_temp.uid('t11-a2')) is null, 'a refused registration left a device row');
select pg_temp.assert(pg_temp.event_count() = :events_before_wrong_key, 'a refused registration wrote an event');
select pg_temp.assert(pg_temp.session_status(:'claim_a2') = 'awaiting_ap', 'a refused registration changed the session');

-- ---------------------------------------------------------------------------
-- An unknown AO_ ID is refused
-- ---------------------------------------------------------------------------

select pg_temp.session('11000000-0000-4000-8000-00000000000a') as claim_a3 \gset
select pg_temp.redeem_mac_board('t11-mac', 'AO_T11_UNKNOWN', :'claim_a3', 't11-token-a3') as unknown_ao \gset
select pg_temp.assert((:'unknown_ao'::jsonb ->> 'reason') = 'not_registered', 'an unknown AO_ ID was not refused: ' || :'unknown_ao');
select pg_temp.assert(pg_temp.device_id('AO_T11_UNKNOWN') is null, 'an unknown AO_ ID was registered');
select pg_temp.assert(pg_temp.session_status(:'claim_a3') = 'awaiting_ap', 'the refusal for an unknown AO_ ID changed the session');

-- ---------------------------------------------------------------------------
-- Emergency switch
-- ---------------------------------------------------------------------------

update public.device_identity_settings set self_registration_enabled = false;
select pg_temp.register_board('11000000-0000-4000-8000-00000000000a', 't11-a4', 't11-token-a4') ->> 'reason' as closed_reason \gset
select pg_temp.assert(:'closed_reason' = 'registration_closed', 'the emergency switch did not close registration: ' || :'closed_reason');
select pg_temp.assert(pg_temp.device_id(pg_temp.uid('t11-a4')) is null, 'a closed registration left a device row');
update public.device_identity_settings set self_registration_enabled = true;

-- ---------------------------------------------------------------------------
-- Per-account registration cap (5 in 30 days), successes only
-- ---------------------------------------------------------------------------

do $$
declare
  attempt integer;
  claim text;
  answer jsonb;
begin
  -- Ten refused attempts first.
  for attempt in 1..10 loop
    claim := pg_temp.session('11000000-0000-4000-8000-00000000000b');
    perform pg_temp.bind('11000000-0000-4000-8000-00000000000b', claim, pg_temp.uid('t11-b-refused'));
    answer := pg_temp.redeem(claim, pg_temp.uid('t11-b-refused'), 't11-token', 0, pg_temp.khex('t11-b-refused'), repeat('0', 64));
    if answer ->> 'reason' <> 'identity_proof_invalid' then
      raise exception 'SECURITY TEST FAILED: setup: refused attempt answered %', answer;
    end if;
  end loop;

  for attempt in 1..5 loop
    answer := pg_temp.register_board('11000000-0000-4000-8000-00000000000b', 't11-b' || attempt, 't11-token-b' || attempt);
    if answer ->> 'status' <> 'claimed' then
      raise exception 'SECURITY TEST FAILED: registration % of 5 was refused after ten refused attempts: %', attempt, answer;
    end if;
  end loop;

  answer := pg_temp.register_board('11000000-0000-4000-8000-00000000000b', 't11-b6', 't11-token-b6');
  if answer ->> 'reason' is distinct from 'account_registration_limit' then
    raise exception 'SECURITY TEST FAILED: a sixth registration in 30 days was not refused: %', answer;
  end if;
end;
$$;

select pg_temp.assert(pg_temp.device_id(pg_temp.uid('t11-b6')) is null, 'the refused sixth registration left a device row');

-- The window moves: registrations older than 30 days no longer count.
update public.device_identity_events
set created_at = created_at - interval '31 days'
where user_id = '11000000-0000-4000-8000-00000000000b';
-- This account owns five boards already, which is the owned-boards cap since
-- the community work; lift that cap here so only the 30-day window is tested.
update public.device_identity_settings set max_owned_devices_per_account = 10;
select pg_temp.register_board('11000000-0000-4000-8000-00000000000b', 't11-b7', 't11-token-b7') ->> 'status' as b7_status \gset
select pg_temp.assert(:'b7_status' = 'claimed', 'the per-account cap did not clear after 30 days: ' || :'b7_status');

-- ---------------------------------------------------------------------------
-- Owned-board cap
-- ---------------------------------------------------------------------------

update public.device_identity_settings set max_owned_devices_per_account = 2;
select pg_temp.register_board('11000000-0000-4000-8000-00000000000d', 't11-d1', 't11-token-d1') ->> 'status' as d1 \gset
select pg_temp.register_board('11000000-0000-4000-8000-00000000000d', 't11-d2', 't11-token-d2') ->> 'status' as d2 \gset
select pg_temp.register_board('11000000-0000-4000-8000-00000000000d', 't11-d3', 't11-token-d3') ->> 'reason' as d3 \gset
select pg_temp.assert(:'d1' = 'claimed' and :'d2' = 'claimed', 'setup: the first two boards did not register');
select pg_temp.assert(:'d3' = 'account_registration_limit', 'the owned-board cap did not refuse a third board: ' || :'d3');
select pg_temp.assert(pg_temp.device_id(pg_temp.uid('t11-d3')) is null, 'the refused board left a device row');
update public.device_identity_settings set max_owned_devices_per_account = 10;

-- ---------------------------------------------------------------------------
-- Claim cap (successes only): same-owner re-setups after a reset
-- ---------------------------------------------------------------------------

update public.device_identity_settings set max_claims_per_account_24h = 3;
select pg_temp.register_board('11000000-0000-4000-8000-00000000000e', 't11-e1', 't11-token-e1') ->> 'status' as e1 \gset
select pg_temp.assert(:'e1' = 'claimed', 'setup: e1 did not register');

do $$
declare
  attempt integer;
  claim text;
  answer jsonb;
begin
  for attempt in 2..3 loop
    -- Ten refused attempts between each success.
    for i in 1..10 loop
      claim := pg_temp.session('11000000-0000-4000-8000-00000000000e');
      answer := pg_temp.redeem(claim, pg_temp.uid('t11-e1'), 't11-token-e' || attempt, 0, null, repeat('0', 64));
      if answer ->> 'reason' <> 'identity_proof_invalid' then
        raise exception 'SECURITY TEST FAILED: setup: refused attempt answered %', answer;
      end if;
    end loop;

    claim := pg_temp.session('11000000-0000-4000-8000-00000000000e');
    answer := pg_temp.redeem_board('t11-e1', claim, 't11-token-e' || attempt, 0, false);
    if answer ->> 'status' <> 'claimed' then
      raise exception 'SECURITY TEST FAILED: same-owner claim % was refused: %', attempt, answer;
    end if;
  end loop;

  claim := pg_temp.session('11000000-0000-4000-8000-00000000000e');
  perform set_config('t11.claim_e4', claim, true);
  answer := pg_temp.redeem_board('t11-e1', claim, 't11-token-e4', 0, false);
  if answer ->> 'reason' is distinct from 'claim_limit' then
    raise exception 'SECURITY TEST FAILED: a fourth claim in 24 hours was not refused: %', answer;
  end if;
end;
$$;

select pg_temp.assert(pg_temp.session_status(current_setting('t11.claim_e4')) = 'failed', 'the board''s own claim_limit refusal did not end the session');
update public.device_identity_events
set created_at = created_at - interval '25 hours'
where user_id = '11000000-0000-4000-8000-00000000000e';
select pg_temp.session('11000000-0000-4000-8000-00000000000e') as claim_e5 \gset
select pg_temp.redeem_board('t11-e1', :'claim_e5', 't11-token-e5', 0, false) ->> 'status' as e5 \gset
select pg_temp.assert(:'e5' = 'claimed', 'the claim cap did not clear after 24 hours: ' || :'e5');
update public.device_identity_settings set max_claims_per_account_24h = 20;

-- ---------------------------------------------------------------------------
-- Global alert: one event at the threshold, not one per registration
-- ---------------------------------------------------------------------------

select count(*) as registered_24h from public.device_identity_events
where kind = 'registered' and created_at > now() - interval '24 hours' \gset
update public.device_identity_settings set global_registration_alert_24h = :registered_24h + 1;
select pg_temp.register_board('11000000-0000-4000-8000-00000000000a', 't11-a5', 't11-token-a5') ->> 'status' as a5 \gset
select pg_temp.register_board('11000000-0000-4000-8000-00000000000a', 't11-a6', 't11-token-a6') ->> 'status' as a6 \gset
select pg_temp.assert(:'a5' = 'claimed' and :'a6' = 'claimed', 'setup: registrations around the alert threshold failed');
select pg_temp.assert(pg_temp.event_count('global_alert') = 1, 'the global alert did not write exactly one event: ' || pg_temp.event_count('global_alert'));

-- ---------------------------------------------------------------------------
-- Global cap: refuses, writes one event, flips nothing, clears by itself
-- ---------------------------------------------------------------------------

select count(*) as registered_24h from public.device_identity_events
where kind = 'registered' and created_at > now() - interval '24 hours' \gset
update public.device_identity_settings set global_registration_cap_24h = :registered_24h;
select to_jsonb(s) - 'updated_at' as settings_before from public.device_identity_settings s \gset

select pg_temp.register_board('11000000-0000-4000-8000-00000000000f', 't11-f1', 't11-token-f1') ->> 'reason' as f1 \gset
select pg_temp.register_board('11000000-0000-4000-8000-000000000010', 't11-g1', 't11-token-g1') ->> 'reason' as g1 \gset
select pg_temp.assert(:'f1' = 'registration_limit' and :'g1' = 'registration_limit', 'the global cap did not refuse: ' || :'f1' || ', ' || :'g1');
select pg_temp.assert(pg_temp.event_count('global_cap') = 1, 'the global cap did not write exactly one event: ' || pg_temp.event_count('global_cap'));
select pg_temp.assert(
  (select to_jsonb(s) - 'updated_at' from public.device_identity_settings s) = :'settings_before'::jsonb,
  'the global cap changed a setting'
);
select pg_temp.assert(pg_temp.device_id(pg_temp.uid('t11-f1')) is null, 'a capped registration left a device row');

-- An account older than 30 days is not subject to the global cap.
select pg_temp.register_board('11000000-0000-4000-8000-00000000000c', 't11-c1', 't11-token-c1') ->> 'status' as c1 \gset
select pg_temp.assert(:'c1' = 'claimed', 'an account older than 30 days was refused by the global cap: ' || :'c1');
-- A new account still is.
select pg_temp.register_board('11000000-0000-4000-8000-00000000000f', 't11-f2', 't11-token-f2') ->> 'reason' as f2 \gset
select pg_temp.assert(:'f2' = 'registration_limit', 'a new account was let past the global cap: ' || :'f2');

-- The window moves on: nobody touches a setting.
update public.device_identity_events
set created_at = created_at - interval '25 hours'
where kind = 'registered';
select pg_temp.register_board('11000000-0000-4000-8000-00000000000f', 't11-f3', 't11-token-f3') ->> 'status' as f3 \gset
select pg_temp.assert(:'f3' = 'claimed', 'registration did not reopen when the 24-hour window moved: ' || :'f3');
update public.device_identity_settings set global_registration_cap_24h = 3000, global_registration_alert_24h = 300;

-- ---------------------------------------------------------------------------
-- Broker login
-- ---------------------------------------------------------------------------

-- An AO_ board is always served.
select id as ao_device from public.register_factory_device('AO_T11_0001', 't11-ao-token') \gset
select public.claim_device_for_user('11000000-0000-4000-8000-00000000000a', 'AO_T11_0001') is not null as claimed \gset
select pg_temp.mqtt('AO_T11_0001', 't11-ao-token') as ao_off \gset
select pg_temp.assert(:'ao_off' = 'issued', 'an AO_ board was refused a broker login: ' || :'ao_off');

select coalesce(array_agg(mqtt_username || ':' || mqtt_password order by mqtt_username), '{}') as logins_before
from public.list_active_device_mqtt_credentials() \gset
select pg_temp.assert(:'logins_before' like '%AO_T11_0001%', 'setup: no active broker login before the claim');
select pg_temp.register_board('11000000-0000-4000-8000-00000000000a', 't11-a7', 't11-token-a7') ->> 'status' as a7 \gset
select pg_temp.assert(:'a7' = 'claimed', 'setup: a7 did not register');
select pg_temp.assert(
  (select coalesce(array_agg(mqtt_username || ':' || mqtt_password order by mqtt_username), '{}') from public.list_active_device_mqtt_credentials()) is not distinct from :'logins_before'::text[],
  'the first claim of a fingerprint board changed the active broker logins'
);

select pg_temp.mqtt(pg_temp.uid('t11-a7'), 't11-token-a7') as fp_default \gset
select pg_temp.assert(:'fp_default' = 'raised: broker_login_unavailable', 'a self-built board got a broker login by default: ' || :'fp_default');
select pg_temp.assert(
  (select count(*) from public.device_mqtt_credentials where device_id = pg_temp.device_id(pg_temp.uid('t11-a7'))) = 0,
  'a refused broker login left a password row'
);


update public.device_identity_settings set broker_login_for_self_registered_enabled = true;
select pg_temp.mqtt(pg_temp.uid('t11-a7'), 't11-token-a7') as fp_on \gset
select pg_temp.mqtt('AO_T11_0001', 't11-ao-token') as ao_on \gset
select pg_temp.assert(:'fp_on' = 'issued', 'the setting did not allow a broker login for a self-built board: ' || :'fp_on');
select pg_temp.assert(:'ao_on' = 'issued', 'an AO_ board was refused a broker login with the setting on: ' || :'ao_on');

-- A revoked identity is refused even with the setting on.
select pg_temp.as_service() is not null as service \gset
set local role service_role;
select public.operator_revoke_device_identity(pg_temp.device_id(pg_temp.uid('t11-a1')), 't11 test revocation') is not null as revoked \gset
reset role;
select pg_temp.mqtt(pg_temp.uid('t11-a1'), 't11-token-a1') as fp_revoked \gset
select pg_temp.assert(:'fp_revoked' = 'raised: broker_login_unavailable', 'a revoked identity got a broker login: ' || :'fp_revoked');

rollback;
