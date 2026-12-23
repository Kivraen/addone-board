-- R1 items 5 (photo deleted with the account) and 6. Adapted from audit
-- run 1, v13 (scrub_user_for_pending_deletion: ownerless-device-keeps-live-
-- token) and v09 (account-deletion: avatar-object-not-removed).
--
-- Fails if: after an account deletion request the user's board is left
-- ownerless and "active" (claimable by ID); someone who does not hold the
-- board's credential can claim it during the 7 days; the board cannot pull
-- its factory reset any more; the removal is not finished when the board
-- reports the reset, or at the 7-day mark for a board that stayed offline;
-- the old credential still works after that; the photo object stays; or a
-- board the user merely used to own loses its current owner.
-- Also checks the legitimate path: the request itself succeeds, the profile
-- is blanked, the account is banned, and the nightly job removes the account.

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

-- R2 closed the first claim of an AO_ board nobody owns
-- (legacy_claim_closed). The claim steps below that exercise R1's credential
-- rules on such a board run under the supervised bench switch that reopens
-- that path, and only those steps. Before R2 this does nothing.
create function pg_temp.bench(p_on boolean)
returns void language plpgsql as $$
begin
  if to_regclass('public.device_identity_settings') is not null then
    execute 'update public.device_identity_settings set legacy_ownerless_claim_enabled = $1' using p_on;
  end if;
end;
$$;

insert into auth.users (id, email, aud, role) values
  ('06000000-0000-4000-8000-00000000000a', 't06-leaving@example.test', 'authenticated', 'authenticated'),
  ('06000000-0000-4000-8000-00000000000b', 't06-viewer@example.test', 'authenticated', 'authenticated'),
  ('06000000-0000-4000-8000-00000000000c', 't06-next-owner@example.test', 'authenticated', 'authenticated'),
  ('06000000-0000-4000-8000-00000000000d', 't06-claimant@example.test', 'authenticated', 'authenticated');

insert into public.profiles (user_id, display_name)
values ('06000000-0000-4000-8000-00000000000a', 'Leaving User')
on conflict (user_id) do update set display_name = excluded.display_name;
update public.profiles
set avatar_url = 'https://example.test/storage/v1/object/public/profile-avatars/06000000-0000-4000-8000-00000000000a/avatar'
where user_id = '06000000-0000-4000-8000-00000000000a';

-- Board 1: owned by the leaving user, shared with a viewer, online, with history.
select id as device_1 from public.register_factory_device('AO_T06_0001', 't06-token-1') \gset
select (public.claim_device_for_user('06000000-0000-4000-8000-00000000000a', 'AO_T06_0001')).board_id as board_1 \gset
insert into public.device_memberships (device_id, user_id, role, status, approved_by_user_id, approved_at)
values (:'device_1', '06000000-0000-4000-8000-00000000000b', 'viewer', 'approved', '06000000-0000-4000-8000-00000000000a', now());

-- Board 3: also owned by the leaving user; it stays offline for good.
select id as device_3 from public.register_factory_device('AO_T06_0003', 't06-token-3') \gset
select (public.claim_device_for_user('06000000-0000-4000-8000-00000000000a', 'AO_T06_0003')).board_id as board_3 \gset

-- Board 2: the leaving user owned it once; it now belongs to someone else.
select id as device_2 from public.register_factory_device('AO_T06_0002', 't06-token-2') \gset
select public.claim_device_for_user('06000000-0000-4000-8000-00000000000c', 'AO_T06_0002') is not null as claimed \gset
insert into public.device_memberships (device_id, user_id, role, status, approved_by_user_id, approved_at)
values (:'device_2', '06000000-0000-4000-8000-00000000000a', 'owner', 'revoked', '06000000-0000-4000-8000-00000000000a', now() - interval '30 days');

select jsonb_agg('[true,true,false,false,false,false,false]'::jsonb) as board_days from generate_series(1, 21) \gset
select date_trunc('week', current_date)::date as week_start \gset

select pg_temp.sign_in(null);
set local role anon;
select revision as uploaded_revision
from public.upload_device_runtime_snapshot('AO_T06_0001', 't06-token-1', 3, :'week_start', 0, :'board_days') \gset
select mqtt_password is not null as broker_password_issued from public.issue_device_mqtt_credentials('AO_T06_0001', 't06-token-1') \gset
select mqtt_password is not null as broker_password_issued from public.issue_device_mqtt_credentials('AO_T06_0003', 't06-token-3') \gset
reset role;

select pg_temp.sign_in('06000000-0000-4000-8000-00000000000a');
set local role authenticated;
insert into storage.objects (bucket_id, name) values ('profile-avatars', '06000000-0000-4000-8000-00000000000a/avatar');
reset role;

-- ---------------------------------------------------------------------------
-- The user deletes their account from the app
-- ---------------------------------------------------------------------------

select
  set_config('request.jwt.claim.sub', '06000000-0000-4000-8000-00000000000a', true),
  set_config('request.jwt.claim.role', 'authenticated', true),
  set_config('request.jwt.claims', '{"sub":"06000000-0000-4000-8000-00000000000a","role":"authenticated","email":"t06-leaving@example.test"}', true);
set local role authenticated;
select public.request_account_deletion() ->> 'status' as request_status \gset
reset role;

select pg_temp.assert(:'request_status' = 'pending', 'legitimate path broken: the deletion request was not recorded');
select pg_temp.assert(
  (select display_name = 'Former AddOne user' and avatar_url is null from public.profiles where user_id = '06000000-0000-4000-8000-00000000000a'),
  'legitimate path broken: the profile was not blanked'
);
select pg_temp.assert(
  (select banned_until > now() from auth.users where id = '06000000-0000-4000-8000-00000000000a'),
  'legitimate path broken: the account was not banned for the grace period'
);

-- Nobody owns the boards any more, and they are not left "active".
select pg_temp.assert(
  (select count(*) from public.devices where id in (:'device_1', :'device_3') and account_removal_state = 'pending_device_reset') = 2,
  'the deleted account''s board is "' || (select account_removal_state from public.devices where id = :'device_1')
    || '" right after the request; expected pending_device_reset (not claimable by ID, still able to pull its reset)'
);
select pg_temp.assert(
  (select bool_and(account_removal_deadline_at between now() + interval '6 days 23 hours' and now() + interval '7 days 1 hour')
   from public.devices where id in (:'device_1', :'device_3')),
  'the pending removal does not end at the account''s 7-day mark'
);
select pg_temp.assert(
  (select count(*) from public.device_memberships where device_id in (:'device_1', :'device_3')) = 0,
  'memberships of the deleted account''s boards were kept'
);
select pg_temp.assert(
  (select count(*) from public.device_share_codes where device_id in (:'device_1', :'device_3') and is_active) = 0,
  'the deleted account''s board still has an active share code'
);

-- The promise in the app: an offline board runs the reset when it reconnects.
-- That needs the credential and the broker password to survive until then.
select pg_temp.assert(
  (select count(*) from public.device_mqtt_credentials where device_id in (:'device_1', :'device_3')) = 2,
  'the board lost its broker password at request time, so it cannot receive the reset'
);
select pg_temp.sign_in(null);
set local role anon;
do $$
declare
  pulled_reset integer := 0;
begin
  select count(*) into pulled_reset
  from public.pull_device_commands('AO_T06_0001', 't06-token-1') commands
  where commands.kind = 'factory_reset';
  perform set_config('t06.pulled_reset', pulled_reset::text, true);
exception when others then
  perform set_config('t06.pulled_reset', 'error: ' || sqlerrm, true);
end;
$$;
reset role;
select pg_temp.assert(
  current_setting('t06.pulled_reset') = '1',
  'the board could not pull its factory reset after the deletion request (' || current_setting('t06.pulled_reset') || ')'
);

-- During the 7 days: an account that does not hold the board's credential
-- cannot take the ownerless board, with a made-up credential or with none.
select pg_temp.bench(true) is not null as bench \gset
select pg_temp.sign_in('06000000-0000-4000-8000-00000000000d');
set local role authenticated;
select claim_token as grab_claim_1 from public.create_device_onboarding_session() \gset
reset role;
select pg_temp.sign_in(null);
set local role anon;
select status as grab_status_1 from public.redeem_device_onboarding_claim(:'grab_claim_1', 'AO_T06_0003', null, '2.0.0', null, 't06-made-up-token', 0) \gset
reset role;
select pg_temp.sign_in('06000000-0000-4000-8000-00000000000d');
set local role authenticated;
select claim_token as grab_claim_2 from public.create_device_onboarding_session() \gset
reset role;
select pg_temp.sign_in(null);
set local role anon;
select status as grab_status_2 from public.redeem_device_onboarding_claim(:'grab_claim_2', 'AO_T06_0003', null, '2.0.0', null, null, 0) \gset
reset role;
select pg_temp.bench(false) is not null as bench \gset
-- R1 answered "failed". Under R2 an unbound session of an account that does
-- not own the board is left as it was (a refusal never burns a session it
-- cannot be shown to belong to); either way the board is not claimed.
select pg_temp.assert(
  :'grab_status_1' in ('failed', 'awaiting_ap') and :'grab_status_2' in ('failed', 'awaiting_ap'),
  'an account without the board''s credential claimed the deleted account''s board during the 7 days ('
    || :'grab_status_1' || ', ' || :'grab_status_2' || ')'
);
select pg_temp.assert(
  (select count(*) from public.device_memberships where device_id = :'device_3' and status = 'approved') = 0
  and (select board_id from public.devices where id = :'device_3') = :'board_3'::uuid,
  'the refused claim still changed the board'
);

-- ---------------------------------------------------------------------------
-- Board 1 reconnects, runs the reset and reports it: removal finished
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(null);
set local role anon;
select account_removal_state as reported_state from public.report_device_factory_reset('AO_T06_0001', 't06-token-1', 1) \gset
reset role;

select pg_temp.assert(:'reported_state' = 'removed', 'the removal was not finished when the board reported its reset: ' || :'reported_state');
select pg_temp.assert(
  (select account_removal_completion = 'device_confirmed' and board_id is null from public.devices where id = :'device_1'),
  'the reset board is still attached to the deleted account''s history'
);
select pg_temp.assert(
  (select count(*) from public.device_mqtt_credentials where device_id = :'device_1') = 0,
  'the reset board kept its broker password'
);

select pg_temp.sign_in(null);
set local role anon;
do $$
begin
  perform public.authenticate_device('AO_T06_0001', 't06-token-1');
  perform set_config('t06.old_token', 'accepted', true);
exception when others then
  perform set_config('t06.old_token', 'rejected', true);
end;
$$;
reset role;
select pg_temp.assert(current_setting('t06.old_token') = 'rejected', 'the reset board still authenticates with its old credential');

-- The photo is gone.
select pg_temp.assert(
  (select count(*) from storage.objects where bucket_id = 'profile-avatars' and name like '06000000-0000-4000-8000-00000000000a/%') = 0,
  'the photo object was kept after the account deletion request'
);

-- The board the user only used to own is untouched.
select pg_temp.assert(
  (select user_id from public.device_memberships where device_id = :'device_2' and role = 'owner' and status = 'approved')
    = '06000000-0000-4000-8000-00000000000c',
  'deleting an account removed the current owner of a board the user only used to own'
);
select pg_temp.assert(
  (select account_removal_state = 'active' and board_id is not null from public.devices where id = :'device_2'),
  'deleting an account detached a board that belongs to someone else'
);

-- ---------------------------------------------------------------------------
-- Someone else sets board 1 up later. A copy of the old credential must not
-- be able to upload into their account.
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('06000000-0000-4000-8000-00000000000d');
set local role authenticated;
select claim_token as next_claim from public.create_device_onboarding_session() \gset
reset role;
select pg_temp.bench(true) is not null as bench \gset

select pg_temp.sign_in(null);
set local role anon;
select status as next_status from public.redeem_device_onboarding_claim(:'next_claim', 'AO_T06_0001', null, '2.0.0', null, 't06-token-after-reset', 0) \gset
reset role;
select pg_temp.bench(false) is not null as bench \gset
select pg_temp.assert(:'next_status' = 'claimed', 'legitimate path broken: a board that finished its reset could not be set up again');

select set_config('t06.board_days', :'board_days', true) is not null as stored \gset
select set_config('t06.week_start', :'week_start', true) is not null as stored \gset

select pg_temp.sign_in(null);
set local role anon;
do $$
begin
  perform public.upload_device_runtime_snapshot('AO_T06_0001', 't06-token-1', 9, current_setting('t06.week_start')::date, 0,
    current_setting('t06.board_days')::jsonb);
  perform set_config('t06.old_upload', 'accepted', true);
exception when others then
  perform set_config('t06.old_upload', 'rejected', true);
end;
$$;
reset role;

select pg_temp.assert(
  current_setting('t06.old_upload') = 'rejected',
  'the previous owner''s board uploaded its history into the new owner''s account with the old credential'
);
select pg_temp.assert(
  (select board_id from public.devices where id = :'device_1') is distinct from :'board_1'::uuid,
  'the new owner inherited the deleted account''s history'
);

-- ---------------------------------------------------------------------------
-- Board 3 never comes back. The nightly job finishes its removal at the
-- 7-day mark and completes the deletion.
-- ---------------------------------------------------------------------------

update public.account_deletion_requests
set last_requested_at = now() - interval '8 days'
where user_id = '06000000-0000-4000-8000-00000000000a';

select public.process_pending_account_deletions() as processed \gset

select pg_temp.assert(:processed >= 1, 'legitimate path broken: the nightly job did not process the request');
select pg_temp.assert(
  (select count(*) from auth.users where id = '06000000-0000-4000-8000-00000000000a') = 0,
  'legitimate path broken: the account was not removed after the grace period'
);
select pg_temp.assert(
  (select account_removal_state = 'removed' and account_removal_completion = 'timeout' and board_id is null
   from public.devices where id = :'device_3'),
  'the offline board was not detached at the 7-day mark: state "'
    || (select account_removal_state from public.devices where id = :'device_3') || '"'
);
select pg_temp.assert(
  (select count(*) from public.device_mqtt_credentials where device_id = :'device_3') = 0,
  'the offline board kept its broker password after the 7-day mark'
);

select pg_temp.sign_in(null);
set local role anon;
do $$
begin
  perform public.upload_device_runtime_snapshot('AO_T06_0003', 't06-token-3', 9, current_setting('t06.week_start')::date, 0,
    current_setting('t06.board_days')::jsonb);
  perform set_config('t06.offline_upload', 'accepted', true);
exception when others then
  perform set_config('t06.offline_upload', 'rejected', true);
end;
$$;
reset role;
select pg_temp.assert(
  current_setting('t06.offline_upload') = 'rejected',
  'the offline board still uploads with its old credential after the 7-day mark'
);

select pg_temp.assert(
  (select user_id from public.device_memberships where device_id = :'device_1' and role = 'owner' and status = 'approved')
    = '06000000-0000-4000-8000-00000000000d',
  'completing the old deletion disturbed the board''s new owner'
);

rollback;
