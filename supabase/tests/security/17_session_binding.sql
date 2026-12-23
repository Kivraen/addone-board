-- R2 design test 16 (file 17). Binding a setup session to the board the
-- client read (section 4).
--
-- Fails if: anyone but the session's owner can bind; a new-owner claim of a
-- board with an identity succeeds on an unbound session; a bound session
-- accepts another board or is used up by it; same-owner or reclaim claims
-- need a binding.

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
  ('17000000-0000-4000-8000-00000000000a', 't17-a@example.test', 'authenticated', 'authenticated'),
  ('17000000-0000-4000-8000-00000000000b', 't17-b@example.test', 'authenticated', 'authenticated');

-- ---------------------------------------------------------------------------
-- Only the session's owner can bind
-- ---------------------------------------------------------------------------

select pg_temp.session('17000000-0000-4000-8000-00000000000a') as c1 \gset
select pg_temp.bind('17000000-0000-4000-8000-00000000000b', :'c1', pg_temp.uid('t17-x')) as other_bind \gset
select pg_temp.assert(:'other_bind' like 'raised:%', 'another account bound someone else''s session: ' || :'other_bind');

select (pg_temp.session_row(:'c1')).id as c1_id \gset
select pg_temp.sign_in(null) is not null as signed \gset
set local role anon;
do $$
begin
  perform public.bind_device_onboarding_session(current_setting('t17.unused', true)::uuid, 'AK_X');
  perform set_config('t17.anon_bind', 'allowed', true);
exception when insufficient_privilege then
  perform set_config('t17.anon_bind', 'denied', true);
end;
$$;
reset role;
select pg_temp.assert(current_setting('t17.anon_bind') = 'denied', 'anon can call bind_device_onboarding_session');
select pg_temp.assert((pg_temp.session_row(:'c1')).bound_hardware_uid is null, 'a refused bind changed the session');

-- ---------------------------------------------------------------------------
-- Unbound: retry / session_not_bound for a new owner of a board with an identity
-- ---------------------------------------------------------------------------

-- A new AK_ board.
select pg_temp.redeem_board('t17-new', :'c1', 't17-token-new') as unbound_new \gset
select pg_temp.assert(
  (:'unbound_new'::jsonb ->> 'status') = 'retry' and (:'unbound_new'::jsonb ->> 'reason') = 'session_not_bound',
  'an unbound session registered a new AK_ board: ' || :'unbound_new'
);
select pg_temp.assert(pg_temp.device_id(pg_temp.uid('t17-new')) is null and pg_temp.session_status(:'c1') = 'awaiting_ap', 'the unbound attempt changed something');

-- An ownerless AK_ board (removed by B; A is not its reclaim account).
select pg_temp.register_board('17000000-0000-4000-8000-00000000000b', 't17-ak', 't17-ak-token') ->> 'status' as reg \gset
select pg_temp.sign_in('17000000-0000-4000-8000-00000000000b') is not null as signed \gset
set local role authenticated;
select public.remove_device_from_account_from_app(pg_temp.device_id(pg_temp.uid('t17-ak')), gen_random_uuid(), false) ->> 'status' as removed \gset
reset role;
select pg_temp.redeem_board('t17-ak', :'c1', 't17-ak-token-2') ->> 'reason' as unbound_ak \gset
select pg_temp.assert(:'unbound_ak' = 'session_not_bound', 'an unbound session took an ownerless AK_ board: ' || :'unbound_ak');

-- An enrolled AO_ board with no owner.
select id as dev_ao from public.register_factory_device('AO_T17_0001', 't17-ao-token') \gset
select public.claim_device_for_user('17000000-0000-4000-8000-00000000000b', 'AO_T17_0001') is not null as claimed \gset
select pg_temp.sign_in(null) is not null as signed \gset
-- Enrolment right after setup (the credential-age rule is tested in 16).
update public.device_identity_settings set enrolment_min_token_age_hours = 0;
set local role anon;
select public.enroll_device_identity('AO_T17_0001', 't17-ao-token', 'hmac-sha256-v1', pg_temp.khex('t17-ao')) ->> 'status' as enrol \gset
reset role;
update public.device_identity_settings set enrolment_min_token_age_hours = 24;
select pg_temp.sign_in('17000000-0000-4000-8000-00000000000b') is not null as signed \gset
set local role authenticated;
select public.remove_device_from_account_from_app(:'dev_ao', gen_random_uuid(), false) ->> 'status' as removed \gset
reset role;
select pg_temp.redeem_mac_board('t17-ao', 'AO_T17_0001', :'c1', 't17-ao-token-2', 0, false) ->> 'reason' as unbound_ao \gset
select pg_temp.assert(:'unbound_ao' = 'session_not_bound', 'an unbound session took an enrolled AO_ board: ' || :'unbound_ao');
select pg_temp.assert(pg_temp.session_status(:'c1') = 'awaiting_ap', 'the unbound attempts used the session up');

-- ---------------------------------------------------------------------------
-- A bound session refuses another board and stays active
-- ---------------------------------------------------------------------------

select pg_temp.bind('17000000-0000-4000-8000-00000000000a', :'c1', pg_temp.uid('t17-new')) as bound \gset
select pg_temp.assert(:'bound' = 'bound', 'setup: bind failed: ' || :'bound');
select pg_temp.bind('17000000-0000-4000-8000-00000000000a', :'c1', pg_temp.uid('t17-new')) as rebind_same \gset
select pg_temp.bind('17000000-0000-4000-8000-00000000000a', :'c1', pg_temp.uid('t17-ak')) as rebind_other \gset
select pg_temp.assert(:'rebind_same' = 'bound' and :'rebind_other' like 'raised:%', 'binding is not fixed once set: ' || :'rebind_same' || ', ' || :'rebind_other');

select pg_temp.redeem_board('t17-ak', :'c1', 't17-ak-token-3') as other_board \gset
select pg_temp.assert(
  (:'other_board'::jsonb ->> 'status') = 'rejected' and (:'other_board'::jsonb ->> 'reason') = 'session_bound_to_other_board',
  'a bound session accepted another board: ' || :'other_board'
);
select pg_temp.assert(pg_temp.session_status(:'c1') = 'awaiting_ap', 'another board used up the bound session');
select pg_temp.redeem_board('t17-new', :'c1', 't17-token-new') ->> 'status' as bound_new \gset
select pg_temp.assert(:'bound_new' = 'claimed', 'legitimate path broken: the bound board could not register: ' || :'bound_new');

-- ---------------------------------------------------------------------------
-- No binding needed: same owner, and the reclaim account
-- ---------------------------------------------------------------------------

select pg_temp.session('17000000-0000-4000-8000-00000000000a') as c_same \gset
select pg_temp.redeem_board('t17-new', :'c_same', 't17-token-new-2', 0, false) ->> 'status' as same_owner \gset
select pg_temp.assert(:'same_owner' = 'claimed', 'a same-owner claim needed a binding: ' || :'same_owner');

select pg_temp.session('17000000-0000-4000-8000-00000000000b') as c_reclaim \gset
select pg_temp.redeem_board('t17-ak', :'c_reclaim', 't17-ak-token-4', 0, false) ->> 'status' as reclaim \gset
select pg_temp.assert(:'reclaim' = 'claimed', 'a reclaim claim needed a binding: ' || :'reclaim');

select pg_temp.session('17000000-0000-4000-8000-00000000000b', 'recovery', pg_temp.device_id(pg_temp.uid('t17-ak'))) as c_recovery \gset
select pg_temp.redeem_board('t17-ak', :'c_recovery', 't17-ak-token-4', 0, false) ->> 'status' as recovery \gset
select pg_temp.assert(:'recovery' = 'claimed', 'a recovery session needed a binding: ' || :'recovery');

rollback;
