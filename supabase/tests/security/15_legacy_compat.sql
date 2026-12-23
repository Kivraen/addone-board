-- R2 design test 14 (file 15). Shipped firmware (old RPC) and boards without
-- an identity (section 5, "Rules for boards without an identity").
--
-- Fails if: an owner can no longer set up their old board again; another
-- account takes an old board; an ownerless old board is claimable by anyone
-- but its reclaim_user_id (with the bench switch off); the old RPC claims or
-- changes the session for an AK_ ID, an unknown ID or a board with an
-- identity; the bench functions accept an AK_ ID.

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
  ('15000000-0000-4000-8000-00000000000a', 't15-owner@example.test', 'authenticated', 'authenticated'),
  ('15000000-0000-4000-8000-00000000000b', 't15-other@example.test', 'authenticated', 'authenticated');

-- ---------------------------------------------------------------------------
-- Owner re-setup and recovery on an owned old board
-- ---------------------------------------------------------------------------

select id as dev1 from public.register_factory_device('AO_T15_0001', 't15-token-1') \gset
select public.claim_device_for_user('15000000-0000-4000-8000-00000000000a', 'AO_T15_0001') is not null as claimed \gset

select pg_temp.session('15000000-0000-4000-8000-00000000000a') as c1 \gset
select pg_temp.old_redeem(:'c1', 'AO_T15_0001', 't15-token-1') as same_token \gset
select pg_temp.assert(:'same_token' = 'claimed', 'legitimate path broken: owner re-setup with the same credential: ' || :'same_token');
select pg_temp.old_redeem(:'c1', 'AO_T15_0001', 't15-token-1') as repeat_same \gset
select pg_temp.assert(:'repeat_same' = 'claimed', 'the old RPC''s idempotent repeat broke: ' || :'repeat_same');

select pg_temp.session('15000000-0000-4000-8000-00000000000a', 'recovery', :'dev1') as c_recovery \gset
select pg_temp.old_redeem(:'c_recovery', 'AO_T15_0001', 't15-token-1') as recovery \gset
select pg_temp.assert(:'recovery' = 'claimed', 'legitimate path broken: Wi-Fi recovery: ' || :'recovery');

select pg_temp.sign_in(null) is not null as signed \gset
set local role anon;
select reset_epoch from public.report_device_factory_reset('AO_T15_0001', 't15-token-1', 1) \gset
reset role;
select pg_temp.session('15000000-0000-4000-8000-00000000000a') as c2 \gset
select pg_temp.old_redeem(:'c2', 'AO_T15_0001', 't15-token-2', 1) as after_reset \gset
select pg_temp.assert(:'after_reset' = 'claimed', 'legitimate path broken: owner re-setup after a reset: ' || :'after_reset');

-- Another account is refused, and its session is used up.
select pg_temp.session('15000000-0000-4000-8000-00000000000b') as c_other \gset
select pg_temp.bind('15000000-0000-4000-8000-00000000000b', :'c_other', 'AO_T15_0001') as bound \gset
select pg_temp.old_redeem(:'c_other', 'AO_T15_0001', 't15-token-2', 1) as other \gset
select pg_temp.assert(:'other' = 'failed', 'another account was not refused on an owned old board: ' || :'other');
select pg_temp.assert(pg_temp.owner_of('AO_T15_0001') = '15000000-0000-4000-8000-00000000000a', 'an owned old board changed owner');

-- ---------------------------------------------------------------------------
-- Ownerless old board: its reclaim_user_id and nobody else
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('15000000-0000-4000-8000-00000000000a') is not null as signed \gset
set local role authenticated;
select public.remove_device_from_account_from_app(:'dev1', gen_random_uuid(), false) ->> 'status' as removed \gset
reset role;
select pg_temp.assert(
  (select reclaim_user_id from public.devices where id = :'dev1') = '15000000-0000-4000-8000-00000000000a',
  'setup: removal did not set reclaim_user_id'
);

-- Unbound: refused, and the session is left as it was (S1).
select pg_temp.session('15000000-0000-4000-8000-00000000000b') as c_grab_unbound \gset
select pg_temp.old_redeem(:'c_grab_unbound', 'AO_T15_0001', 't15-token-grab', 1) as grab_unbound \gset
select pg_temp.assert(:'grab_unbound' = 'awaiting_ap', 'another account claimed a removed old board (unbound): ' || :'grab_unbound');
-- Bound to the board, as the app does: refused, ended, with the message.
select pg_temp.session('15000000-0000-4000-8000-00000000000b') as c_grab \gset
select pg_temp.bind('15000000-0000-4000-8000-00000000000b', :'c_grab', 'AO_T15_0001') as bound \gset
select pg_temp.old_redeem(:'c_grab', 'AO_T15_0001', 't15-token-grab', 1) as grab \gset
select pg_temp.assert(:'grab' = 'failed', 'another account claimed a removed old board: ' || :'grab');
select pg_temp.assert(
  (select last_error from public.device_onboarding_sessions where claim_token_hash = public.hash_claim_token(:'c_grab'))
    = 'This board needs current firmware. Wipe it to start fresh.',
  'the legacy_claim_closed message is wrong'
);

select pg_temp.session('15000000-0000-4000-8000-00000000000a') as c_back \gset
select pg_temp.old_redeem(:'c_back', 'AO_T15_0001', 't15-token-3', 1) as back \gset
select pg_temp.assert(:'back' = 'claimed', 'legitimate path broken: remove and add back by the same account: ' || :'back');

-- ---------------------------------------------------------------------------
-- The backfill rule: a removed board with one revoked owner goes back to them
-- ---------------------------------------------------------------------------

select id as dev_bf from public.register_factory_device('AO_T15_0004', 't15-token-bf') \gset
update public.devices set account_removal_state = 'removed' where id = :'dev_bf';
delete from public.device_auth_tokens where device_id = :'dev_bf';
insert into public.device_memberships (device_id, user_id, role, status)
values (:'dev_bf', '15000000-0000-4000-8000-00000000000a', 'owner', 'revoked');
select public.backfill_device_reclaim_user_ids() as backfilled \gset
select pg_temp.session('15000000-0000-4000-8000-00000000000b') as c_bf_other \gset
select pg_temp.old_redeem(:'c_bf_other', 'AO_T15_0004', 't15-token-bf2') as bf_other \gset
select pg_temp.session('15000000-0000-4000-8000-00000000000a') as c_bf \gset
select pg_temp.old_redeem(:'c_bf', 'AO_T15_0004', 't15-token-bf2') as bf_owner \gset
select pg_temp.assert(:'bf_other' = 'awaiting_ap' and :'bf_owner' = 'claimed', 'the backfilled board did not go back to its last owner only: ' || :'bf_other' || ', ' || :'bf_owner');

-- ---------------------------------------------------------------------------
-- A never-claimed old board is closed; the bench switch reopens it
-- ---------------------------------------------------------------------------

select id as dev2 from public.register_factory_device('AO_T15_0002', 't15-bench-token') \gset
-- Bound to the board (as the app does), so the refusal ends the session and
-- carries its message.
select pg_temp.session('15000000-0000-4000-8000-00000000000b') as c_new \gset
select pg_temp.bind('15000000-0000-4000-8000-00000000000b', :'c_new', 'AO_T15_0002') as bound \gset
select pg_temp.old_redeem(:'c_new', 'AO_T15_0002', 't15-bench-token') as closed \gset
select pg_temp.assert(:'closed' = 'failed', 'a never-claimed old board was claimable with the switch off: ' || :'closed');

update public.device_identity_settings set legacy_ownerless_claim_enabled = true;
select pg_temp.session('15000000-0000-4000-8000-00000000000b') as c_bench \gset
select pg_temp.old_redeem(:'c_bench', 'AO_T15_0002', 't15-bench-token') as bench \gset
select pg_temp.assert(:'bench' = 'claimed', 'the bench switch did not reopen a never-claimed old board: ' || :'bench');
update public.device_identity_settings set legacy_ownerless_claim_enabled = false;

-- ---------------------------------------------------------------------------
-- AK_ IDs, unknown IDs and boards with an identity: refused, session unchanged
-- ---------------------------------------------------------------------------

select pg_temp.register_board('15000000-0000-4000-8000-00000000000a', 't15-ak', 't15-ak-token') ->> 'status' as ak \gset
select id as dev3 from public.register_factory_device('AO_T15_0003', 't15-enrolled-token') \gset
select public.claim_device_for_user('15000000-0000-4000-8000-00000000000a', 'AO_T15_0003') is not null as claimed \gset
select pg_temp.sign_in(null) is not null as signed \gset
-- Enrolment right after setup (the credential-age rule is tested in 16).
update public.device_identity_settings set enrolment_min_token_age_hours = 0;
set local role anon;
select public.enroll_device_identity('AO_T15_0003', 't15-enrolled-token', 'hmac-sha256-v1', pg_temp.khex('t15-enrolled')) ->> 'status' as enrol \gset
reset role;
update public.device_identity_settings set enrolment_min_token_age_hours = 24;

select pg_temp.session('15000000-0000-4000-8000-00000000000a') as c_refused \gset
select pg_temp.old_redeem(:'c_refused', pg_temp.uid('t15-ak'), 't15-ak-token') as old_ak \gset
select pg_temp.old_redeem(:'c_refused', pg_temp.uid('t15-unregistered'), 't15-x') as old_ak_unknown \gset
select pg_temp.old_redeem(:'c_refused', 'AO_T15_UNKNOWN', 't15-x') as old_unknown \gset
select pg_temp.old_redeem(:'c_refused', 'AO_T15_0003', 't15-enrolled-token') as old_identity \gset
select pg_temp.assert(
  :'old_ak' = 'awaiting_ap' and :'old_ak_unknown' = 'awaiting_ap' and :'old_unknown' = 'awaiting_ap' and :'old_identity' = 'awaiting_ap',
  'the old RPC did not return the session unchanged: ' || :'old_ak' || ', ' || :'old_ak_unknown' || ', ' || :'old_unknown' || ', ' || :'old_identity'
);
select pg_temp.assert(pg_temp.device_id(pg_temp.uid('t15-unregistered')) is null and pg_temp.device_id('AO_T15_UNKNOWN') is null, 'the old RPC registered a board');

-- ---------------------------------------------------------------------------
-- Bench functions refuse AK_ IDs
-- ---------------------------------------------------------------------------

do $$
begin
  perform public.register_factory_device(pg_temp.uid('t15-bench-ak'), 'token');
  perform set_config('t15.register', 'accepted', true);
exception when raise_exception then
  perform set_config('t15.register', 'refused', true);
end;
$$;
do $$
begin
  perform public.preregister_factory_device_identity(pg_temp.uid('t15-bench-ak'));
  perform set_config('t15.preregister', 'accepted', true);
exception when raise_exception then
  perform set_config('t15.preregister', 'refused', true);
end;
$$;
select pg_temp.assert(
  current_setting('t15.register') = 'refused' and current_setting('t15.preregister') = 'refused',
  'a bench function accepted an AK_ ID: ' || current_setting('t15.register') || ', ' || current_setting('t15.preregister')
);
select pg_temp.assert(pg_temp.device_id(pg_temp.uid('t15-bench-ak')) is null, 'the bench left an AK_ device row');

rollback;
