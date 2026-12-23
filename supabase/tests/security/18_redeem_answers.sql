-- R2 design test 17 (file 18). Every row of the answer table in 3.11 for
-- redeem_device_claim_with_identity, the check order, and what a refusal
-- may change.
--
-- Fails if: an answer has the wrong status or reason; a refusal a bystander
-- can trigger changes the session or writes an event; the idempotent repeat
-- is refused after the expiry time; an answer carries a key or an expected
-- proof; the debug field appears with the switch off.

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
  ('18000000-0000-4000-8000-00000000000a', 't18-a@example.test', 'authenticated', 'authenticated'),
  ('18000000-0000-4000-8000-00000000000b', 't18-b@example.test', 'authenticated', 'authenticated'),
  ('18000000-0000-4000-8000-00000000000c', 't18-c@example.test', 'authenticated', 'authenticated');

create temporary table answers (label text, answer jsonb) on commit drop;

create function pg_temp.check_answer(p_label text, p_answer jsonb, p_status text, p_reason text)
returns void language plpgsql as $$
begin
  insert into answers values (p_label, p_answer);
  perform pg_temp.assert(
    p_answer ->> 'status' = p_status and (p_answer ->> 'reason') is not distinct from p_reason
    and p_answer ? 'message' and length(p_answer ->> 'message') > 0,
    p_label || ': expected ' || p_status || ' / ' || coalesce(p_reason, '(none)') || ', got ' || p_answer::text
  );
end;
$$;

-- A board owned by A, used in several rows.
select pg_temp.register_board('18000000-0000-4000-8000-00000000000a', 't18-a1', 't18-token-a1') as reg \gset
select pg_temp.check_answer('claimed', :'reg'::jsonb, 'claimed', null) is not null as ok \gset
select pg_temp.uid('t18-a1') as uid_a1 \gset

-- ---------------------------------------------------------------------------
-- Bystander-triggerable refusals on the victim's open session: no change, no event
-- ---------------------------------------------------------------------------

select pg_temp.session('18000000-0000-4000-8000-00000000000b') as victim \gset
select pg_temp.bind('18000000-0000-4000-8000-00000000000b', :'victim', pg_temp.uid('t18-victim')) as bound \gset
select to_jsonb(pg_temp.session_row(:'victim')) as victim_before \gset
select pg_temp.event_count() as events_before \gset

-- session_bound_to_other_board: any other ID, even with a proof by its own key.
select pg_temp.check_answer('session_bound_to_other_board',
  pg_temp.redeem_board('t18-attacker', :'victim', 't18-x'), 'rejected', 'session_bound_to_other_board') is not null as ok \gset
-- identity_proof_invalid: the victim's ID with the attacker's key.
select pg_temp.check_answer('identity_proof_invalid (wrong key)',
  pg_temp.redeem(:'victim', pg_temp.uid('t18-victim'), 't18-x', 0, pg_temp.khex('t18-attacker'),
    pg_temp.proof_k(pg_temp.k('t18-attacker'), pg_temp.uid('t18-victim'), :'victim', 't18-x', 0)),
  'rejected', 'identity_proof_invalid') is not null as ok \gset
-- identity_key_required: the victim's ID with no key.
select pg_temp.check_answer('identity_key_required',
  pg_temp.redeem(:'victim', pg_temp.uid('t18-victim'), 't18-x', 0, null, repeat('0', 64)),
  'retry', 'identity_key_required') is not null as ok \gset

select pg_temp.assert(to_jsonb(pg_temp.session_row(:'victim')) = :'victim_before'::jsonb, 'a bystander refusal changed the victim''s session');
select pg_temp.assert(pg_temp.event_count() = :events_before, 'a bystander refusal wrote an event');

-- The real board still gets through.
select pg_temp.check_answer('claimed after bystanders',
  pg_temp.redeem_board('t18-victim', :'victim', 't18-token-victim'), 'claimed', null) is not null as ok \gset

-- More bystander rows, on an unbound session of A. B's board t18-b1 is
-- removed, so nobody owns it.
select pg_temp.register_board('18000000-0000-4000-8000-00000000000b', 't18-b1', 't18-token-b1') ->> 'status' as reg_b \gset
select pg_temp.sign_in('18000000-0000-4000-8000-00000000000b') is not null as signed \gset
set local role authenticated;
select public.remove_device_from_account_from_app(pg_temp.device_id(pg_temp.uid('t18-b1')), gen_random_uuid(), false) ->> 'status' as removed \gset
reset role;
select pg_temp.session('18000000-0000-4000-8000-00000000000a') as open_a \gset
select to_jsonb(pg_temp.session_row(:'open_a')) as open_a_before \gset
select pg_temp.event_count() as events_before \gset

-- identity_key_mismatch: a board with an identity, another key.
select pg_temp.check_answer('identity_key_mismatch',
  pg_temp.redeem(:'open_a', :'uid_a1', 't18-x', 0, pg_temp.khex('t18-attacker'),
    pg_temp.proof_k(pg_temp.k('t18-attacker'), :'uid_a1', :'open_a', 't18-x', 0)),
  'rejected', 'identity_key_mismatch') is not null as ok \gset
-- not_registered: an unknown AO_ ID (answered failed; nothing changes, as the
-- caller cannot have proved it is that board).
select pg_temp.check_answer('not_registered',
  pg_temp.redeem_mac_board('t18-mac', 'AO_T18_UNKNOWN', :'open_a', 't18-x'), 'failed', 'not_registered') is not null as ok \gset
-- session_not_bound (B's board, nobody owns it, A has no binding).
select pg_temp.check_answer('session_not_bound',
  pg_temp.redeem_board('t18-b1', :'open_a', 't18-token-b2', 0, false), 'retry', 'session_not_bound') is not null as ok \gset
-- owned_by_other_account without proof: just identity_proof_invalid.
select pg_temp.check_answer('owned board, no proof',
  pg_temp.redeem(:'open_a', pg_temp.uid('t18-victim'), 't18-x', 0, null, repeat('1', 64)), 'rejected', 'identity_proof_invalid') is not null as ok \gset

select pg_temp.assert(to_jsonb(pg_temp.session_row(:'open_a')) = :'open_a_before'::jsonb, 'a refusal without proof changed the session');
select pg_temp.assert(pg_temp.event_count() = :events_before, 'a refusal without proof wrote an event');

-- ---------------------------------------------------------------------------
-- Final refusals from the board itself: the session is failed
-- ---------------------------------------------------------------------------

-- owned_by_other_account (the victim's board, held by A, owned by B).
select pg_temp.session('18000000-0000-4000-8000-00000000000a') as s_owned \gset
select pg_temp.bind('18000000-0000-4000-8000-00000000000a', :'s_owned', pg_temp.uid('t18-victim')) as bound \gset
select pg_temp.check_answer('owned_by_other_account',
  pg_temp.redeem_board('t18-victim', :'s_owned', 't18-token-victim', 0, false), 'failed', 'owned_by_other_account') is not null as ok \gset
select pg_temp.assert(pg_temp.session_status(:'s_owned') = 'failed', 'owned_by_other_account did not fail the session');

-- legacy_claim_closed: a never-claimed old board, its own credential and key.
select id as dev_ao from public.register_factory_device('AO_T18_0001', 't18-ao-token') \gset
select pg_temp.session('18000000-0000-4000-8000-00000000000a') as s_legacy \gset
select pg_temp.bind('18000000-0000-4000-8000-00000000000a', :'s_legacy', 'AO_T18_0001') as bound \gset
select pg_temp.check_answer('legacy_claim_closed',
  pg_temp.redeem_mac_board('t18-ao', 'AO_T18_0001', :'s_legacy', 't18-ao-token'), 'failed', 'legacy_claim_closed') is not null as ok \gset
select pg_temp.assert(pg_temp.session_status(:'s_legacy') = 'failed', 'legacy_claim_closed did not fail the session');

-- registration_closed.
update public.device_identity_settings set self_registration_enabled = false;
select pg_temp.session('18000000-0000-4000-8000-00000000000a') as s_closed \gset
select pg_temp.bind('18000000-0000-4000-8000-00000000000a', :'s_closed', pg_temp.uid('t18-closed')) as bound \gset
select pg_temp.check_answer('registration_closed',
  pg_temp.redeem_board('t18-closed', :'s_closed', 't18-x'), 'failed', 'registration_closed') is not null as ok \gset
select pg_temp.assert(pg_temp.session_status(:'s_closed') = 'failed', 'registration_closed did not fail the session');
update public.device_identity_settings set self_registration_enabled = true;

-- registration_limit (global cap).
update public.device_identity_settings set global_registration_cap_24h = 0;
select pg_temp.session('18000000-0000-4000-8000-00000000000a') as s_cap \gset
select pg_temp.bind('18000000-0000-4000-8000-00000000000a', :'s_cap', pg_temp.uid('t18-cap')) as bound \gset
select pg_temp.check_answer('registration_limit',
  pg_temp.redeem_board('t18-cap', :'s_cap', 't18-x'), 'failed', 'registration_limit') is not null as ok \gset
select pg_temp.assert(pg_temp.session_status(:'s_cap') = 'failed', 'registration_limit did not fail the session');
update public.device_identity_settings set global_registration_cap_24h = 3000;

-- account_registration_limit.
update public.device_identity_settings set max_registrations_per_account_30d = 0;
select pg_temp.session('18000000-0000-4000-8000-00000000000a') as s_acct \gset
select pg_temp.bind('18000000-0000-4000-8000-00000000000a', :'s_acct', pg_temp.uid('t18-acct')) as bound \gset
select pg_temp.check_answer('account_registration_limit',
  pg_temp.redeem_board('t18-acct', :'s_acct', 't18-x'), 'failed', 'account_registration_limit') is not null as ok \gset
update public.device_identity_settings set max_registrations_per_account_30d = 5;

-- claim_limit.
update public.device_identity_settings set max_claims_per_account_24h = 0;
select pg_temp.session('18000000-0000-4000-8000-00000000000a') as s_claims \gset
select pg_temp.check_answer('claim_limit',
  pg_temp.redeem_board('t18-a1', :'s_claims', 't18-token-a1b', 0, false), 'failed', 'claim_limit') is not null as ok \gset
select pg_temp.assert(pg_temp.session_status(:'s_claims') = 'failed', 'claim_limit did not fail the session');
update public.device_identity_settings set max_claims_per_account_24h = 20;

-- firmware_too_old.
update public.device_identity_settings set identity_min_firmware_version = '3.0.0';
select pg_temp.session('18000000-0000-4000-8000-00000000000a') as s_fw \gset
select pg_temp.check_answer('firmware_too_old',
  pg_temp.redeem_board('t18-a1', :'s_fw', 't18-token-a1b', 0, false, '2.9.9'), 'failed', 'firmware_too_old') is not null as ok \gset
select pg_temp.assert(pg_temp.session_status(:'s_fw') = 'failed', 'firmware_too_old did not fail the session');
update public.device_identity_settings set identity_min_firmware_version = null;

-- identity_revoked.
select pg_temp.as_service() is not null as service \gset
set local role service_role;
select public.operator_revoke_device_identity(pg_temp.device_id(pg_temp.uid('t18-b1')), 'test') is not null as revoked \gset
reset role;
select pg_temp.session('18000000-0000-4000-8000-00000000000b') as s_rev \gset
select pg_temp.check_answer('identity_revoked',
  pg_temp.redeem_board('t18-b1', :'s_rev', 't18-x', 0, false), 'failed', 'identity_revoked') is not null as ok \gset
select pg_temp.assert(pg_temp.session_status(:'s_rev') = 'failed', 'identity_revoked did not fail the session');

-- ---------------------------------------------------------------------------
-- expired / session_expired, expired / session_invalid
-- ---------------------------------------------------------------------------

select pg_temp.session('18000000-0000-4000-8000-00000000000a') as s_exp \gset
update public.device_onboarding_sessions set expires_at = now() - interval '1 minute'
where claim_token_hash = public.hash_claim_token(:'s_exp');
select pg_temp.check_answer('session_expired',
  pg_temp.redeem_board('t18-a1', :'s_exp', 't18-x', 0, false), 'expired', 'session_expired') is not null as ok \gset
select pg_temp.assert(pg_temp.session_status(:'s_exp') = 'expired', 'an expired session was not marked expired');

select pg_temp.check_answer('session_invalid (unknown)',
  pg_temp.redeem_board('t18-a1', 'no-such-claim-token', 't18-x', 0, false), 'expired', 'session_invalid') is not null as ok \gset
select pg_temp.check_answer('session_invalid (already failed)',
  pg_temp.redeem_board('t18-a1', :'s_fw', 't18-token-a1b', 0, false), 'expired', 'session_invalid') is not null as ok \gset

-- ---------------------------------------------------------------------------
-- Idempotent repeat, after the expiry time
-- ---------------------------------------------------------------------------

select pg_temp.session('18000000-0000-4000-8000-00000000000a') as s_idem \gset
select pg_temp.check_answer('claimed (first)',
  pg_temp.redeem_board('t18-a1', :'s_idem', 't18-token-a1c', 0, false), 'claimed', null) is not null as ok \gset
update public.device_onboarding_sessions set expires_at = now() - interval '1 hour'
where claim_token_hash = public.hash_claim_token(:'s_idem');
select pg_temp.event_count() as events_before \gset
select to_jsonb(pg_temp.session_row(:'s_idem')) as idem_before \gset
select pg_temp.check_answer('claimed (repeat after expiry)',
  pg_temp.redeem_board('t18-a1', :'s_idem', 't18-token-a1c', 0, false), 'claimed', null) is not null as ok \gset
select pg_temp.assert(pg_temp.event_count() = :events_before, 'the idempotent repeat wrote an event');
select pg_temp.assert(to_jsonb(pg_temp.session_row(:'s_idem')) = :'idem_before'::jsonb, 'the idempotent repeat changed the session');
-- A different credential on the claimed session is not a repeat.
select pg_temp.check_answer('claimed session, other credential',
  pg_temp.redeem_board('t18-a1', :'s_idem', 't18-token-other', 0, false), 'expired', 'session_invalid') is not null as ok \gset

-- ---------------------------------------------------------------------------
-- Malformed input raises; nothing else does
-- ---------------------------------------------------------------------------

select pg_temp.session('18000000-0000-4000-8000-00000000000a') as s_bad \gset
select pg_temp.redeem(:'s_bad', :'uid_a1', 't18-x', 0, upper(pg_temp.khex('t18-a1')), repeat('0', 64)) ->> 'status' as bad_key \gset
select pg_temp.redeem(:'s_bad', :'uid_a1', 't18-x', 0, null, repeat('0', 63)) ->> 'status' as bad_proof \gset
select pg_temp.redeem(:'s_bad', :'uid_a1', ' t18-x', 0, null, repeat('0', 64)) ->> 'status' as bad_token \gset
select pg_temp.redeem(:'s_bad' || ' ', :'uid_a1', 't18-x', 0, null, repeat('0', 64)) ->> 'status' as bad_claim \gset
select pg_temp.redeem(:'s_bad', lower(:'uid_a1'), 't18-x', 0, null, repeat('0', 64)) ->> 'status' as bad_uid \gset
select pg_temp.redeem(:'s_bad', :'uid_a1', 't18-x', 4294967296, null, repeat('0', 64)) ->> 'status' as bad_epoch \gset
select pg_temp.assert(
  :'bad_key' = 'raised' and :'bad_proof' = 'raised' and :'bad_token' = 'raised' and :'bad_claim' = 'raised'
  and :'bad_uid' = 'raised' and :'bad_epoch' = 'raised',
  'malformed input did not raise: ' || concat_ws(', ', :'bad_key', :'bad_proof', :'bad_token', :'bad_claim', :'bad_uid', :'bad_epoch')
);
select pg_temp.assert(pg_temp.session_status(:'s_bad') = 'awaiting_ap', 'malformed input changed the session');
select pg_temp.assert(
  (select bool_and(answer ->> 'reason' not like '%' || :'s_bad' || '%' and answer ->> 'reason' not like '%t18-x%')
   from (select pg_temp.redeem(:'s_bad', :'uid_a1', ' t18-x', 0, null, repeat('0', 64)) as answer) a),
  'an error message repeats an argument value'
);

-- ---------------------------------------------------------------------------
-- No answer carries a key or an expected proof; the debug field is dev-only
-- ---------------------------------------------------------------------------

select pg_temp.session('18000000-0000-4000-8000-00000000000a') as s_dbg \gset
select pg_temp.redeem(:'s_dbg', :'uid_a1', 't18-dbg', 0, null, repeat('0', 64)) as dbg_off \gset
select pg_temp.assert(not (:'dbg_off'::jsonb ? 'claim_msg_sha256'), 'the debug field appeared with the switch off');
update public.device_identity_settings set debug_proof_echo = true;
select pg_temp.redeem(:'s_dbg', :'uid_a1', 't18-dbg', 0, null, repeat('0', 64)) as dbg_on \gset
update public.device_identity_settings set debug_proof_echo = false;
insert into answers values ('debug on', :'dbg_on'::jsonb), ('debug off', :'dbg_off'::jsonb);
select pg_temp.assert(
  (:'dbg_on'::jsonb ->> 'claim_msg_sha256') = public.device_claim_message_sha256(:'uid_a1', :'s_dbg', 't18-dbg', 0),
  'the debug field is missing or wrong with the switch on: ' || :'dbg_on'
);
select pg_temp.assert(
  (select array_agg(key order by key) from jsonb_object_keys(:'dbg_on'::jsonb) key) = array['claim_msg_sha256', 'message', 'reason', 'status'],
  'the debug answer carries more than the message hash: ' || :'dbg_on'
);

select pg_temp.assert(
  not exists (
    select 1
    from answers, public.device_identities identities
    where answers.answer::text like '%' || encode(identities.proof_key, 'hex') || '%'
       or answers.answer::text ilike '%' || pg_temp.proof_k(identities.proof_key, :'uid_a1', :'s_dbg', 't18-dbg', 0) || '%'
  ),
  'an answer contains a stored key or an expected proof'
);
select pg_temp.assert(
  not exists (select 1 from answers where answer ? 'session_id' or answer ? 'proof' or answer ? 'identity_key'),
  'an answer carries an internal field'
);

-- ---------------------------------------------------------------------------
-- S1: a refusal never burns a session that is not bound to the board and
-- whose account neither owns nor may reclaim it
-- ---------------------------------------------------------------------------

-- A third party's owned old board, and the attacker's own registered board.
insert into auth.users (id, email, aud, role) values
  ('18000000-0000-4000-8000-00000000000d', 't18-third@example.test', 'authenticated', 'authenticated');
select id as third_dev from public.register_factory_device('AO_T18_THIRD', 't18-third-token') \gset
select public.claim_device_for_user('18000000-0000-4000-8000-00000000000d', 'AO_T18_THIRD') is not null as claimed \gset
select pg_temp.register_board('18000000-0000-4000-8000-00000000000c', 't18-att-ak', 't18-att-ak-token') ->> 'status' as att_reg \gset
select pg_temp.assert(:'att_reg' = 'claimed', 'setup: the attacker''s board did not register');

-- (a) old RPC, the third party's AO_ ID, on the victim's sniffed session.
select pg_temp.session('18000000-0000-4000-8000-00000000000b') as v_a \gset
select pg_temp.event_count() as events_before \gset
select pg_temp.old_redeem(:'v_a', 'AO_T18_THIRD', 'whatever') as a_status \gset
select pg_temp.assert(:'a_status' = 'awaiting_ap' and pg_temp.session_status(:'v_a') = 'awaiting_ap',
  'the old RPC with a third party''s board burnt the victim''s session: ' || :'a_status');

-- (b) new RPC, the attacker's own registered board (a valid proof).
select pg_temp.session('18000000-0000-4000-8000-00000000000b') as v_b \gset
select pg_temp.redeem_board('t18-att-ak', :'v_b', 't18-x', 0, false) ->> 'reason' as b_reason \gset
select pg_temp.assert(:'b_reason' = 'owned_by_other_account' and pg_temp.session_status(:'v_b') = 'awaiting_ap',
  'the attacker''s own board burnt the victim''s session: ' || :'b_reason');

-- (c) a fresh key with an old firmware version (floor set).
update public.device_identity_settings set identity_min_firmware_version = '3.0.0';
select pg_temp.session('18000000-0000-4000-8000-00000000000b') as v_c \gset
select pg_temp.redeem_board('t18-att-fresh', :'v_c', 't18-x', 0, true, '2.0.0') ->> 'reason' as c_reason \gset
update public.device_identity_settings set identity_min_firmware_version = null;
select pg_temp.assert(:'c_reason' = 'firmware_too_old' and pg_temp.session_status(:'v_c') = 'awaiting_ap',
  'a fresh key with old firmware burnt the victim''s session: ' || :'c_reason');
select pg_temp.assert(pg_temp.event_count() = :events_before, 'the refusals on the victim''s session wrote events');

-- The victim's sessions all still work for the victim's own board.
select pg_temp.bind('18000000-0000-4000-8000-00000000000b', :'v_c', pg_temp.uid('t18-victim-2')) as bound \gset
select pg_temp.redeem_board('t18-victim-2', :'v_c', 't18-victim-2-token') ->> 'status' as v_c_ok \gset
select pg_temp.assert(:'v_c_ok' = 'claimed', 'legitimate path broken: the victim''s session did not work after the refusals: ' || :'v_c_ok');

-- ---------------------------------------------------------------------------
-- S4: the idempotent repeat needs the stored credential and a valid proof
-- ---------------------------------------------------------------------------

select pg_temp.session('18000000-0000-4000-8000-00000000000a') as s_rep \gset
select pg_temp.redeem_board('t18-a1', :'s_rep', 't18-token-rep', 0, false) ->> 'status' as rep_first \gset
select pg_temp.assert(:'rep_first' = 'claimed', 'setup: the claim to replay failed: ' || :'rep_first');
select pg_temp.redeem_board('t18-a1', :'s_rep', 't18-token-wrong', 0, false) ->> 'status' as rep_wrong_token \gset
select pg_temp.redeem(:'s_rep', :'uid_a1', 't18-token-rep', 0, null, repeat('0', 64)) ->> 'status' as rep_bad_proof \gset
select pg_temp.redeem(:'s_rep', :'uid_a1', 't18-token-rep', 0, pg_temp.khex('t18-attacker'),
  pg_temp.proof_k(pg_temp.k('t18-attacker'), :'uid_a1', :'s_rep', 't18-token-rep', 0)) ->> 'status' as rep_other_key \gset
select pg_temp.old_redeem(:'s_rep', :'uid_a1', 't18-token-rep') as rep_old_rpc \gset
select pg_temp.assert(
  :'rep_wrong_token' <> 'claimed' and :'rep_bad_proof' <> 'claimed' and :'rep_other_key' <> 'claimed' and :'rep_old_rpc' <> 'claimed',
  'a replay without the stored credential and a valid proof was answered claimed: '
    || concat_ws(', ', :'rep_wrong_token', :'rep_bad_proof', :'rep_other_key', :'rep_old_rpc')
);
select pg_temp.redeem_board('t18-a1', :'s_rep', 't18-token-rep', 0, false) ->> 'status' as rep_ok \gset
select pg_temp.assert(:'rep_ok' = 'claimed', 'the real replay was not answered claimed: ' || :'rep_ok');

-- ---------------------------------------------------------------------------
-- A recovery session is used up only by the board it names, even when the
-- account owns the board named instead (old RPC)
-- ---------------------------------------------------------------------------

select id as rv_a from public.register_factory_device('AO_T18_RV0A', 't18-rv-a') \gset
select id as rv_b from public.register_factory_device('AO_T18_RV0B', 't18-rv-b') \gset
select public.claim_device_for_user('18000000-0000-4000-8000-00000000000b', 'AO_T18_RV0A') is not null as claimed \gset
select public.claim_device_for_user('18000000-0000-4000-8000-00000000000b', 'AO_T18_RV0B') is not null as claimed \gset
select pg_temp.session('18000000-0000-4000-8000-00000000000b', 'recovery', :'rv_a') as rv_session \gset
select pg_temp.old_redeem(:'rv_session', 'AO_T18_RV0B', 'whatever') as rv_other \gset
select pg_temp.assert(:'rv_other' = 'awaiting_ap' and pg_temp.session_status(:'rv_session') = 'awaiting_ap',
  'naming another board the account owns failed its recovery session: ' || :'rv_other');
select pg_temp.old_redeem(:'rv_session', 'AO_T18_RV0A', 't18-rv-a') as rv_own \gset
select pg_temp.assert(:'rv_own' = 'claimed', 'legitimate path broken: the recovery session did not work for its own board: ' || :'rv_own');

rollback;
