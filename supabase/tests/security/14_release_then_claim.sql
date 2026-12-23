-- R2 design test 13 (file 14). Removing a board records who may take it back
-- (devices.reclaim_user_id); account deletion does not; operator release
-- names an account.
--
-- Fails if: reclaim_user_id is taken from the actor or a revoked membership,
-- is set by account deletion, survives a claim, lets another account in
-- without proof and a bound session, or operator_release_device is open to
-- clients.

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
  ('14000000-0000-4000-8000-00000000000a', 't14-owner@example.test', 'authenticated', 'authenticated'),
  ('14000000-0000-4000-8000-00000000000b', 't14-next@example.test', 'authenticated', 'authenticated'),
  ('14000000-0000-4000-8000-00000000000c', 't14-viewer@example.test', 'authenticated', 'authenticated'),
  ('14000000-0000-4000-8000-00000000000d', 't14-leaving@example.test', 'authenticated', 'authenticated'),
  ('14000000-0000-4000-8000-00000000000e', 't14-support-case@example.test', 'authenticated', 'authenticated');

create function pg_temp.reclaim_of(p_uid text)
returns uuid language sql as $$
  select reclaim_user_id from public.devices where hardware_uid = p_uid;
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

-- ---------------------------------------------------------------------------
-- Removal from the app (account only): viewers revoked, reclaim = owner
-- ---------------------------------------------------------------------------

select pg_temp.register_board('14000000-0000-4000-8000-00000000000a', 't14-b1', 't14-token-1') ->> 'status' as reg \gset
select pg_temp.assert(:'reg' = 'claimed', 'setup: registration failed');
select pg_temp.uid('t14-b1') as uid1 \gset
select pg_temp.device_id(:'uid1') as dev1 \gset

insert into public.device_memberships (device_id, user_id, role, status, approved_by_user_id, approved_at)
values (:'dev1', '14000000-0000-4000-8000-00000000000c', 'viewer', 'approved', '14000000-0000-4000-8000-00000000000a', now());

select pg_temp.remove('14000000-0000-4000-8000-00000000000a', :'dev1', false) ->> 'status' as removed \gset
select pg_temp.assert(:'removed' = 'removed', 'setup: removal failed');
select pg_temp.assert(pg_temp.reclaim_of(:'uid1') = '14000000-0000-4000-8000-00000000000a', 'removal did not set reclaim_user_id to the owner');
select pg_temp.assert(
  (select count(*) from public.device_memberships where device_id = :'dev1' and status = 'approved') = 0,
  'removal left an approved membership (viewer or owner)'
);

-- The removing account re-claims without binding.
select pg_temp.session('14000000-0000-4000-8000-00000000000a') as back_claim \gset
select pg_temp.redeem_board('t14-b1', :'back_claim', 't14-token-2', 0, false) ->> 'status' as back \gset
select pg_temp.assert(:'back' = 'claimed', 'the account that removed the board could not claim it back without binding: ' || :'back');
select pg_temp.assert(pg_temp.reclaim_of(:'uid1') is null, 'a claim did not clear reclaim_user_id');

-- Removed again; now another account needs a proof and a bound session.
select pg_temp.remove('14000000-0000-4000-8000-00000000000a', :'dev1', false) ->> 'status' as removed \gset
select pg_temp.session('14000000-0000-4000-8000-00000000000b') as next_claim \gset
select pg_temp.redeem_board('t14-b1', :'next_claim', 't14-token-3', 0, false) ->> 'reason' as unbound \gset
select pg_temp.assert(:'unbound' = 'session_not_bound', 'another account claimed a removed board without a bound session: ' || :'unbound');
select pg_temp.bind('14000000-0000-4000-8000-00000000000b', :'next_claim', :'uid1') as bound \gset
select pg_temp.redeem(:'next_claim', :'uid1', 't14-token-3', 0, null, repeat('d', 64)) ->> 'reason' as no_proof \gset
select pg_temp.assert(:'no_proof' = 'identity_proof_invalid', 'another account claimed a removed board without the proof: ' || :'no_proof');
select pg_temp.redeem_board('t14-b1', :'next_claim', 't14-token-3', 0, false) ->> 'status' as next \gset
select pg_temp.assert(:'next' = 'claimed', 'legitimate path broken: a new holder with a bound session and the proof was refused: ' || :'next');
select pg_temp.assert(pg_temp.owner_of(:'uid1') = '14000000-0000-4000-8000-00000000000b', 'the new holder is not the owner');
select pg_temp.assert(pg_temp.reclaim_of(:'uid1') is null, 'the new holder''s claim did not clear reclaim_user_id');

-- ---------------------------------------------------------------------------
-- Remote-reset removal completed by the board's reset report (finalize is
-- called with a null actor): reclaim = the owner
-- ---------------------------------------------------------------------------

select pg_temp.register_board('14000000-0000-4000-8000-00000000000a', 't14-b2', 't14-token-b2') ->> 'status' as reg \gset
select pg_temp.uid('t14-b2') as uid2 \gset
select pg_temp.remove('14000000-0000-4000-8000-00000000000a', pg_temp.device_id(:'uid2'), true) ->> 'mode' as mode \gset
select pg_temp.assert(:'mode' = 'remote_reset_remove', 'setup: remote-reset removal not queued');
select pg_temp.sign_in(null) is not null as signed \gset
set local role anon;
select account_removal_state as after_report from public.report_device_factory_reset(:'uid2', 't14-token-b2', 1) \gset
reset role;
select pg_temp.assert(:'after_report' = 'removed', 'setup: the reset report did not finish the removal');
select pg_temp.assert(pg_temp.reclaim_of(:'uid2') = '14000000-0000-4000-8000-00000000000a', 'a removal finished by the reset report did not set reclaim_user_id to the owner');

-- ---------------------------------------------------------------------------
-- Account deletion, then the board's reset report: reclaim stays null
-- ---------------------------------------------------------------------------

select pg_temp.register_board('14000000-0000-4000-8000-00000000000d', 't14-b3', 't14-token-b3') ->> 'status' as reg \gset
select pg_temp.uid('t14-b3') as uid3 \gset
select
  set_config('request.jwt.claim.sub', '14000000-0000-4000-8000-00000000000d', true),
  set_config('request.jwt.claim.role', 'authenticated', true),
  set_config('request.jwt.claims', '{"sub":"14000000-0000-4000-8000-00000000000d","role":"authenticated","email":"t14-leaving@example.test"}', true);
set local role authenticated;
select public.request_account_deletion() ->> 'status' as deletion \gset
reset role;
select pg_temp.assert(:'deletion' = 'pending', 'setup: the deletion request was not recorded');
select pg_temp.sign_in(null) is not null as signed \gset
set local role anon;
select account_removal_state as deleted_after_report from public.report_device_factory_reset(:'uid3', 't14-token-b3', 1) \gset
reset role;
select pg_temp.assert(:'deleted_after_report' = 'removed', 'setup: the reset report did not finish the deletion''s removal');
select pg_temp.assert(pg_temp.reclaim_of(:'uid3') is null, 'account deletion set reclaim_user_id');

-- And at the 7-day mark instead of a report.
select pg_temp.register_board('14000000-0000-4000-8000-00000000000a', 't14-b4', 't14-token-b4') ->> 'status' as reg \gset
select pg_temp.device_id(pg_temp.uid('t14-b4')) as dev4 \gset
select public.hold_devices_for_account_deletion('14000000-0000-4000-8000-00000000000a') is not null as held \gset
select public.finalize_devices_for_account_deletion('14000000-0000-4000-8000-00000000000a') as finalized \gset
select pg_temp.assert(pg_temp.reclaim_of(pg_temp.uid('t14-b4')) is null, 'account deletion at the 7-day mark set reclaim_user_id');

-- ---------------------------------------------------------------------------
-- The one-time backfill: the most recently revoked owner, skipped (never
-- replaced by an earlier owner) while that user has an open deletion request
-- ---------------------------------------------------------------------------

select id as bf_open from public.register_factory_device('AO_T14_BF01', 't14-bf-1') \gset
select id as bf_ok from public.register_factory_device('AO_T14_BF02', 't14-bf-2') \gset
select id as bf_two from public.register_factory_device('AO_T14_BF03', 't14-bf-3') \gset
select id as bf_two_deleting from public.register_factory_device('AO_T14_BF04', 't14-bf-4') \gset
update public.devices set account_removal_state = 'removed' where id in (:'bf_open', :'bf_ok', :'bf_two', :'bf_two_deleting');
insert into public.device_memberships (device_id, user_id, role, status, created_at, updated_at) values
  (:'bf_open', '14000000-0000-4000-8000-00000000000d', 'owner', 'revoked', now() - interval '9 days', now() - interval '2 days'),
  (:'bf_ok', '14000000-0000-4000-8000-00000000000b', 'owner', 'revoked', now() - interval '9 days', now() - interval '2 days'),
  -- e removed it last; b owned it before.
  (:'bf_two', '14000000-0000-4000-8000-00000000000b', 'owner', 'revoked', now() - interval '300 days', now() - interval '200 days'),
  (:'bf_two', '14000000-0000-4000-8000-00000000000e', 'owner', 'revoked', now() - interval '100 days', now() - interval '3 days'),
  -- d (open deletion request) removed it last; b owned it before.
  (:'bf_two_deleting', '14000000-0000-4000-8000-00000000000b', 'owner', 'revoked', now() - interval '300 days', now() - interval '200 days'),
  (:'bf_two_deleting', '14000000-0000-4000-8000-00000000000d', 'owner', 'revoked', now() - interval '100 days', now() - interval '3 days');
select public.backfill_device_reclaim_user_ids() as backfilled \gset
select pg_temp.assert(pg_temp.reclaim_of('AO_T14_BF02') = '14000000-0000-4000-8000-00000000000b', 'the backfill did not set the single revoked owner');
select pg_temp.assert(pg_temp.reclaim_of('AO_T14_BF01') is null, 'the backfill used a user with an open deletion request');
select pg_temp.assert(pg_temp.reclaim_of('AO_T14_BF03') = '14000000-0000-4000-8000-00000000000e', 'the backfill did not pick the most recently revoked owner');
select pg_temp.assert(pg_temp.reclaim_of('AO_T14_BF04') is null, 'the backfill fell back to an earlier owner when the last one is being deleted');

-- ---------------------------------------------------------------------------
-- operator_release_device: service role only, sets the named account
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('14000000-0000-4000-8000-00000000000b') is not null as signed \gset
set local role authenticated;
do $$
begin
  perform public.operator_release_device(pg_temp.device_id(pg_temp.uid('t14-b1')), 'self-service', '14000000-0000-4000-8000-00000000000b');
  perform set_config('t14.client_release', 'allowed', true);
exception when insufficient_privilege then
  perform set_config('t14.client_release', 'denied', true);
end;
$$;
reset role;
select pg_temp.assert(current_setting('t14.client_release') = 'denied', 'a client can call operator_release_device');
select pg_temp.assert(
  not has_function_privilege('anon', 'public.operator_release_device(uuid, text, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.operator_release_device(uuid, text, uuid)', 'execute')
  and has_function_privilege('service_role', 'public.operator_release_device(uuid, text, uuid)', 'execute'),
  'operator_release_device grants are wrong'
);

select pg_temp.as_service() is not null as service \gset
set local role service_role;
select reclaim_user_id as released_to from public.operator_release_device(
  pg_temp.device_id(pg_temp.uid('t14-b1')), 'lost-account case 14', '14000000-0000-4000-8000-00000000000e') \gset
reset role;
select pg_temp.assert(:'released_to' = '14000000-0000-4000-8000-00000000000e', 'operator release did not set the named account');
select pg_temp.assert(pg_temp.owner_of(:'uid1') is null, 'operator release left an owner');
select pg_temp.assert(pg_temp.event_count('released') = 1, 'operator release did not write one event');

select pg_temp.session('14000000-0000-4000-8000-00000000000e') as support_claim \gset
select pg_temp.redeem_board('t14-b1', :'support_claim', 't14-token-4', 0, false) ->> 'status' as support \gset
select pg_temp.assert(:'support' = 'claimed', 'the named account could not claim the released board without binding: ' || :'support');

-- ---------------------------------------------------------------------------
-- A replacement restore leaves the source board ownerless with the owner as
-- its reclaim account, so shipped firmware can add it back
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, aud, role) values
  ('14000000-0000-4000-8000-0000000000f1', 't14-restore@example.test', 'authenticated', 'authenticated');
select id as rs_src from public.register_factory_device('AO_T14_RSRC', 't14-rs-src') \gset
select id as rs_tgt from public.register_factory_device('AO_T14_RTGT', 't14-rs-tgt') \gset
select public.claim_device_for_user('14000000-0000-4000-8000-0000000000f1', 'AO_T14_RSRC') is not null as claimed \gset
select public.claim_device_for_user('14000000-0000-4000-8000-0000000000f1', 'AO_T14_RTGT') is not null as claimed \gset
select board_id as rs_board from public.devices where id = :'rs_src' \gset
select pg_temp.sign_in('14000000-0000-4000-8000-0000000000f1') is not null as signed \gset
set local role authenticated;
select public.restore_owned_board_to_device_from_app(:'rs_tgt', :'rs_board') is not null as restored \gset
reset role;
select pg_temp.assert(
  pg_temp.owner_of('AO_T14_RSRC') is null and pg_temp.reclaim_of('AO_T14_RSRC') = '14000000-0000-4000-8000-0000000000f1',
  'a replacement restore did not leave the source board reclaimable by its owner'
);
-- Shipped firmware (old RPC), a new credential: the owner adds it back.
select pg_temp.session('14000000-0000-4000-8000-0000000000f1') as rs_claim \gset
select pg_temp.old_redeem(:'rs_claim', 'AO_T14_RSRC', 't14-rs-src-2') as rs_back \gset
select pg_temp.assert(:'rs_back' = 'claimed' and pg_temp.owner_of('AO_T14_RSRC') = '14000000-0000-4000-8000-0000000000f1',
  'the owner could not add the source board back after a replacement restore: ' || :'rs_back');
select pg_temp.assert(pg_temp.reclaim_of('AO_T14_RSRC') is null, 'the claim did not clear reclaim_user_id');

rollback;
