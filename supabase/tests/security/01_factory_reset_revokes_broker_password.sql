-- R1 item 1. Adapted from audit run 1, v12 (report_device_factory_reset:
-- dropped-finalize-and-mqtt-revoke).
--
-- Fails if: a factory reset or a change of owner leaves the old broker
-- password in place, or a reset reported during "remove from account" does
-- not finish the removal.
-- Also checks the legitimate path: the reset board can claim again with a new
-- credential and gets a new broker password.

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

insert into auth.users (id, email, aud, role) values
  ('01000000-0000-4000-8000-00000000000a', 't01-owner@example.test', 'authenticated', 'authenticated'),
  ('01000000-0000-4000-8000-00000000000b', 't01-next-owner@example.test', 'authenticated', 'authenticated');

-- ---------------------------------------------------------------------------
-- Case 1: factory reset, then the same owner sets the board up again
-- ---------------------------------------------------------------------------

select id as device_1 from public.register_factory_device('AO_T01_0001', 't01-token-1') \gset
select public.claim_device_for_user('01000000-0000-4000-8000-00000000000a', 'AO_T01_0001') is not null as claimed \gset

select pg_temp.sign_in(null);
set local role anon;
select mqtt_password as password_before from public.issue_device_mqtt_credentials('AO_T01_0001', 't01-token-1') \gset
select recovery_state as reset_recovery_state from public.report_device_factory_reset('AO_T01_0001', 't01-token-1', 1) \gset
reset role;

select pg_temp.assert(:'reset_recovery_state' = 'needs_recovery', 'reset report should leave the board in needs_recovery');
select pg_temp.assert(
  (select count(*) from public.device_mqtt_credentials where device_id = :'device_1') = 0,
  'broker password survived a reported factory reset'
);
select pg_temp.assert(
  (select count(*) from public.list_active_device_mqtt_credentials() where mqtt_username = 'AO_T01_0001') = 0,
  'broker password sync would still export the pre-reset password'
);

-- The old credential is gone (behaviour kept from migration 20260420010000).
select pg_temp.sign_in(null);
set local role anon;
do $$
begin
  perform public.authenticate_device('AO_T01_0001', 't01-token-1');
  perform set_config('t01.old_token', 'accepted', true);
exception when others then
  perform set_config('t01.old_token', 'rejected: ' || sqlerrm, true);
end;
$$;
reset role;
select pg_temp.assert(
  current_setting('t01.old_token') = 'rejected: Device auth token is not registered.',
  'pre-reset credential should be cleared by the reset report, got: ' || current_setting('t01.old_token')
);

-- Legitimate path: the board claims again with its new credential.
select pg_temp.sign_in('01000000-0000-4000-8000-00000000000a');
set local role authenticated;
select claim_token as claim_1 from public.create_device_onboarding_session() \gset
reset role;

select pg_temp.sign_in(null);
set local role anon;
select status as redeem_status from public.redeem_device_onboarding_claim(:'claim_1', 'AO_T01_0001', null, '2.0.0', null, 't01-token-2', 1) \gset
select mqtt_password as password_after from public.issue_device_mqtt_credentials('AO_T01_0001', 't01-token-2') \gset
reset role;

select pg_temp.assert(:'redeem_status' = 'claimed', 'reset board could not claim again with its new credential');
select pg_temp.assert(:'password_after' <> :'password_before', 'the same broker password was issued again after a factory reset');

-- ---------------------------------------------------------------------------
-- Case 2: owner removes the board with a remote reset; the board reports it
-- ---------------------------------------------------------------------------

select id as device_2 from public.register_factory_device('AO_T01_0002', 't01-token-3') \gset
select public.claim_device_for_user('01000000-0000-4000-8000-00000000000a', 'AO_T01_0002') is not null as claimed \gset

select pg_temp.sign_in('01000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.remove_device_from_account_from_app(:'device_2', gen_random_uuid(), true) ->> 'mode' as removal_mode \gset
reset role;
select pg_temp.assert(:'removal_mode' = 'remote_reset_remove', 'setup: remote removal did not start');

select pg_temp.sign_in(null);
set local role anon;
select account_removal_state as state_after_report from public.report_device_factory_reset('AO_T01_0002', 't01-token-3', 1) \gset
reset role;

select pg_temp.assert(:'state_after_report' = 'removed', 'reset report did not finish the pending removal, state: ' || :'state_after_report');
select pg_temp.assert(
  (select board_id is null and account_removal_completion = 'device_confirmed' from public.devices where id = :'device_2'),
  'removed board is still attached to its history or not marked device_confirmed'
);
select pg_temp.assert(
  (select count(*) from public.device_memberships where device_id = :'device_2' and status = 'approved') = 0,
  'owner membership is still approved after the board confirmed its removal'
);

-- ---------------------------------------------------------------------------
-- Case 3: a different account takes over a board in the reset window
-- (the transfer rule itself is R2; here only the broker password matters)
-- ---------------------------------------------------------------------------

select id as device_3 from public.register_factory_device('AO_T01_0003', 't01-token-4') \gset
select public.claim_device_for_user('01000000-0000-4000-8000-00000000000a', 'AO_T01_0003') is not null as claimed \gset

select pg_temp.sign_in(null);
set local role anon;
select mqtt_password is not null as issued from public.issue_device_mqtt_credentials('AO_T01_0003', 't01-token-4') \gset
reset role;

update public.devices
set recovery_state = 'needs_recovery', last_factory_reset_at = now(), reset_epoch = 1
where id = :'device_3';

-- R2 removed the reset-window transfer (an owned board never changes
-- owner). Before R2 the transfer happens and must drop the broker password;
-- from R2 on it is refused and the owner keeps the board.
do $$
begin
  perform public.claim_device_for_user('01000000-0000-4000-8000-00000000000b', 'AO_T01_0003', null, null, null, 1);
  perform set_config('t01.transfer', 'done', true);
exception when raise_exception then
  perform set_config('t01.transfer', 'refused: ' || sqlerrm, true);
end;
$$;

select pg_temp.assert(
  case
    when to_regclass('public.device_identity_settings') is null then
      current_setting('t01.transfer') = 'done'
      and (select user_id from public.device_memberships where device_id = :'device_3' and role = 'owner' and status = 'approved')
        = '01000000-0000-4000-8000-00000000000b'
    else
      current_setting('t01.transfer') = 'refused: Device is already claimed by another owner.'
      and (select user_id from public.device_memberships where device_id = :'device_3' and role = 'owner' and status = 'approved')
        = '01000000-0000-4000-8000-00000000000a'
  end,
  'setup: unexpected transfer result: ' || current_setting('t01.transfer')
);
-- From R2 on, a board changes owner only after it leaves its owner
-- (removal or an operator release) and is claimed again. Do that here, so
-- the check below means the same before and after R2: once account B holds
-- the board, the broker password issued under account A is gone.
select (to_regclass('public.device_identity_settings') is not null) as r2 \gset
\if :r2
select
  set_config('request.jwt.claim.sub', '', true),
  set_config('request.jwt.claim.role', 'service_role', true),
  set_config('request.jwt.claims', '{"role":"service_role"}', true);
set local role service_role;
select public.operator_release_device(:'device_3', 'test: lost account', '01000000-0000-4000-8000-00000000000b') is not null as released \gset
reset role;
select pg_temp.sign_in('01000000-0000-4000-8000-00000000000b');
set local role authenticated;
select claim_token as new_owner_claim from public.create_device_onboarding_session() \gset
reset role;
select pg_temp.sign_in(null);
set local role anon;
select status as new_owner_status from public.redeem_device_onboarding_claim(:'new_owner_claim', 'AO_T01_0003', null, '2.0.0', null, 't01-token-5', 1) \gset
reset role;
select pg_temp.assert(:'new_owner_status' = 'claimed', 'setup: account B could not claim the released board: ' || :'new_owner_status');
\endif

select pg_temp.assert(
  (select user_id from public.device_memberships where device_id = :'device_3' and role = 'owner' and status = 'approved')
    = '01000000-0000-4000-8000-00000000000b',
  'setup: the board did not end up with account B'
);
select pg_temp.assert(
  (select count(*) from public.device_mqtt_credentials where device_id = :'device_3') = 0,
  'broker password survived a change of owner'
);

rollback;
