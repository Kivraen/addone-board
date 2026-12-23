-- R1 item 3. Adapted from audit run 1, v16 (redeem_device_onboarding_claim:
-- unauthenticated-hardware-uid-and-tofu-device-token, mismatch case) and v15
-- (claim_device: ownership-by-hardware-uid-without-possession-proof).
--
-- Fails if: a redeem that does not present the board's stored credential is
-- answered "claimed", or a signed-in user can call claim_device directly.
-- Also checks the legitimate paths: first setup, Wi-Fi recovery by the owner,
-- and the owner setting a board up again after an offline factory reset.
--
-- Not covered (open for R2): a board with no stored credential is still
-- claimed by the first caller, and the reset-window transfer still needs only
-- the reset epoch.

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
    set_config('request.jwt.claim.sub', coalesce(p_user_id::text, ''), true),
    set_config('request.jwt.claim.role', case when p_user_id is null then 'anon' else 'authenticated' end, true),
    set_config('request.jwt.claims', case when p_user_id is null then '{"role":"anon"}' else json_build_object('sub', p_user_id, 'role', 'authenticated')::text end, true);
$$;

-- R2 helpers; before R2 both do nothing.
--
-- bench(on): R2 closed the first claim of an AO_ board nobody owns
-- (legacy_claim_closed). The steps below that exercise R1's credential rule
-- on such a board run under the supervised bench switch that reopens it.
--
-- bind_if_r2: under R2 a refusal uses up a session only when the session is
-- bound to the board (or its account owns or may reclaim the board). The
-- app binds a session to the board it reads before the board redeems, so
-- the attack sessions here are bound the same way; the unbound case is
-- covered by 18_redeem_answers.sql.
create function pg_temp.bench(p_on boolean)
returns void language plpgsql as $$
begin
  if to_regclass('public.device_identity_settings') is not null then
    execute 'update public.device_identity_settings set legacy_ownerless_claim_enabled = $1' using p_on;
  end if;
end;
$$;

create function pg_temp.bind_if_r2(p_user uuid, p_claim text, p_uid text)
returns void language plpgsql as $$
declare
  session_id uuid;
begin
  if to_regprocedure('public.bind_device_onboarding_session(uuid, text)') is null then
    return;
  end if;
  select id into session_id from public.device_onboarding_sessions where claim_token_hash = public.hash_claim_token(p_claim);
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  execute 'select public.bind_device_onboarding_session($1, $2)' using session_id, p_uid;
  reset role;
end;
$$;

insert into auth.users (id, email, aud, role) values
  ('03000000-0000-4000-8000-00000000000a', 't03-owner@example.test', 'authenticated', 'authenticated'),
  ('03000000-0000-4000-8000-00000000000b', 't03-attacker@example.test', 'authenticated', 'authenticated');

-- Board 1: registered at the bench with its real credential, not yet owned.
select id as device_1 from public.register_factory_device('AO_T03_0001', 't03-real-token') \gset

-- ---------------------------------------------------------------------------
-- Attack: redeem with a made-up credential, then with none
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('03000000-0000-4000-8000-00000000000b');
set local role authenticated;
select claim_token as attacker_claim_1 from public.create_device_onboarding_session() \gset
reset role;
select pg_temp.bind_if_r2('03000000-0000-4000-8000-00000000000b', :'attacker_claim_1', 'AO_T03_0001') is not null as bound \gset
select pg_temp.bench(true) is not null as bench \gset

select pg_temp.sign_in(null);
set local role anon;
select status as wrong_token_status from public.redeem_device_onboarding_claim(:'attacker_claim_1', 'AO_T03_0001', null, null, null, 't03-attacker-token', 0) \gset
reset role;

select pg_temp.assert(
  :'wrong_token_status' <> 'claimed',
  'a redeem with the wrong board credential was answered "claimed"'
);
select pg_temp.assert(:'wrong_token_status' = 'failed', 'a rejected redeem should mark the session failed, got: ' || :'wrong_token_status');
select pg_temp.assert(
  (select count(*) from public.device_memberships where device_id = :'device_1') = 0,
  'a rejected redeem still created a membership'
);
-- The board has no owner, so the message must not send the user to "the
-- account it belongs to".
select pg_temp.assert(
  (select last_error ilike '%not linked to any account%' and last_error not ilike '%account it belongs to%'
   from public.device_onboarding_sessions
   where claim_token_hash = public.hash_claim_token(:'attacker_claim_1')),
  'the refusal for a board nobody owns points at an owner account: '
    || (select last_error from public.device_onboarding_sessions where claim_token_hash = public.hash_claim_token(:'attacker_claim_1'))
);

select pg_temp.sign_in('03000000-0000-4000-8000-00000000000b');
set local role authenticated;
select claim_token as attacker_claim_2 from public.create_device_onboarding_session() \gset
reset role;
select pg_temp.bind_if_r2('03000000-0000-4000-8000-00000000000b', :'attacker_claim_2', 'AO_T03_0001') is not null as bound \gset

select pg_temp.sign_in(null);
set local role anon;
select status as no_token_status from public.redeem_device_onboarding_claim(:'attacker_claim_2', 'AO_T03_0001') \gset
reset role;

select pg_temp.assert(:'no_token_status' = 'failed', 'a redeem with no board credential was not rejected, got: ' || :'no_token_status');
select pg_temp.assert(
  (select count(*) from public.device_memberships where device_id = :'device_1') = 0,
  'a redeem with no credential still created a membership'
);

-- ---------------------------------------------------------------------------
-- Legitimate: the real board redeems its owner's claim
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('03000000-0000-4000-8000-00000000000a');
set local role authenticated;
select claim_token as owner_claim_1 from public.create_device_onboarding_session() \gset
reset role;

select pg_temp.sign_in(null);
set local role anon;
select status as owner_status from public.redeem_device_onboarding_claim(:'owner_claim_1', 'AO_T03_0001', 'addone-v1', '2.0.0', null, 't03-real-token', 0) \gset
select hardware_uid as still_real from public.authenticate_device('AO_T03_0001', 't03-real-token') \gset
reset role;

select pg_temp.bench(false) is not null as bench \gset
select pg_temp.assert(:'owner_status' = 'claimed', 'legitimate path broken: the real board could not redeem its claim, got: ' || :'owner_status');
select pg_temp.assert(:'still_real' = 'AO_T03_0001', 'legitimate path broken: the real credential stopped working');
select pg_temp.assert(
  (select user_id from public.device_memberships where device_id = :'device_1' and role = 'owner' and status = 'approved')
    = '03000000-0000-4000-8000-00000000000a',
  'legitimate path broken: the owner membership was not created'
);

-- ---------------------------------------------------------------------------
-- Attack on an owned board: another account with the wrong credential
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('03000000-0000-4000-8000-00000000000b');
set local role authenticated;
select claim_token as attacker_claim_3 from public.create_device_onboarding_session() \gset
reset role;

select set_config('t03.attacker_claim_3', :'attacker_claim_3', true) is not null as stored \gset

select pg_temp.sign_in(null);
set local role anon;
do $$
declare
  result public.device_onboarding_sessions;
begin
  select * into result
  from public.redeem_device_onboarding_claim(current_setting('t03.attacker_claim_3'), 'AO_T03_0001', null, null, null, 't03-attacker-token', 0);
  perform set_config('t03.owned_attack', result.status::text, true);
exception when others then
  perform set_config('t03.owned_attack', 'raised: ' || sqlerrm, true);
end;
$$;
reset role;

select pg_temp.assert(
  current_setting('t03.owned_attack') <> 'claimed',
  'another account took an owned board with the wrong credential'
);
select pg_temp.assert(
  (select user_id from public.device_memberships where device_id = :'device_1' and role = 'owner' and status = 'approved')
    = '03000000-0000-4000-8000-00000000000a',
  'the owner lost the board to a redeem with the wrong credential'
);

-- ---------------------------------------------------------------------------
-- Legitimate: Wi-Fi recovery by the owner (board keeps its credential)
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('03000000-0000-4000-8000-00000000000a');
set local role authenticated;
select claim_token as recovery_claim
from public.create_device_onboarding_session(null, null, '00:00:00', 'recovery', :'device_1') \gset
reset role;

select pg_temp.sign_in(null);
set local role anon;
select status as recovery_status from public.redeem_device_onboarding_claim(:'recovery_claim', 'AO_T03_0001', null, '2.0.0', null, 't03-real-token', 0) \gset
reset role;

select pg_temp.assert(:'recovery_status' = 'claimed', 'legitimate path broken: Wi-Fi recovery was rejected, got: ' || :'recovery_status');

-- ---------------------------------------------------------------------------
-- Legitimate: the owner's board was factory reset while offline. It could not
-- report the reset, so it returns with a new credential and a higher epoch.
-- Only the account that already owns the board may replace the credential.
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(null);
set local role anon;
select mqtt_password as password_before_offline_reset from public.issue_device_mqtt_credentials('AO_T03_0001', 't03-real-token') \gset
reset role;

select pg_temp.sign_in('03000000-0000-4000-8000-00000000000a');
set local role authenticated;
select claim_token as owner_claim_2 from public.create_device_onboarding_session() \gset
reset role;

select pg_temp.sign_in(null);
set local role anon;
select status as offline_reset_status from public.redeem_device_onboarding_claim(:'owner_claim_2', 'AO_T03_0001', null, '2.0.0', null, 't03-new-token', 1) \gset
select hardware_uid as new_token_uid from public.authenticate_device('AO_T03_0001', 't03-new-token') \gset
select mqtt_password as password_after_offline_reset from public.issue_device_mqtt_credentials('AO_T03_0001', 't03-new-token') \gset
do $$
begin
  perform public.authenticate_device('AO_T03_0001', 't03-real-token');
  perform set_config('t03.old_token', 'accepted', true);
exception when others then
  perform set_config('t03.old_token', 'rejected', true);
end;
$$;
reset role;

select pg_temp.assert(:'offline_reset_status' = 'claimed', 'legitimate path broken: the owner could not set the board up again after an offline reset, got: ' || :'offline_reset_status');
select pg_temp.assert(:'new_token_uid' = 'AO_T03_0001', 'legitimate path broken: the new credential was not registered for the owner');
select pg_temp.assert(current_setting('t03.old_token') = 'rejected', 'the replaced credential still authenticates');
select pg_temp.assert(:'password_after_offline_reset' <> :'password_before_offline_reset', 'a replaced credential inherited the old broker password');

-- ---------------------------------------------------------------------------
-- Legitimate: first setup of a board that has no stored credential yet
-- (first-claim trust; tightening it is R2)
-- ---------------------------------------------------------------------------

select public.preregister_factory_device_identity('AO_T03_0002') is not null as preregistered \gset

select pg_temp.sign_in('03000000-0000-4000-8000-00000000000a');
set local role authenticated;
select claim_token as owner_claim_3 from public.create_device_onboarding_session() \gset
reset role;
select pg_temp.bench(true) is not null as bench \gset

select pg_temp.sign_in(null);
set local role anon;
select status as first_setup_status from public.redeem_device_onboarding_claim(:'owner_claim_3', 'AO_T03_0002', 'addone-v1', '2.0.0', null, 't03-first-token', 0) \gset
select hardware_uid as first_setup_uid from public.authenticate_device('AO_T03_0002', 't03-first-token') \gset
reset role;

select pg_temp.bench(false) is not null as bench \gset
select pg_temp.assert(:'first_setup_status' = 'claimed' and :'first_setup_uid' = 'AO_T03_0002', 'legitimate path broken: first setup of a new board failed');

-- ---------------------------------------------------------------------------
-- Reset-window transfer: one setup session gets one guess at the reset epoch
-- ---------------------------------------------------------------------------

-- Board 4 belongs to the owner and has just reported a factory reset, so its
-- stored credential is cleared and a transfer is possible for a caller that
-- names the epoch the board reported (5). Naming it is all R1 leaves in
-- place here; what R1 adds is that a wrong guess uses the session up.
select id as device_4 from public.register_factory_device('AO_T03_0004', 't03-token-4') \gset
select public.claim_device_for_user('03000000-0000-4000-8000-00000000000a', 'AO_T03_0004') is not null as claimed \gset

select pg_temp.sign_in(null);
set local role anon;
select reset_epoch as reported_epoch from public.report_device_factory_reset('AO_T03_0004', 't03-token-4', 5) \gset
reset role;
select pg_temp.assert(:reported_epoch = 5, 'setup: the board did not report its reset');

select pg_temp.sign_in('03000000-0000-4000-8000-00000000000b');
set local role authenticated;
select claim_token as guess_claim from public.create_device_onboarding_session() \gset
reset role;
select pg_temp.bind_if_r2('03000000-0000-4000-8000-00000000000b', :'guess_claim', 'AO_T03_0004') is not null as bound \gset
select set_config('t03.guess_claim', :'guess_claim', true) is not null as stored \gset

select pg_temp.sign_in(null);
set local role anon;
do $$
declare
  guess_epoch bigint;
  guess_status text;
begin
  perform set_config('t03.guess_result', '', true);
  foreach guess_epoch in array array[3, 4, 5]::bigint[]
  loop
    begin
      select status into guess_status
      from public.redeem_device_onboarding_claim(current_setting('t03.guess_claim'), 'AO_T03_0004', null, null, null, 't03-attacker-token', guess_epoch);
    exception when others then
      guess_status := 'raised';
    end;
    perform set_config('t03.guess_result', current_setting('t03.guess_result') || guess_epoch || '=' || guess_status || ' ', true);
  end loop;
end;
$$;
reset role;

select pg_temp.assert(
  current_setting('t03.guess_result') like '3=failed %',
  'a wrong reset epoch did not use the setup session up: ' || current_setting('t03.guess_result')
);
select pg_temp.assert(
  current_setting('t03.guess_result') not like '%claimed%'
  and (select user_id from public.device_memberships where device_id = :'device_4' and role = 'owner' and status = 'approved')
    = '03000000-0000-4000-8000-00000000000a',
  'one setup session tried reset epochs until the board changed hands: ' || current_setting('t03.guess_result')
);

-- ---------------------------------------------------------------------------
-- claim_device by board ID alone is closed to client roles
-- ---------------------------------------------------------------------------

select public.preregister_factory_device_identity('AO_T03_0003') is not null as preregistered \gset

select pg_temp.sign_in('03000000-0000-4000-8000-00000000000b');
set local role authenticated;
do $$
begin
  perform public.claim_device('AO_T03_0003');
  perform set_config('t03.direct_claim', 'allowed', true);
exception
  when insufficient_privilege then
    perform set_config('t03.direct_claim', 'denied', true);
  when others then
    perform set_config('t03.direct_claim', 'raised: ' || sqlerrm, true);
end;
$$;
reset role;

select pg_temp.assert(
  current_setting('t03.direct_claim') = 'denied',
  'a signed-in user can call claim_device with only a board ID: ' || current_setting('t03.direct_claim')
);
select pg_temp.assert(
  not has_function_privilege('anon', 'public.claim_device(text, text, text, bigint)', 'execute')
  and not has_function_privilege('authenticated', 'public.claim_device(text, text, text, bigint)', 'execute'),
  'claim_device is still executable by a client role'
);
select pg_temp.assert(
  (select count(*) from public.device_memberships memberships join public.devices devices on devices.id = memberships.device_id where devices.hardware_uid = 'AO_T03_0003') = 0,
  'a direct claim created a membership'
);

rollback;
