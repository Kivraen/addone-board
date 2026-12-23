-- R2 design test 11 (file 12). A claim of a board that has an identity needs
-- the identity proof. Covers the audit's three claim reproductions (run 1:
-- v15 claim by board ID alone, v16 first-claim trust of a presented
-- credential, and the reset-window transfer by reset epoch).
--
-- Fails if: the old RPC claims a board with an identity or changes its
-- session; a wrong or replayed proof is accepted or uses the session up; any
-- of the three reproductions gives someone else the board.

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
  ('12000000-0000-4000-8000-00000000000a', 't12-owner@example.test', 'authenticated', 'authenticated'),
  ('12000000-0000-4000-8000-00000000000b', 't12-attacker@example.test', 'authenticated', 'authenticated');

select pg_temp.register_board('12000000-0000-4000-8000-00000000000a', 't12-b1', 't12-token-1') ->> 'status' as reg \gset
select pg_temp.assert(:'reg' = 'claimed', 'setup: registration failed');
select pg_temp.uid('t12-b1') as uid1 \gset

-- An enrolled old board, owned by the owner.
select id as ao_device from public.register_factory_device('AO_T12_0001', 't12-ao-token') \gset
select public.claim_device_for_user('12000000-0000-4000-8000-00000000000a', 'AO_T12_0001') is not null as claimed \gset
select pg_temp.sign_in(null) is not null as signed \gset
-- Enrolment right after setup (the credential-age rule is tested in 16).
update public.device_identity_settings set enrolment_min_token_age_hours = 0;
set local role anon;
select public.enroll_device_identity('AO_T12_0001', 't12-ao-token', 'hmac-sha256-v1', pg_temp.khex('t12-ao')) ->> 'status' as enrol \gset
reset role;
update public.device_identity_settings set enrolment_min_token_age_hours = 24;
select pg_temp.assert(:'enrol' = 'enrolled', 'setup: enrolment failed: ' || :'enrol');

-- ---------------------------------------------------------------------------
-- The old RPC is refused for boards with an identity; session unchanged
-- ---------------------------------------------------------------------------

select pg_temp.session('12000000-0000-4000-8000-00000000000a') as c1 \gset
select pg_temp.old_redeem(:'c1', :'uid1', 't12-token-1') as old_ak \gset
select pg_temp.assert(:'old_ak' = 'awaiting_ap', 'the old RPC did not leave the session unchanged for an AK_ board: ' || :'old_ak');

select pg_temp.old_redeem(:'c1', 'AO_T12_0001', 't12-ao-token') as old_ao \gset
select pg_temp.assert(:'old_ao' = 'awaiting_ap', 'the old RPC did not leave the session unchanged for an enrolled AO_ board: ' || :'old_ao');
select pg_temp.assert(pg_temp.session_status(:'c1') = 'awaiting_ap', 'the old RPC changed the session');

-- ---------------------------------------------------------------------------
-- A wrong proof is rejected and the session stays active
-- ---------------------------------------------------------------------------

select pg_temp.redeem(:'c1', :'uid1', 't12-token-2', 0, null, repeat('a', 64)) ->> 'reason' as wrong \gset
select pg_temp.assert(:'wrong' = 'identity_proof_invalid', 'a wrong proof was not rejected: ' || :'wrong');
select pg_temp.assert(pg_temp.session_status(:'c1') = 'awaiting_ap', 'a wrong proof changed the session');
select pg_temp.assert(
  (select public.authenticate_device(:'uid1', 't12-token-1')).id is not null,
  'a wrong proof changed the board''s credential'
);

-- ---------------------------------------------------------------------------
-- Replay: a captured proof is good for its own session and credential only
-- ---------------------------------------------------------------------------

select pg_temp.session('12000000-0000-4000-8000-00000000000a') as c2 \gset
select pg_temp.proof_k(pg_temp.k('t12-b1'), :'uid1', :'c2', 't12-token-3', 0) as captured \gset
select pg_temp.redeem(:'c2', :'uid1', 't12-token-3', 0, null, :'captured') ->> 'status' as c2_status \gset
select pg_temp.assert(:'c2_status' = 'claimed', 'setup: the owner''s re-setup failed: ' || :'c2_status');

-- Same proof, the attacker's own credential.
select pg_temp.redeem(:'c2', :'uid1', 't12-attacker-token', 0, null, :'captured') ->> 'status' as replay_token \gset
-- Same proof, a new session.
select pg_temp.session('12000000-0000-4000-8000-00000000000b') as c3 \gset
select pg_temp.redeem(:'c3', :'uid1', 't12-token-3', 0, null, :'captured') ->> 'reason' as replay_session \gset
select pg_temp.assert(:'replay_token' <> 'claimed', 'a replayed proof installed another credential');
select pg_temp.assert(:'replay_session' = 'identity_proof_invalid', 'a replayed proof was accepted for another session: ' || :'replay_session');
select pg_temp.assert(pg_temp.session_status(:'c3') = 'awaiting_ap', 'a replayed proof used up the other session');
select pg_temp.assert(pg_temp.owner_of(:'uid1') = '12000000-0000-4000-8000-00000000000a', 'a replayed proof moved the board');

-- ---------------------------------------------------------------------------
-- Reproduction 1 (v15): claim by board ID alone
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('12000000-0000-4000-8000-00000000000b') is not null as signed \gset
set local role authenticated;
do $$
begin
  perform public.claim_device(pg_temp.uid('t12-b1'));
  perform set_config('t12.direct', 'allowed', true);
exception when others then
  perform set_config('t12.direct', 'refused', true);
end;
$$;
reset role;
select pg_temp.assert(current_setting('t12.direct') = 'refused', 'claim_device by ID alone is open');

-- ---------------------------------------------------------------------------
-- Reproduction 2 (v16): after the owner's reported reset the board has no
-- stored credential; the attacker presents their own on their own session
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(null) is not null as signed \gset
set local role anon;
select reset_epoch as epoch_after_reset from public.report_device_factory_reset(:'uid1', 't12-token-3', 1) \gset
reset role;
select pg_temp.assert(public.device_auth_token_hash_for(pg_temp.device_id(:'uid1')) is null, 'setup: the reset did not clear the credential');

select pg_temp.session('12000000-0000-4000-8000-00000000000b') as c4 \gset
select pg_temp.redeem(:'c4', :'uid1', 't12-attacker-token', 1, null, repeat('b', 64)) ->> 'reason' as tofu_identity \gset
select pg_temp.old_redeem(:'c4', :'uid1', 't12-attacker-token', 1) as tofu_old \gset
select pg_temp.assert(:'tofu_identity' = 'identity_proof_invalid', 'first-claim trust: the new RPC did not refuse: ' || :'tofu_identity');
select pg_temp.assert(:'tofu_old' <> 'claimed', 'first-claim trust: the old RPC claimed the board');
select pg_temp.assert(public.device_auth_token_hash_for(pg_temp.device_id(:'uid1')) is null, 'first-claim trust: the attacker''s credential was stored');

-- Reproduction 3: the reset-window transfer with the right epoch, at the
-- ownership function itself and through both RPCs.
do $$
begin
  perform public.claim_device_for_user('12000000-0000-4000-8000-00000000000b', pg_temp.uid('t12-b1'), null, null, null, 1);
  perform set_config('t12.transfer', 'done', true);
exception when raise_exception then
  perform set_config('t12.transfer', 'refused', true);
end;
$$;
select pg_temp.assert(current_setting('t12.transfer') = 'refused', 'the reset-window transfer still happens');
select pg_temp.assert(pg_temp.owner_of(:'uid1') = '12000000-0000-4000-8000-00000000000a', 'the board changed owner after a reset');

-- The owner's sniffed claim token, used with the attacker's credential.
select pg_temp.session('12000000-0000-4000-8000-00000000000a') as c5 \gset
select pg_temp.redeem(:'c5', :'uid1', 't12-attacker-token', 1, null, repeat('c', 64)) ->> 'reason' as sniffed \gset
select pg_temp.assert(:'sniffed' = 'identity_proof_invalid', 'a sniffed claim token installed the attacker''s credential: ' || :'sniffed');
select pg_temp.assert(pg_temp.session_status(:'c5') = 'awaiting_ap', 'the attacker used up the owner''s session');
select pg_temp.redeem_board('t12-b1', :'c5', 't12-token-4', 1, false) ->> 'status' as real_board \gset
select pg_temp.assert(:'real_board' = 'claimed', 'legitimate path broken: the real board could not finish the owner''s setup: ' || :'real_board');

rollback;
