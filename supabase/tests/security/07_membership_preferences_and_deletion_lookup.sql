-- R1 item 7. Adapted from audit run 1, v08 (device_memberships_update_for_
-- self_or_owner: owner-edits-viewer-celebration-prefs) and v10
-- (is_email_pending_deletion: anon-email-oracle).
--
-- Fails if: a board owner can change a viewer's celebration or reminder
-- settings with a direct update, or the pre-sign-in deletion lookup returns
-- anything beyond a yes/no.
-- Also checks the legitimate paths: a viewer changes their own celebration
-- settings through the app's call, an owner changes their own reminder with
-- the app's direct update, and the sign-in screen still gets its answer.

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
  ('07000000-0000-4000-8000-00000000000a', 't07-owner@example.test', 'authenticated', 'authenticated'),
  ('07000000-0000-4000-8000-00000000000b', 't07-viewer@example.test', 'authenticated', 'authenticated'),
  ('07000000-0000-4000-8000-00000000000c', 'T07-Leaving@Example.test', 'authenticated', 'authenticated'),
  ('07000000-0000-4000-8000-00000000000d', 't07-active@example.test', 'authenticated', 'authenticated');

select id as device_id from public.register_factory_device('AO_T07_0001', 't07-token') \gset
select public.claim_device_for_user('07000000-0000-4000-8000-00000000000a', 'AO_T07_0001') is not null as claimed \gset

insert into public.device_memberships (device_id, user_id, role, status, approved_by_user_id, approved_at)
values (:'device_id', '07000000-0000-4000-8000-00000000000b', 'viewer', 'approved', '07000000-0000-4000-8000-00000000000a', now())
returning id as viewer_membership \gset

-- ---------------------------------------------------------------------------
-- Legitimate: the viewer switches celebrations off through the app's call
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('07000000-0000-4000-8000-00000000000b');
set local role authenticated;
select celebration_enabled as viewer_choice
from public.set_shared_board_celebration_preferences(
  p_device_id => :'device_id',
  p_membership_id => :'viewer_membership',
  p_enabled => false,
  p_transition => 'column_wipe',
  p_transition_speed => 'balanced',
  p_dwell_seconds => 15
) \gset
reset role;

select pg_temp.assert(:'viewer_choice' = 'f', 'legitimate path broken: a viewer could not switch their own celebrations off');

-- ---------------------------------------------------------------------------
-- Attack: the owner switches them back on with a direct update
-- ---------------------------------------------------------------------------

select set_config('t07.viewer_membership', :'viewer_membership', true) is not null as stored \gset

select pg_temp.sign_in('07000000-0000-4000-8000-00000000000a');
set local role authenticated;
do $$
declare
  changed integer;
begin
  update public.device_memberships
  set celebration_enabled = true, celebration_dwell_seconds = 60, celebration_transition = 'matrix_rain'
  where id = current_setting('t07.viewer_membership')::uuid;
  get diagnostics changed = row_count;
  perform set_config('t07.owner_update', 'changed ' || changed || ' row(s)', true);
exception when others then
  perform set_config('t07.owner_update', 'refused: ' || sqlstate, true);
end;
$$;
do $$
declare
  changed integer;
begin
  update public.device_memberships
  set reminder_enabled = true, reminder_time = '06:00'
  where id = current_setting('t07.viewer_membership')::uuid;
  get diagnostics changed = row_count;
  perform set_config('t07.owner_reminder_update', 'changed ' || changed || ' row(s)', true);
exception when others then
  perform set_config('t07.owner_reminder_update', 'refused: ' || sqlstate, true);
end;
$$;
reset role;

select pg_temp.assert(
  current_setting('t07.owner_update') = 'refused: 42501',
  'an owner changed a viewer''s celebration settings with a direct update: ' || current_setting('t07.owner_update')
);
select pg_temp.assert(
  current_setting('t07.owner_reminder_update') = 'refused: 42501',
  'an owner changed a viewer''s reminder settings with a direct update: ' || current_setting('t07.owner_reminder_update')
);
select pg_temp.assert(
  (select not celebration_enabled and celebration_dwell_seconds = 15 and celebration_transition = 'column_wipe' and not reminder_enabled
   from public.device_memberships where id = :'viewer_membership'),
  'the viewer''s settings were changed'
);

-- ---------------------------------------------------------------------------
-- Legitimate: the owner updates the reminder on their own row (the app's
-- updateMembershipReminder), and the relationship columns stay protected
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('07000000-0000-4000-8000-00000000000a');
set local role authenticated;
with updated as (
  update public.device_memberships
  set reminder_enabled = true, reminder_time = '07:30'
  where device_id = :'device_id'
    and user_id = '07000000-0000-4000-8000-00000000000a'
    and role = 'owner'
    and status = 'approved'
  returning 1
)
select count(*) as own_reminder_rows from updated \gset
do $$
begin
  update public.device_memberships
  set role = 'owner'
  where id = current_setting('t07.viewer_membership')::uuid;
  perform set_config('t07.role_update', 'changed', true);
exception when others then
  perform set_config('t07.role_update', 'refused: ' || sqlstate, true);
end;
$$;
reset role;

select pg_temp.assert(:own_reminder_rows = 1, 'legitimate path broken: an owner cannot update their own reminder');
select pg_temp.assert(current_setting('t07.role_update') = 'refused: 42501', 'the relationship columns are no longer protected');

-- ---------------------------------------------------------------------------
-- Pending-deletion lookup before sign-in: a yes/no and nothing else
-- ---------------------------------------------------------------------------

insert into public.account_deletion_requests (user_id, requested_email, last_requested_at)
values ('07000000-0000-4000-8000-00000000000c', 't07-leaving@example.test', now() - interval '2 days');

select pg_temp.sign_in(null);
set local role anon;
select public.is_email_pending_deletion('t07-leaving@example.test') as pending_answer \gset
select public.is_email_pending_deletion('t07-active@example.test') as active_answer \gset
select public.is_email_pending_deletion('t07-nobody@example.test') as unknown_answer \gset
select public.is_email_pending_deletion('   ') as blank_answer \gset
reset role;

select pg_temp.assert(
  (:'pending_answer')::jsonb ->> 'pending' = 'true',
  'legitimate path broken: the sign-in screen is not told the account is pending deletion'
);
select pg_temp.assert(
  (:'pending_answer')::jsonb = '{"pending": true}'::jsonb,
  'the lookup tells an anonymous caller more than yes/no: ' || :'pending_answer'
);
select pg_temp.assert(
  (:'active_answer')::jsonb = '{"pending": false}'::jsonb
  and (:'unknown_answer')::jsonb = '{"pending": false}'::jsonb
  and (:'blank_answer')::jsonb = '{"pending": false}'::jsonb,
  'an active account and an unknown address should both answer {"pending": false}'
);

rollback;
