-- R2 Phase B (design test 21, numbered 23 here; design section 3.10 items 2
-- and 5): broker password revocation classes and issue limits.
--
-- Fails if:
--   * issue_device_mqtt_credentials creates more than 10 new passwords per
--     board, or more than 10 + 5 per owned board per owning account, in 24
--     hours, counts anything but created
--     passwords (a returned existing password or a refusal), or refuses with
--     anything but broker_login_unavailable (P0001) plus a limit hint;
--   * a claim -> issue -> reset loop under one account produces a
--     holder-changed revocation (that would let a script restart the broker);
--   * removal, a remote-reset removal finished by the reset report, account
--     deletion, operator release or the source board of a replacement
--     restore produces a same-holder revocation (or none);
--   * a first claim of a board with no owner is classed as a change of holder;
--   * the one-argument revoke still exists, any function still calls it, or
--     the grants are wrong (list_broker_revocations_since is service role
--     only; the internal helpers are not executable by any API role);
--   * forgetting a board's identity is not holder-changed, or a claim by a
--     different account reaches the revoke of an owned board at all (the
--     holder-changed branch in redeem_device_claim_internal is unreachable);
--   * a client can insert a device command attributed to another account
--     (the gateway's per-account fairness reads requested_by_user_id);
--   * an event row carries a broker password.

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


-- Issue a broker login as the board (anon). Returns 'issued:<password>' or
-- 'raised:<message>|<hint>|<sqlstate>'.
create function pg_temp.issue(p_uid text, p_token text)
returns text language plpgsql as $$
declare
  result text;
  hint text;
  state text;
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  begin
    select 'issued:' || c.mqtt_password into result
    from public.issue_device_mqtt_credentials(p_uid, p_token) c;
  exception when others then
    get stacked diagnostics hint = pg_exception_hint, state = returned_sqlstate;
    result := 'raised:' || sqlerrm || '|' || coalesce(hint, '') || '|' || state;
  end;
  reset role;
  return result;
end;
$$;

create function pg_temp.reset_report(p_uid text, p_token text, p_epoch bigint)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  select d.account_removal_state::text into result from public.report_device_factory_reset(p_uid, p_token, p_epoch) d;
  reset role;
  return result;
end;
$$;

create function pg_temp.remove(p_user uuid, p_device uuid, p_remote_reset boolean)
returns jsonb language plpgsql as $$
declare
  result jsonb;
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  result := public.remove_device_from_account_from_app(p_device, gen_random_uuid(), p_remote_reset);
  reset role;
  return result;
end;
$$;

create function pg_temp.revokes(p_device uuid)
returns text language sql as $$
  select coalesce(string_agg(case when holder_changed then 'changed' else 'same' end, ',' order by id), '')
  from public.device_identity_events
  where device_id = p_device and kind = 'broker_revoke';
$$;

create function pg_temp.issues_for_device(p_device uuid)
returns bigint language sql as $$
  select count(*) from public.device_identity_events where device_id = p_device and kind = 'broker_issue';
$$;

create function pg_temp.issues_for_user(p_user uuid)
returns bigint language sql as $$
  select count(*) from public.device_identity_events where user_id = p_user and kind = 'broker_issue';
$$;

create function pg_temp.has_password(p_device uuid)
returns boolean language sql as $$
  select exists (select 1 from public.device_mqtt_credentials where device_id = p_device);
$$;

-- The tests age event rows to move the 24-hour window; the append-only guard
-- is switched off for that inside this rolled-back transaction only.
alter table public.device_identity_events disable trigger device_identity_events_append_only;

insert into auth.users (id, email, aud, role) values
  ('23000000-0000-4000-8000-00000000000a', 't23-looper@example.test', 'authenticated', 'authenticated'),
  ('23000000-0000-4000-8000-00000000000b', 't23-many-boards@example.test', 'authenticated', 'authenticated'),
  ('23000000-0000-4000-8000-00000000000c', 't23-owner@example.test', 'authenticated', 'authenticated'),
  ('23000000-0000-4000-8000-00000000000d', 't23-leaving@example.test', 'authenticated', 'authenticated'),
  ('23000000-0000-4000-8000-00000000000e', 't23-support-case@example.test', 'authenticated', 'authenticated');

-- ---------------------------------------------------------------------------
-- Settings and the shape of the API
-- ---------------------------------------------------------------------------

select pg_temp.assert(
  (select max_broker_issues_per_device_24h = 10 and max_broker_issues_per_account_24h = 10
          and max_broker_issues_per_owned_board_24h = 5
          and not broker_login_for_self_registered_enabled
   from public.device_identity_settings),
  'Phase B settings are missing or have the wrong defaults (10, 10, 5, self-built broker logins off)'
);

select pg_temp.assert(
  to_regprocedure('public.revoke_device_mqtt_credentials(uuid)') is null
  and to_regprocedure('public.revoke_device_mqtt_credentials(uuid, boolean)') is not null
  and (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'revoke_device_mqtt_credentials') = 1
  and (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'issue_device_mqtt_credentials') = 1
  and (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'list_broker_revocations_since') = 1,
  'revoke_device_mqtt_credentials must exist only as (uuid, boolean); issue and list must have one overload each'
);

-- No function body still calls the one-argument form.
select coalesce(string_agg(proname, ', '), '') as one_arg_callers
from pg_proc
where pronamespace = 'public'::regnamespace
  and prosrc ~ 'revoke_device_mqtt_credentials\(\s*[A-Za-z_.]+\s*\)' \gset
select pg_temp.assert(:'one_arg_callers' = '', 'functions still call the one-argument revoke: ' || :'one_arg_callers');

select pg_temp.assert(
  not has_function_privilege('anon', 'public.revoke_device_mqtt_credentials(uuid, boolean)', 'execute')
  and not has_function_privilege('authenticated', 'public.revoke_device_mqtt_credentials(uuid, boolean)', 'execute')
  and not has_function_privilege('service_role', 'public.revoke_device_mqtt_credentials(uuid, boolean)', 'execute')
  and not has_function_privilege('anon', 'public.record_broker_credential_event(text, uuid, text, uuid, boolean, text)', 'execute')
  and not has_function_privilege('authenticated', 'public.record_broker_credential_event(text, uuid, text, uuid, boolean, text)', 'execute')
  and not has_function_privilege('service_role', 'public.record_broker_credential_event(text, uuid, text, uuid, boolean, text)', 'execute'),
  'an API role can execute an internal broker helper'
);
select pg_temp.assert(
  not has_function_privilege('anon', 'public.list_broker_revocations_since(timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'public.list_broker_revocations_since(timestamptz)', 'execute')
  and has_function_privilege('service_role', 'public.list_broker_revocations_since(timestamptz)', 'execute'),
  'list_broker_revocations_since grants are wrong (service role only)'
);
select pg_temp.assert(
  has_function_privilege('anon', 'public.issue_device_mqtt_credentials(text, text)', 'execute')
  and has_function_privilege('authenticated', 'public.issue_device_mqtt_credentials(text, text)', 'execute'),
  'legitimate path broken: boards can no longer call issue_device_mqtt_credentials'
);

-- Claims are not what this test limits.
update public.device_identity_settings set max_claims_per_account_24h = 1000;

-- ---------------------------------------------------------------------------
-- 1. A self-built board in a claim -> issue -> reset loop under one account:
--    only same-holder revocations, and at most 10 new passwords a day
-- ---------------------------------------------------------------------------

update public.device_identity_settings set broker_login_for_self_registered_enabled = true;

select pg_temp.register_board('23000000-0000-4000-8000-00000000000a', 't23-loop', 't23-loop-0') ->> 'status' as reg \gset
select pg_temp.assert(:'reg' = 'claimed', 'setup: the self-built board did not register: ' || :'reg');
select pg_temp.uid('t23-loop') as loop_uid \gset
select pg_temp.device_id(:'loop_uid') as loop_dev \gset

do $$
declare
  uid text := pg_temp.uid('t23-loop');
  answer text;
  again text;
  claim text;
  redeemed text;
begin
  for round in 1..10 loop
    answer := pg_temp.issue(uid, 't23-loop-' || (round - 1));
    if answer not like 'issued:%' then
      raise exception 'SECURITY TEST FAILED: issue % in the loop was refused: %', round, answer;
    end if;
    -- Asking again returns the same password and is not counted.
    again := pg_temp.issue(uid, 't23-loop-' || (round - 1));
    if again <> answer then
      raise exception 'SECURITY TEST FAILED: a second issue call made a new password (round %)', round;
    end if;
    if pg_temp.reset_report(uid, 't23-loop-' || (round - 1), round) is null then
      raise exception 'SECURITY TEST FAILED: reset report failed in round %', round;
    end if;
    claim := pg_temp.session('23000000-0000-4000-8000-00000000000a');
    redeemed := pg_temp.redeem_board('t23-loop', claim, 't23-loop-' || round, round) ->> 'status';
    if redeemed <> 'claimed' then
      raise exception 'SECURITY TEST FAILED: the owner could not set the board up again in round %: %', round, redeemed;
    end if;
  end loop;
end;
$$;

select pg_temp.assert(pg_temp.issues_for_device(:'loop_dev') = 10, 'the loop did not record exactly 10 broker_issue events: ' || pg_temp.issues_for_device(:'loop_dev'));
select pg_temp.assert(
  pg_temp.revokes(:'loop_dev') = 'same,same,same,same,same,same,same,same,same,same',
  'a reset loop under one account produced a holder-changed revocation (or the wrong count): ' || pg_temp.revokes(:'loop_dev')
);

-- The 11th new password in 24 hours is refused with the error the firmware
-- already backs off on, plus a hint naming the limit. Nothing is created.
select pg_temp.issue(:'loop_uid', 't23-loop-10') as eleventh \gset
select pg_temp.assert(
  :'eleventh' = 'raised:broker_login_unavailable|broker_issue_limit:device|P0001',
  'the per-board issue limit did not answer broker_login_unavailable / broker_issue_limit:device / P0001: ' || :'eleventh'
);
select pg_temp.assert(not pg_temp.has_password(:'loop_dev'), 'a refused issue left a password behind');
-- Refusals are not counted: ten more attempts change nothing.
do $$
begin
  for attempt in 1..10 loop
    perform pg_temp.issue(pg_temp.uid('t23-loop'), 't23-loop-10');
  end loop;
end;
$$;
select pg_temp.assert(pg_temp.issues_for_device(:'loop_dev') = 10, 'refused issue attempts were counted');

-- The window moves: once the oldest issue is more than 24 hours old, one new
-- password may be created again.
update public.device_identity_events
set created_at = now() - interval '25 hours'
where id = (select min(id) from public.device_identity_events where device_id = :'loop_dev' and kind = 'broker_issue');
select pg_temp.issue(:'loop_uid', 't23-loop-10') like 'issued:%' as window_moved \gset
select pg_temp.assert(:'window_moved', 'the per-board limit did not clear when an issue fell out of the 24-hour window');

-- ---------------------------------------------------------------------------
-- 2. Per owning account: 10 + 5 per owned board new passwords a day across
--    all its boards (the per-board limit is raised here to isolate it)
-- ---------------------------------------------------------------------------

update public.device_identity_settings set max_broker_issues_per_device_24h = 1000;

-- Issue n new passwords on one board of the account. Between issues the
-- password row is deleted directly (this test counts created passwords; how
-- a password goes away is covered above).
create function pg_temp.churn(p_uid text, p_token text, p_count integer)
returns text language plpgsql as $$
declare
  answer text;
begin
  for round in 1..p_count loop
    answer := pg_temp.issue(p_uid, p_token);
    if answer not like 'issued:%' then
      return 'refused at ' || round || ': ' || answer;
    end if;
    delete from public.device_mqtt_credentials where device_id = pg_temp.device_id(p_uid);
  end loop;
  return 'ok';
end;
$$;

select id as acc1 from public.register_factory_device('AO_T23_ACC01', 't23-acc-1') \gset
select id as acc2 from public.register_factory_device('AO_T23_ACC02', 't23-acc-2') \gset
select public.claim_device_for_user('23000000-0000-4000-8000-00000000000b', 'AO_T23_ACC01') is not null as claimed \gset
select public.claim_device_for_user('23000000-0000-4000-8000-00000000000b', 'AO_T23_ACC02') is not null as claimed \gset
select pg_temp.assert(pg_temp.owner_of('AO_T23_ACC01') = '23000000-0000-4000-8000-00000000000b' and pg_temp.owner_of('AO_T23_ACC02') = '23000000-0000-4000-8000-00000000000b',
  'setup: the account does not own both boards');

-- Two owned boards: 10 + 2 x 5 = 20.
select pg_temp.churn('AO_T23_ACC01', 't23-acc-1', 12) as churn1 \gset
select pg_temp.churn('AO_T23_ACC02', 't23-acc-2', 8) as churn2 \gset
select pg_temp.assert(:'churn1' = 'ok' and :'churn2' = 'ok', 'an account with two boards was refused before 20 new passwords: ' || :'churn1' || ', ' || :'churn2');
select pg_temp.issue('AO_T23_ACC02', 't23-acc-2') as account_over \gset
select pg_temp.assert(
  :'account_over' = 'raised:broker_login_unavailable|broker_issue_limit:account|P0001',
  'the per-account issue limit did not answer broker_login_unavailable / broker_issue_limit:account / P0001 at 10 + 2 x 5: ' || :'account_over'
);
select pg_temp.assert(pg_temp.issues_for_user('23000000-0000-4000-8000-00000000000b') = 20, 'the account count is not exactly 20 created passwords');

-- A third owned board raises the limit by 5: its first five are allowed.
select id as acc3 from public.register_factory_device('AO_T23_ACC03', 't23-acc-3') \gset
select public.claim_device_for_user('23000000-0000-4000-8000-00000000000b', 'AO_T23_ACC03') is not null as claimed \gset
select pg_temp.churn('AO_T23_ACC03', 't23-acc-3', 4) as churn3 \gset
select pg_temp.issue('AO_T23_ACC03', 't23-acc-3') like 'issued:%' as fifth_ok \gset
select pg_temp.assert(:'churn3' = 'ok' and :'fifth_ok', 'a third owned board did not add 5 to the account limit: ' || :'churn3');
select pg_temp.assert(pg_temp.issue('AO_T23_ACC01', 't23-acc-1') like 'raised:broker_login_unavailable|broker_issue_limit:account|%',
  'the account limit did not hold at 10 + 3 x 5');
-- An existing password is still handed back over the limit (not counted).
select pg_temp.issue('AO_T23_ACC03', 't23-acc-3') like 'issued:%' as existing_ok \gset
select pg_temp.assert(:'existing_ok', 'an existing broker password was refused once the account was at its limit');
select pg_temp.assert(pg_temp.issues_for_user('23000000-0000-4000-8000-00000000000b') = 25, 'returning an existing password was counted');

update public.device_identity_settings set max_broker_issues_per_device_24h = 10;

-- ---------------------------------------------------------------------------
-- 3. Same holder: a first claim of a board with no owner
-- ---------------------------------------------------------------------------

update public.device_identity_settings set legacy_ownerless_claim_enabled = true;
select id as first_dev from public.register_factory_device('AO_T23_FRST', 't23-first-0') \gset
select pg_temp.issue('AO_T23_FRST', 't23-first-0') like 'issued:%' as bench_issued \gset
select pg_temp.assert(:'bench_issued', 'setup: a bench board without an owner got no broker login');
-- Its stored credential is gone (as after an unreported reset), so the
-- first claim installs a new one and revokes the bench-issued password.
select public.store_device_auth_token_hash(:'first_dev', null) is null as cleared \gset
select pg_temp.old_redeem(pg_temp.session('23000000-0000-4000-8000-00000000000c'), 'AO_T23_FRST', 't23-first-1') as first_claim \gset
select pg_temp.assert(:'first_claim' = 'claimed', 'setup: the first claim failed: ' || :'first_claim');
select pg_temp.assert(pg_temp.revokes(:'first_dev') = 'same', 'a first claim was not a same-holder revocation: ' || pg_temp.revokes(:'first_dev'));
update public.device_identity_settings set legacy_ownerless_claim_enabled = false;

-- The owner sets the board up again on shipped firmware (old RPC): same holder.
select pg_temp.issue('AO_T23_FRST', 't23-first-1') like 'issued:%' as owner_issued \gset
select pg_temp.old_redeem(pg_temp.session('23000000-0000-4000-8000-00000000000c'), 'AO_T23_FRST', 't23-first-2') as owner_again \gset
select pg_temp.assert(:'owner_again' = 'claimed', 'setup: the owner could not set the board up again: ' || :'owner_again');
select pg_temp.assert(pg_temp.revokes(:'first_dev') = 'same,same', 'a re-setup by the owner was not a same-holder revocation: ' || pg_temp.revokes(:'first_dev'));

-- ---------------------------------------------------------------------------
-- 4. Holder changed: removal, remote-reset removal, account deletion,
--    operator release, replacement restore source
-- ---------------------------------------------------------------------------

-- Removal (account only).
select pg_temp.issue('AO_T23_FRST', 't23-first-2') like 'issued:%' as before_removal \gset
select pg_temp.remove('23000000-0000-4000-8000-00000000000c', :'first_dev', false) ->> 'mode' as removal_mode \gset
select pg_temp.assert(pg_temp.revokes(:'first_dev') = 'same,same,changed', 'a removal was not a holder-changed revocation: ' || pg_temp.revokes(:'first_dev'));

-- Removal with a remote reset, finished by the board's reset report.
select id as rr_dev from public.register_factory_device('AO_T23_RRST', 't23-rr') \gset
select public.claim_device_for_user('23000000-0000-4000-8000-00000000000c', 'AO_T23_RRST') is not null as claimed \gset
select pg_temp.issue('AO_T23_RRST', 't23-rr') like 'issued:%' as rr_issued \gset
select pg_temp.remove('23000000-0000-4000-8000-00000000000c', :'rr_dev', true) ->> 'mode' as rr_mode \gset
select pg_temp.assert(:'rr_mode' = 'remote_reset_remove', 'setup: the remote-reset removal did not start: ' || :'rr_mode');
select pg_temp.reset_report('AO_T23_RRST', 't23-rr', 1) as rr_state \gset
select pg_temp.assert(:'rr_state' = 'removed', 'setup: the reset report did not finish the removal');
select pg_temp.assert(pg_temp.revokes(:'rr_dev') = 'changed', 'a removal finished by the reset report was not holder-changed: ' || pg_temp.revokes(:'rr_dev'));

-- Account deletion.
select id as del_dev from public.register_factory_device('AO_T23_DELE', 't23-del') \gset
select public.claim_device_for_user('23000000-0000-4000-8000-00000000000d', 'AO_T23_DELE') is not null as claimed \gset
select pg_temp.issue('AO_T23_DELE', 't23-del') like 'issued:%' as del_issued \gset
select public.hold_devices_for_account_deletion('23000000-0000-4000-8000-00000000000d') is not null as held \gset
select public.finalize_devices_for_account_deletion('23000000-0000-4000-8000-00000000000d') as finalized \gset
select pg_temp.assert(pg_temp.revokes(:'del_dev') = 'changed', 'an account deletion was not holder-changed: ' || pg_temp.revokes(:'del_dev'));

-- Operator release of an owned board.
select id as rel_dev from public.register_factory_device('AO_T23_RELS', 't23-rel') \gset
select public.claim_device_for_user('23000000-0000-4000-8000-00000000000c', 'AO_T23_RELS') is not null as claimed \gset
select pg_temp.issue('AO_T23_RELS', 't23-rel') like 'issued:%' as rel_issued \gset
select pg_temp.as_service() is not null as service \gset
set local role service_role;
select public.operator_release_device(:'rel_dev', 'test 23: lost account', '23000000-0000-4000-8000-00000000000e') is not null as released \gset
reset role;
select pg_temp.assert(pg_temp.revokes(:'rel_dev') = 'changed', 'an operator release was not holder-changed: ' || pg_temp.revokes(:'rel_dev'));

-- Source board of a replacement restore.
select id as rs_src from public.register_factory_device('AO_T23_RSRC', 't23-rs-src') \gset
select id as rs_tgt from public.register_factory_device('AO_T23_RTGT', 't23-rs-tgt') \gset
select public.claim_device_for_user('23000000-0000-4000-8000-00000000000c', 'AO_T23_RSRC') is not null as claimed \gset
select public.claim_device_for_user('23000000-0000-4000-8000-00000000000c', 'AO_T23_RTGT') is not null as claimed \gset
select pg_temp.issue('AO_T23_RSRC', 't23-rs-src') like 'issued:%' as rs_issued \gset
select board_id as rs_board from public.devices where id = :'rs_src' \gset
select pg_temp.sign_in('23000000-0000-4000-8000-00000000000c') is not null as signed \gset
set local role authenticated;
select public.restore_owned_board_to_device_from_app(:'rs_tgt', :'rs_board') is not null as restored \gset
reset role;
select pg_temp.assert(pg_temp.revokes(:'rs_src') = 'changed', 'the source board of a replacement restore was not holder-changed: ' || pg_temp.revokes(:'rs_src'));
select pg_temp.assert(pg_temp.revokes(:'rs_tgt') = '', 'the target board of a restore had its broker login revoked');

-- A revoke with nothing to revoke writes no event.
select pg_temp.remove('23000000-0000-4000-8000-00000000000c', :'rs_tgt', false) ->> 'mode' as tgt_removed \gset
select pg_temp.assert(pg_temp.revokes(:'rs_tgt') = '', 'a removal of a board without a broker password wrote a broker_revoke event');

-- ---------------------------------------------------------------------------
-- 4b. Forgetting a board's identity is holder-changed; a claim by another
--     account never reaches the revoke of an owned board
-- ---------------------------------------------------------------------------

select id as fg_dev from public.register_factory_device('AO_T23_FRGT', 't23-forget') \gset
select public.claim_device_for_user('23000000-0000-4000-8000-00000000000c', 'AO_T23_FRGT') is not null as claimed \gset
insert into public.device_identities (device_id, proof_alg, proof_key, uid_kind, origin)
values (:'fg_dev', 'hmac-sha256-v1', pg_temp.k('t23-forget-key'), 'legacy_mac', 'legacy_claim_enrolled');
select pg_temp.issue('AO_T23_FRGT', 't23-forget') like 'issued:%' as fg_issued \gset
select pg_temp.assert(:'fg_issued', 'setup: the board with a legacy identity got no broker login');
select pg_temp.sign_in('23000000-0000-4000-8000-00000000000c') is not null as signed \gset
set local role authenticated;
select public.forget_device_identity_from_app(:'fg_dev') ->> 'status' as fg_status \gset
reset role;
select pg_temp.assert(:'fg_status' = 'forgotten', 'setup: the owner could not forget the identity: ' || :'fg_status');
select pg_temp.assert(pg_temp.revokes(:'fg_dev') = 'changed', 'forgetting a board identity was not holder-changed: ' || pg_temp.revokes(:'fg_dev'));

-- Another account answers a claim for a board someone owns: refused before
-- anything is revoked (this is why the holder-changed expression in
-- redeem_device_claim_internal is never true today).
select id as own_dev from public.register_factory_device('AO_T23_OWND', 't23-owned-0') \gset
select public.claim_device_for_user('23000000-0000-4000-8000-00000000000c', 'AO_T23_OWND') is not null as claimed \gset
select pg_temp.issue('AO_T23_OWND', 't23-owned-0') like 'issued:%' as own_issued \gset
select public.store_device_auth_token_hash(:'own_dev', null) is null as cleared \gset
select pg_temp.old_redeem(pg_temp.session('23000000-0000-4000-8000-00000000000e'), 'AO_T23_OWND', 't23-owned-1') as other_claim \gset
select pg_temp.assert(:'other_claim' <> 'claimed' and pg_temp.owner_of('AO_T23_OWND') = '23000000-0000-4000-8000-00000000000c',
  'another account claimed an owned board: ' || :'other_claim');
select pg_temp.assert(pg_temp.revokes(:'own_dev') = '' and pg_temp.has_password(:'own_dev'),
  'a refused claim by another account revoked the owned board''s broker login: ' || pg_temp.revokes(:'own_dev'));

-- ---------------------------------------------------------------------------
-- 4c. requested_by_user_id is always the caller for client inserts
--     (reviewer probe 98)
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('23000000-0000-4000-8000-00000000000c') is not null as signed \gset
set local role authenticated;
insert into public.device_commands (device_id, kind, payload, requested_by_user_id)
values (:'own_dev', 'set_day_state', jsonb_build_object('local_date', '2026-01-01', 'is_done', true), '23000000-0000-4000-8000-00000000000b');
insert into public.device_commands (device_id, kind, payload)
values (:'own_dev', 'set_day_state', jsonb_build_object('local_date', '2026-01-02', 'is_done', true));
select (public.queue_device_command(:'own_dev', 'set_day_state', jsonb_build_object('local_date', '2026-01-03', 'is_done', true))).requested_by_user_id as rpc_user \gset
reset role;
select pg_temp.assert(
  (select count(*) from public.device_commands where device_id = :'own_dev' and requested_by_user_id = '23000000-0000-4000-8000-00000000000b') = 0,
  'a client inserted a device command attributed to another account'
);
select pg_temp.assert(
  (select count(*) from public.device_commands where device_id = :'own_dev' and requested_by_user_id = '23000000-0000-4000-8000-00000000000c') = 3
  and :'rpc_user' = '23000000-0000-4000-8000-00000000000c',
  'client inserts and queue_device_command do not record the caller as requested_by_user_id'
);
-- Non-client inserts are untouched.
select pg_temp.as_service() is not null as service \gset
set local role service_role;
insert into public.device_commands (device_id, kind, payload, requested_by_user_id)
values (:'own_dev', 'set_day_state', jsonb_build_object('local_date', '2026-01-04', 'is_done', true), '23000000-0000-4000-8000-00000000000e');
reset role;
select pg_temp.assert(
  (select count(*) from public.device_commands where device_id = :'own_dev' and requested_by_user_id = '23000000-0000-4000-8000-00000000000e') = 1,
  'a service-role insert lost its requested_by_user_id'
);

-- ---------------------------------------------------------------------------
-- 5. What the sync service reads, and what events never hold
-- ---------------------------------------------------------------------------

select pg_temp.as_service() is not null as service \gset
set local role service_role;
create temporary table t23_listed on commit drop as
select * from public.list_broker_revocations_since(now() - interval '1 hour');
reset role;

select pg_temp.assert(
  (select count(*) from t23_listed where mqtt_username = 'AO_T23_RSRC' and holder_changed) = 1
  and (select count(*) from t23_listed where mqtt_username = :'loop_uid' and not holder_changed) = 10
  and (select count(*) from t23_listed where mqtt_username = :'loop_uid' and holder_changed) = 0,
  'list_broker_revocations_since did not return the revocations with their classes'
);
select pg_temp.assert(
  (select array_agg(attname::text order by attnum) from pg_attribute
   where attrelid = 't23_listed'::regclass and attnum > 0 and not attisdropped)
    = array['mqtt_username', 'holder_changed', 'created_at'],
  'list_broker_revocations_since returns columns other than username, class and time'
);

select pg_temp.sign_in('23000000-0000-4000-8000-00000000000c') is not null as signed \gset
set local role authenticated;
do $$
begin
  perform public.list_broker_revocations_since(now() - interval '1 hour');
  perform set_config('t23.client_list', 'allowed', true);
exception when insufficient_privilege then
  perform set_config('t23.client_list', 'denied', true);
end;
$$;
reset role;
select pg_temp.assert(current_setting('t23.client_list') = 'denied', 'a signed-in client can list broker revocations');

select pg_temp.assert(
  not exists (
    select 1
    from public.device_identity_events events
    join public.device_mqtt_credentials credentials
      on position(credentials.mqtt_password in coalesce(events.note, '') || coalesce(events.mqtt_username, '') || coalesce(events.hardware_uid, '')) > 0
  )
  and (select count(*) from public.device_identity_events where kind in ('broker_issue', 'broker_revoke') and mqtt_username is null) = 0,
  'a broker event carries a password or lacks its username'
);

rollback;
