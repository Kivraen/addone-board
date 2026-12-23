-- R2 design test 15 (file 16). Enrolment of an old board's key (3.9) and the
-- owner-side repair of a wrong key.
--
-- Fails if: enrolment works without the board's credential or an owner;
-- repeats write events; a different key replaces the stored one; a redeem by
-- anyone but the approved owner enrols a key; the repair works without all of
-- owner session, current credential and valid proof.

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
  ('16000000-0000-4000-8000-00000000000a', 't16-owner@example.test', 'authenticated', 'authenticated'),
  ('16000000-0000-4000-8000-00000000000b', 't16-other@example.test', 'authenticated', 'authenticated');

create function pg_temp.enrol(p_uid text, p_token text, p_seed text)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  begin
    result := public.enroll_device_identity(p_uid, p_token, 'hmac-sha256-v1', pg_temp.khex(p_seed)) ->> 'reason';
    result := coalesce(result, 'enrolled');
  exception when others then
    result := 'raised: ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

create function pg_temp.stored_key(p_uid text)
returns bytea language sql as $$
  select proof_key from public.device_identities where device_id = pg_temp.device_id(p_uid);
$$;

-- The checks down to the B1 section are about enrolment rules other than
-- the credential's age, so they run with that rule off; the age rule is
-- covered below with the default (24 hours) and aged credentials.
update public.device_identity_settings set enrolment_min_token_age_hours = 0;

select id as dev1 from public.register_factory_device('AO_T16_0001', 't16-token-1') \gset

-- No owner yet.
select pg_temp.enrol('AO_T16_0001', 't16-token-1', 't16-k1') as no_owner \gset
select pg_temp.assert(:'no_owner' = 'no_owner', 'enrolment without an owner was not refused: ' || :'no_owner');

select public.claim_device_for_user('16000000-0000-4000-8000-00000000000a', 'AO_T16_0001') is not null as claimed \gset

-- Wrong credential.
select pg_temp.enrol('AO_T16_0001', 't16-wrong', 't16-k1') as wrong_token \gset
select pg_temp.assert(:'wrong_token' like 'raised:%', 'enrolment with a wrong credential was not refused: ' || :'wrong_token');
select pg_temp.assert(pg_temp.stored_key('AO_T16_0001') is null, 'a refused enrolment stored a key');

-- Enrol, then the same key again: one event.
select pg_temp.enrol('AO_T16_0001', 't16-token-1', 't16-k1') as first \gset
select pg_temp.enrol('AO_T16_0001', 't16-token-1', 't16-k1') as second \gset
select pg_temp.assert(:'first' = 'enrolled' and :'second' = 'enrolled', 'enrolment answers wrong: ' || :'first' || ', ' || :'second');
select pg_temp.assert(pg_temp.event_count('enrolled') = 1, 'the same key twice wrote ' || pg_temp.event_count('enrolled') || ' enrolled events');
select pg_temp.assert(
  (select uid_kind = 'legacy_mac' and origin = 'legacy_enrolled' from public.device_identities where device_id = :'dev1'),
  'the enrolled identity is not legacy_mac / legacy_enrolled'
);

-- A different key is rejected; one conflict event, however often.
select pg_temp.enrol('AO_T16_0001', 't16-token-1', 't16-k2') as mismatch_1 \gset
select pg_temp.enrol('AO_T16_0001', 't16-token-1', 't16-k2') as mismatch_2 \gset
select pg_temp.assert(:'mismatch_1' = 'identity_key_mismatch' and :'mismatch_2' = 'identity_key_mismatch', 'a different key was not rejected');
select pg_temp.assert(pg_temp.stored_key('AO_T16_0001') = pg_temp.k('t16-k1'), 'a different key replaced the stored one');
select pg_temp.assert(pg_temp.event_count('conflict') = 1, 'conflict events: ' || pg_temp.event_count('conflict'));

-- ---------------------------------------------------------------------------
-- A redeem by a non-owner never enrols a key
-- ---------------------------------------------------------------------------

-- Reclaim path: A removed the board and takes it back with the new RPC.
select id as dev2 from public.register_factory_device('AO_T16_0002', 't16-token-2') \gset
select public.claim_device_for_user('16000000-0000-4000-8000-00000000000a', 'AO_T16_0002') is not null as claimed \gset
select pg_temp.sign_in('16000000-0000-4000-8000-00000000000a') is not null as signed \gset
set local role authenticated;
select public.remove_device_from_account_from_app(:'dev2', gen_random_uuid(), false) ->> 'status' as removed \gset
reset role;
select pg_temp.session('16000000-0000-4000-8000-00000000000a') as c_reclaim \gset
select pg_temp.redeem_mac_board('t16-k3', 'AO_T16_0002', :'c_reclaim', 't16-token-2b') ->> 'status' as reclaimed \gset
select pg_temp.assert(:'reclaimed' = 'claimed', 'setup: reclaim with the new RPC failed: ' || :'reclaimed');
select pg_temp.assert(pg_temp.stored_key('AO_T16_0002') is null, 'a reclaim (claimant not yet the owner) enrolled a key');

-- Bench switch path: another account claims a never-claimed board.
select id as dev3 from public.register_factory_device('AO_T16_0003', 't16-token-3') \gset
update public.device_identity_settings set legacy_ownerless_claim_enabled = true;
select pg_temp.session('16000000-0000-4000-8000-00000000000b') as c_bench \gset
select pg_temp.redeem_mac_board('t16-k4', 'AO_T16_0003', :'c_bench', 't16-token-3') ->> 'status' as bench \gset
update public.device_identity_settings set legacy_ownerless_claim_enabled = false;
select pg_temp.assert(:'bench' = 'claimed', 'setup: bench claim with the new RPC failed: ' || :'bench');
select pg_temp.assert(pg_temp.stored_key('AO_T16_0003') is null, 'a first claim by a new owner enrolled a key');

-- The approved owner's own redeem does enrol (3.9 "During a claim").
select pg_temp.session('16000000-0000-4000-8000-00000000000b') as c_owner \gset
select pg_temp.redeem_mac_board('t16-k4', 'AO_T16_0003', :'c_owner', 't16-token-3') ->> 'status' as owner_redeem \gset
select pg_temp.assert(:'owner_redeem' = 'claimed', 'the owner''s redeem failed: ' || :'owner_redeem');
select pg_temp.assert(
  (select proof_key = pg_temp.k('t16-k4') and origin = 'legacy_claim_enrolled' from public.device_identities where device_id = :'dev3'),
  'the owner''s redeem did not enrol the key'
);

-- ---------------------------------------------------------------------------
-- Repair of a wrong legacy_mac key: owner session + current credential +
-- valid proof under the new key, all three
-- ---------------------------------------------------------------------------

-- Board 1 holds t16-k1 on record; the board itself now has t16-k2.
select pg_temp.session('16000000-0000-4000-8000-00000000000b') as c_rep_other \gset
select pg_temp.redeem_mac_board('t16-k2', 'AO_T16_0001', :'c_rep_other', 't16-token-1') ->> 'reason' as rep_other \gset
select pg_temp.session('16000000-0000-4000-8000-00000000000a') as c_rep \gset
select pg_temp.redeem_mac_board('t16-k2', 'AO_T16_0001', :'c_rep', 't16-not-current') ->> 'reason' as rep_token \gset
select pg_temp.redeem(:'c_rep', 'AO_T16_0001', 't16-token-1', 0, pg_temp.khex('t16-k2'), repeat('e', 64)) ->> 'reason' as rep_proof \gset
select pg_temp.assert(
  :'rep_other' = 'identity_key_mismatch' and :'rep_token' = 'identity_key_mismatch' and :'rep_proof' = 'identity_key_mismatch',
  'the repair accepted an incomplete case: ' || :'rep_other' || ', ' || :'rep_token' || ', ' || :'rep_proof'
);
select pg_temp.assert(pg_temp.stored_key('AO_T16_0001') = pg_temp.k('t16-k1'), 'an incomplete repair replaced the key');
select pg_temp.assert(pg_temp.session_status(:'c_rep') = 'awaiting_ap', 'a refused repair changed the owner''s session');

select pg_temp.redeem_mac_board('t16-k2', 'AO_T16_0001', :'c_rep', 't16-token-1') ->> 'status' as repaired \gset
select pg_temp.assert(:'repaired' = 'claimed', 'legitimate path broken: the owner''s repair was refused: ' || :'repaired');
select pg_temp.assert(
  (select proof_key = pg_temp.k('t16-k2') and origin = 'legacy_replaced' from public.device_identities where device_id = :'dev1'),
  'the repair did not replace the key'
);
select pg_temp.assert(pg_temp.event_count('key_replaced') = 1, 'the repair did not write one key_replaced event');

-- A fingerprint identity is never replaced.
select pg_temp.register_board('16000000-0000-4000-8000-00000000000a', 't16-ak', 't16-ak-token') ->> 'status' as ak \gset
select pg_temp.session('16000000-0000-4000-8000-00000000000a') as c_ak \gset
select pg_temp.redeem(:'c_ak', pg_temp.uid('t16-ak'), 't16-ak-token', 0, pg_temp.khex('t16-ak-other'),
  pg_temp.proof_k(pg_temp.k('t16-ak-other'), pg_temp.uid('t16-ak'), :'c_ak', 't16-ak-token', 0)) ->> 'reason' as ak_repair \gset
select pg_temp.assert(:'ak_repair' = 'identity_key_mismatch', 'a fingerprint identity accepted a different key: ' || :'ak_repair');
select pg_temp.assert(pg_temp.stored_key(pg_temp.uid('t16-ak')) = pg_temp.k('t16-ak'), 'a fingerprint key was replaced');

-- ---------------------------------------------------------------------------
-- B1: a sniffed claim token never pins a stranger's key to an owned board.
-- A key is enrolled for a board with no identity only under a credential
-- that has been on record for enrolment_min_token_age_hours (default 24).
-- ---------------------------------------------------------------------------

update public.device_identity_settings set enrolment_min_token_age_hours = 24;

create function pg_temp.forget(p_user uuid, p_device uuid)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.sign_in(p_user);
  if p_user is null then
    set local role anon;
  else
    set local role authenticated;
  end if;
  begin
    result := public.forget_device_identity_from_app(p_device) ->> 'reason';
    result := coalesce(result, 'forgotten');
  exception when others then
    result := 'raised: ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

create function pg_temp.token_is(p_uid text, p_token text)
returns boolean language sql as $$
  select public.device_auth_token_hash_for(pg_temp.device_id(p_uid)) = public.hash_claim_token(p_token);
$$;

-- Lets time pass for a board's current credential (the trigger that keeps
-- token_installed_at honest is paused for this one update).
create function pg_temp.age_token(p_uid text, p_age interval)
returns void language plpgsql as $$
begin
  alter table public.device_auth_tokens disable trigger set_device_auth_token_installed_at;
  update public.device_auth_tokens set token_installed_at = now() - p_age where device_id = pg_temp.device_id(p_uid);
  alter table public.device_auth_tokens enable trigger set_device_auth_token_installed_at;
end;
$$;

create function pg_temp.authenticates(p_uid text, p_token text)
returns boolean language plpgsql as $$
declare
  ok boolean;
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  begin
    perform public.authenticate_device(p_uid, p_token);
    ok := true;
  exception when others then
    ok := false;
  end;
  reset role;
  return ok;
end;
$$;

insert into auth.users (id, email, aud, role) values
  ('16000000-0000-4000-8000-00000000000c', 't16-viewer@example.test', 'authenticated', 'authenticated');

-- The install time follows the hash: a new hash resets it, the same hash
-- written again does not.
select id as vt from public.register_factory_device('AO_T16_VT01', 't16-vt-1') \gset
select pg_temp.age_token('AO_T16_VT01', interval '3 days') is not null as aged \gset
select public.store_device_auth_token_hash(:'vt', public.hash_claim_token('t16-vt-1')) is not null as same \gset
select pg_temp.assert(public.device_auth_token_is_aged_for_enrolment(:'vt'), 'rewriting the same credential reset its install time');
update public.device_auth_tokens set token_hash = public.hash_claim_token('t16-vt-2') where device_id = :'vt';
select pg_temp.assert(not public.device_auth_token_is_aged_for_enrolment(:'vt'), 'replacing the credential did not reset its install time');

-- Route 1: the owner's recovery session is sniffed; the attacker redeems it
-- with the new RPC, their own credential and their own key.
select id as v1 from public.register_factory_device('AO_T16_V001', 't16-real-1') \gset
select public.claim_device_for_user('16000000-0000-4000-8000-00000000000a', 'AO_T16_V001') is not null as claimed \gset
select pg_temp.age_token('AO_T16_V001', interval '30 days') is not null as aged \gset
select pg_temp.event_count('enrolled') as enrolled_before \gset
select pg_temp.session('16000000-0000-4000-8000-00000000000a', 'recovery', :'v1') as c_sniffed \gset
select pg_temp.redeem_mac_board('t16-attacker', 'AO_T16_V001', :'c_sniffed', 't16-attacker-token') ->> 'status' as route1 \gset
select pg_temp.assert(pg_temp.stored_key('AO_T16_V001') is null, 'route 1: a claim that installed a new credential enrolled the caller''s key');
select pg_temp.assert(pg_temp.event_count('enrolled') = :enrolled_before, 'route 1 wrote an enrolled event');
-- R1's rule is kept: the owner's session may install a credential.
select pg_temp.assert(:'route1' = 'claimed' and pg_temp.owner_of('AO_T16_V001') = '16000000-0000-4000-8000-00000000000a',
  'route 1 changed the owner, or R1''s credential rule changed: ' || :'route1');

-- The real board comes back on the owner's next session (its own key, a new
-- credential): claimed, the attacker's credential is dead, nothing enrolled
-- under the brand-new credential; once that credential is old enough, the
-- board's claim enrols its key.
select pg_temp.session('16000000-0000-4000-8000-00000000000a') as c_real \gset
select pg_temp.redeem_mac_board('t16-real-key', 'AO_T16_V001', :'c_real', 't16-real-2') ->> 'status' as real_back \gset
select pg_temp.assert(:'real_back' = 'claimed' and pg_temp.token_is('AO_T16_V001', 't16-real-2'), 'route 1: the real board could not come back: ' || :'real_back');
select pg_temp.assert(not pg_temp.authenticates('AO_T16_V001', 't16-attacker-token'), 'route 1: the attacker''s credential still works after the owner''s setup');
select pg_temp.session('16000000-0000-4000-8000-00000000000a') as c_real2 \gset
select pg_temp.redeem_mac_board('t16-real-key', 'AO_T16_V001', :'c_real2', 't16-real-2') ->> 'status' as real_too_new \gset
select pg_temp.assert(:'real_too_new' = 'claimed' and pg_temp.stored_key('AO_T16_V001') is null,
  'a key was enrolled under a credential installed minutes ago: ' || :'real_too_new');
select pg_temp.age_token('AO_T16_V001', interval '25 hours') is not null as aged \gset
select pg_temp.session('16000000-0000-4000-8000-00000000000a') as c_real3 \gset
select pg_temp.redeem_mac_board('t16-real-key', 'AO_T16_V001', :'c_real3', 't16-real-2') ->> 'status' as real_enrol \gset
select pg_temp.assert(:'real_enrol' = 'claimed' and pg_temp.stored_key('AO_T16_V001') = pg_temp.k('t16-real-key'),
  'route 1: the real board, presenting an aged stored credential, did not enrol its key');

-- Route 2: the old RPC installs the attacker's credential on the owner's
-- session; enroll_device_identity then answers retry / token_too_new.
select id as v2 from public.register_factory_device('AO_T16_V002', 't16-real-b') \gset
select public.claim_device_for_user('16000000-0000-4000-8000-00000000000a', 'AO_T16_V002') is not null as claimed \gset
select pg_temp.session('16000000-0000-4000-8000-00000000000a') as c_sniffed2 \gset
select pg_temp.old_redeem(:'c_sniffed2', 'AO_T16_V002', 't16-attacker-b') as route2_old \gset
select pg_temp.assert(:'route2_old' = 'claimed', 'setup: route 2 did not install the attacker''s credential: ' || :'route2_old');
select pg_temp.event_count() as events_before \gset
select pg_temp.sign_in(null) is not null as signed \gset
set local role anon;
select public.enroll_device_identity('AO_T16_V002', 't16-attacker-b', 'hmac-sha256-v1', pg_temp.khex('t16-attacker'))::text as route2_answer \gset
reset role;
select pg_temp.assert(
  (:'route2_answer'::jsonb ->> 'status') = 'retry' and (:'route2_answer'::jsonb ->> 'reason') = 'token_too_new'
  and (select array_agg(key order by key) from jsonb_object_keys(:'route2_answer'::jsonb) key) = array['message', 'reason', 'status'],
  'route 2: enrolment under a new credential was not answered retry / token_too_new: ' || :'route2_answer'
);
select pg_temp.assert(pg_temp.stored_key('AO_T16_V002') is null and pg_temp.event_count() = :events_before,
  'route 2: token_too_new stored a key or wrote an event');

-- The owner sets the board up again: the attacker's credential is dead, and
-- it can never enrol.
select pg_temp.session('16000000-0000-4000-8000-00000000000a') as c_v2 \gset
select pg_temp.redeem_mac_board('t16-real-key-b', 'AO_T16_V002', :'c_v2', 't16-real-b2') ->> 'status' as v2_back \gset
select pg_temp.assert(:'v2_back' = 'claimed' and not pg_temp.authenticates('AO_T16_V002', 't16-attacker-b'),
  'route 2: the owner''s setup did not replace the attacker''s credential: ' || :'v2_back');
select pg_temp.enrol('AO_T16_V002', 't16-attacker-b', 't16-attacker') as route2_late \gset
select pg_temp.assert(:'route2_late' like 'raised:%' and pg_temp.stored_key('AO_T16_V002') is null, 'route 2: the dead credential enrolled a key: ' || :'route2_late');
-- The real board, once its credential is old enough, enrols.
select pg_temp.enrol('AO_T16_V002', 't16-real-b2', 't16-real-key-b') as v2_too_new \gset
select pg_temp.age_token('AO_T16_V002', interval '25 hours') is not null as aged \gset
select pg_temp.enrol('AO_T16_V002', 't16-real-b2', 't16-real-key-b') as v2_enrol \gset
select pg_temp.assert(:'v2_too_new' = 'token_too_new' and :'v2_enrol' = 'enrolled' and pg_temp.stored_key('AO_T16_V002') = pg_temp.k('t16-real-key-b'),
  'route 2: the real board did not enrol once its credential was old enough: ' || :'v2_too_new' || ', ' || :'v2_enrol');

-- ---------------------------------------------------------------------------
-- forget_device_identity_from_app: the way out if a key was squatted anyway
-- (here: the owner left the attacker's credential in place for a day)
-- ---------------------------------------------------------------------------

select id as v3 from public.register_factory_device('AO_T16_V003', 't16-real-c') \gset
select public.claim_device_for_user('16000000-0000-4000-8000-00000000000a', 'AO_T16_V003') is not null as claimed \gset
select pg_temp.session('16000000-0000-4000-8000-00000000000a') as c_sniffed3 \gset
select pg_temp.old_redeem(:'c_sniffed3', 'AO_T16_V003', 't16-attacker-c') as squat_token \gset
select pg_temp.age_token('AO_T16_V003', interval '25 hours') is not null as aged \gset
select pg_temp.enrol('AO_T16_V003', 't16-attacker-c', 't16-attacker') as squat_key \gset
select pg_temp.assert(:'squat_token' = 'claimed' and :'squat_key' = 'enrolled', 'setup: the squat did not reproduce: ' || :'squat_token' || ', ' || :'squat_key');
select pg_temp.sign_in(null) is not null as signed \gset
set local role anon;
select count(*) as squat_broker from public.issue_device_mqtt_credentials('AO_T16_V003', 't16-attacker-c') \gset
reset role;

-- Only the approved owner can forget it.
select pg_temp.forget(null, :'v3') as forget_anon \gset
select pg_temp.forget('16000000-0000-4000-8000-00000000000b', :'v3') as forget_other \gset
insert into public.device_memberships (device_id, user_id, role, status, approved_by_user_id, approved_at)
values (:'v3', '16000000-0000-4000-8000-00000000000c', 'viewer', 'approved', '16000000-0000-4000-8000-00000000000a', now());
select pg_temp.forget('16000000-0000-4000-8000-00000000000c', :'v3') as forget_viewer \gset
select pg_temp.assert(:'forget_anon' like 'raised:%' and :'forget_other' like 'raised:%' and :'forget_viewer' like 'raised:%',
  'someone other than the owner could forget the key: ' || concat_ws(', ', :'forget_anon', :'forget_other', :'forget_viewer'));
select pg_temp.assert(pg_temp.stored_key('AO_T16_V003') = pg_temp.k('t16-attacker'), 'a refused forget changed the identity');
select pg_temp.assert(
  not has_function_privilege('anon', 'public.forget_device_identity_from_app(uuid)', 'execute')
  and not has_function_privilege('service_role', 'public.forget_device_identity_from_app(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.forget_device_identity_from_app(uuid)', 'execute'),
  'forget_device_identity_from_app grants are wrong'
);

select pg_temp.event_count('key_forgotten') as forgotten_before \gset
select (select count(*) from public.device_memberships where device_id = :'v3') as members_before \gset
select pg_temp.forget('16000000-0000-4000-8000-00000000000a', :'v3') as forget_owner \gset
select pg_temp.assert(:'forget_owner' = 'forgotten' and pg_temp.stored_key('AO_T16_V003') is null, 'the owner could not forget the squatted key: ' || :'forget_owner');
select pg_temp.assert(pg_temp.event_count('key_forgotten') = :forgotten_before + 1, 'forget did not write one key_forgotten event');
select pg_temp.assert((select count(*) from public.device_memberships where device_id = :'v3') = :members_before, 'forget touched memberships');
-- N1: the current credential and its broker login are gone, so whoever holds
-- that credential cannot enrol again.
select pg_temp.assert(:squat_broker = 1 and (select count(*) from public.device_mqtt_credentials where device_id = :'v3') = 0,
  'forget left the broker login in place');
select pg_temp.assert(not pg_temp.authenticates('AO_T16_V003', 't16-attacker-c'), 'after forget, the attacker''s credential still authenticates');
select pg_temp.enrol('AO_T16_V003', 't16-attacker-c', 't16-attacker-2') as reenrol \gset
select pg_temp.assert(:'reenrol' like 'raised:%' and pg_temp.stored_key('AO_T16_V003') is null, 'after forget, the attacker enrolled again: ' || :'reenrol');

-- The owner's next setup claims with the real board's credential; once that
-- is old enough the board enrols its own key.
select pg_temp.session('16000000-0000-4000-8000-00000000000a') as c_fix \gset
select pg_temp.redeem_mac_board('t16-real-key-c', 'AO_T16_V003', :'c_fix', 't16-real-c2') ->> 'status' as fixed \gset
select pg_temp.assert(:'fixed' = 'claimed' and pg_temp.token_is('AO_T16_V003', 't16-real-c2'), 'after forget, the real board could not claim: ' || :'fixed');
select pg_temp.age_token('AO_T16_V003', interval '25 hours') is not null as aged \gset
select pg_temp.enrol('AO_T16_V003', 't16-real-c2', 't16-real-key-c') as fixed_enrol \gset
select pg_temp.assert(:'fixed_enrol' = 'enrolled' and pg_temp.stored_key('AO_T16_V003') = pg_temp.k('t16-real-key-c'),
  'after forget, the real board could not enrol its own key: ' || :'fixed_enrol');

-- N2: a revoked identity cannot be forgotten.
select pg_temp.as_service() is not null as service \gset
set local role service_role;
select public.operator_revoke_device_identity(:'v3', 'test: abuse') is not null as revoked \gset
reset role;
select pg_temp.forget('16000000-0000-4000-8000-00000000000a', :'v3') as forget_revoked \gset
select pg_temp.assert(:'forget_revoked' = 'identity_revoked'
  and (select revoked_at is not null from public.device_identities where device_id = :'v3')
  and pg_temp.token_is('AO_T16_V003', 't16-real-c2'),
  'a revoked identity was forgotten: ' || :'forget_revoked');

-- A fingerprint identity is refused.
select pg_temp.forget('16000000-0000-4000-8000-00000000000a', pg_temp.device_id(pg_temp.uid('t16-ak'))) as forget_ak \gset
select pg_temp.assert(:'forget_ak' = 'fingerprint_identity' and pg_temp.stored_key(pg_temp.uid('t16-ak')) = pg_temp.k('t16-ak'), 'a fingerprint identity was forgotten: ' || :'forget_ak');

rollback;
