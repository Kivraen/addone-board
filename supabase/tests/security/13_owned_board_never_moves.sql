-- R2 design test 12 (file 13). A device with an approved owner never gets a
-- different owner, whatever the proof; a factory reset keeps the board with
-- its account.
--
-- Fails if: after a reset (reported or not) another account with a valid
-- proof and a bound session becomes owner, or the same owner cannot set the
-- board up again with a new credential.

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
  ('13000000-0000-4000-8000-00000000000a', 't13-owner@example.test', 'authenticated', 'authenticated'),
  ('13000000-0000-4000-8000-00000000000b', 't13-holder@example.test', 'authenticated', 'authenticated');

select pg_temp.register_board('13000000-0000-4000-8000-00000000000a', 't13-b1', 't13-token-1') ->> 'status' as reg \gset
select pg_temp.assert(:'reg' = 'claimed', 'setup: registration failed');
select pg_temp.uid('t13-b1') as uid1 \gset

-- ---------------------------------------------------------------------------
-- Reported reset
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(null) is not null as signed \gset
set local role anon;
select reset_epoch from public.report_device_factory_reset(:'uid1', 't13-token-1', 1) \gset
reset role;

-- Someone else holds the board, reads its ID, binds and lets it redeem.
select pg_temp.session('13000000-0000-4000-8000-00000000000b') as other_claim \gset
select pg_temp.bind('13000000-0000-4000-8000-00000000000b', :'other_claim', :'uid1') as bound \gset
select pg_temp.redeem_board('t13-b1', :'other_claim', 't13-holder-token', 1, false) as other_answer \gset
select pg_temp.assert(
  (:'other_answer'::jsonb ->> 'status') = 'failed' and (:'other_answer'::jsonb ->> 'reason') = 'owned_by_other_account',
  'another account with a valid proof was not refused after a reported reset: ' || :'other_answer'
);
select pg_temp.assert(pg_temp.owner_of(:'uid1') = '13000000-0000-4000-8000-00000000000a', 'the board changed owner after a reported reset');
select pg_temp.assert(public.device_auth_token_hash_for(pg_temp.device_id(:'uid1')) is null, 'the refused claim stored a credential');
select pg_temp.assert(pg_temp.session_status(:'other_claim') = 'failed', 'the board''s own refusal did not end the other account''s session');

-- The same owner sets it up again: no binding needed, token replaced.
select pg_temp.session('13000000-0000-4000-8000-00000000000a') as owner_claim \gset
select pg_temp.redeem_board('t13-b1', :'owner_claim', 't13-token-2', 1, false) ->> 'status' as owner_status \gset
select pg_temp.assert(:'owner_status' = 'claimed', 'the owner could not set the board up again after a reset: ' || :'owner_status');
select pg_temp.assert(
  (select public.authenticate_device(:'uid1', 't13-token-2')).id = pg_temp.device_id(:'uid1'),
  'the owner''s new credential was not installed'
);

-- ---------------------------------------------------------------------------
-- Unreported reset: the board comes back with a new credential while the old
-- hash is still stored
-- ---------------------------------------------------------------------------

select pg_temp.session('13000000-0000-4000-8000-00000000000b') as other_claim_2 \gset
select pg_temp.bind('13000000-0000-4000-8000-00000000000b', :'other_claim_2', :'uid1') as bound \gset
select pg_temp.redeem_board('t13-b1', :'other_claim_2', 't13-holder-token-2', 2, false) ->> 'reason' as other_reason_2 \gset
select pg_temp.assert(:'other_reason_2' = 'owned_by_other_account', 'another account was not refused after an unreported reset: ' || :'other_reason_2');
select pg_temp.assert(pg_temp.owner_of(:'uid1') = '13000000-0000-4000-8000-00000000000a', 'the board changed owner after an unreported reset');

select pg_temp.session('13000000-0000-4000-8000-00000000000a') as owner_claim_2 \gset
select pg_temp.redeem_board('t13-b1', :'owner_claim_2', 't13-token-3', 2, false) ->> 'status' as owner_status_2 \gset
select pg_temp.assert(:'owner_status_2' = 'claimed', 'the owner could not set the board up after an unreported reset: ' || :'owner_status_2');
select pg_temp.assert(
  (select public.authenticate_device(:'uid1', 't13-token-3')).id = pg_temp.device_id(:'uid1'),
  'the stored credential was not replaced after an unreported reset'
);

select pg_temp.sign_in(null) is not null as signed \gset
set local role anon;
do $$
begin
  perform public.authenticate_device(pg_temp.uid('t13-b1'), 't13-token-2');
  perform set_config('t13.old_token', 'accepted', true);
exception when others then
  perform set_config('t13.old_token', 'rejected', true);
end;
$$;
reset role;
select pg_temp.assert(current_setting('t13.old_token') = 'rejected', 'the replaced credential still authenticates');

-- ---------------------------------------------------------------------------
-- Old board without an identity, old RPC: a reported reset does not open it
-- ---------------------------------------------------------------------------

select id as ao_device from public.register_factory_device('AO_T13_0001', 't13-ao-token') \gset
select public.claim_device_for_user('13000000-0000-4000-8000-00000000000a', 'AO_T13_0001') is not null as claimed \gset
select pg_temp.sign_in(null) is not null as signed \gset
set local role anon;
select reset_epoch from public.report_device_factory_reset('AO_T13_0001', 't13-ao-token', 3) \gset
reset role;
-- Unbound: refused, and the session is left alone (S1: a refusal never
-- burns a session that cannot be shown to belong to this board).
select pg_temp.session('13000000-0000-4000-8000-00000000000b') as other_unbound \gset
select pg_temp.old_redeem(:'other_unbound', 'AO_T13_0001', 't13-holder-ao', 3) as other_unbound_status \gset
select pg_temp.assert(:'other_unbound_status' = 'awaiting_ap', 'the old RPC did not refuse another account after a reset (unbound): ' || :'other_unbound_status');
-- Bound to the board, as the app does: refused and used up.
select pg_temp.session('13000000-0000-4000-8000-00000000000b') as other_old \gset
select pg_temp.bind('13000000-0000-4000-8000-00000000000b', :'other_old', 'AO_T13_0001') as bound \gset
select pg_temp.old_redeem(:'other_old', 'AO_T13_0001', 't13-holder-ao', 3) as other_old_status \gset
select pg_temp.assert(:'other_old_status' = 'failed', 'the old RPC did not refuse another account after a reset: ' || :'other_old_status');
select pg_temp.assert(pg_temp.owner_of('AO_T13_0001') = '13000000-0000-4000-8000-00000000000a', 'an old board changed owner after a reset');
select pg_temp.session('13000000-0000-4000-8000-00000000000a') as owner_old \gset
select pg_temp.old_redeem(:'owner_old', 'AO_T13_0001', 't13-ao-token-2', 3) as owner_old_status \gset
select pg_temp.assert(:'owner_old_status' = 'claimed', 'legitimate path broken: owner re-setup of an old board after a reset: ' || :'owner_old_status');

rollback;
