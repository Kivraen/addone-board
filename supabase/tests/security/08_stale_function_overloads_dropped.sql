-- R1 item 8. From audit run 1, hardening notes: three function versions that
-- nothing calls were still executable by client roles.
--
-- Fails if: any of the three stale versions still exists.
-- Also checks the legitimate path: the versions the app calls are still
-- there, still callable by a signed-in user, and a call that leaves out the
-- newer arguments now resolves instead of being ambiguous.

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

select pg_temp.assert(
  to_regprocedure('public.set_shared_board_celebration_preferences(uuid, uuid, boolean, text)') is null,
  'stale 4-argument set_shared_board_celebration_preferences still exists'
);
select pg_temp.assert(
  to_regprocedure('public.update_active_habit_metadata_from_app(uuid, text, text, integer)') is null,
  'stale 4-argument update_active_habit_metadata_from_app still exists'
);
select pg_temp.assert(
  (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'set_day_state_from_app') = 0,
  'stale set_day_state_from_app still exists'
);

select pg_temp.assert(
  has_function_privilege('authenticated', 'public.set_shared_board_celebration_preferences(uuid, uuid, boolean, text, text, integer)', 'execute')
  and has_function_privilege('authenticated', 'public.update_active_habit_metadata_from_app(uuid, text, text, integer, jsonb)', 'execute')
  and (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'request_day_state_from_app') = 1,
  'legitimate path broken: a function the app calls is missing or not executable'
);

-- A call with only the four older arguments used to match two versions.
insert into auth.users (id, email, aud, role) values
  ('08000000-0000-4000-8000-00000000000a', 't08-owner@example.test', 'authenticated', 'authenticated'),
  ('08000000-0000-4000-8000-00000000000b', 't08-viewer@example.test', 'authenticated', 'authenticated');

select id as device_id from public.register_factory_device('AO_T08_0001', 't08-token') \gset
select public.claim_device_for_user('08000000-0000-4000-8000-00000000000a', 'AO_T08_0001') is not null as claimed \gset
insert into public.device_memberships (device_id, user_id, role, status, approved_by_user_id, approved_at)
values (:'device_id', '08000000-0000-4000-8000-00000000000b', 'viewer', 'approved', '08000000-0000-4000-8000-00000000000a', now())
returning id as viewer_membership \gset

select pg_temp.sign_in('08000000-0000-4000-8000-00000000000b');
set local role authenticated;
select celebration_enabled as four_argument_result
from public.set_shared_board_celebration_preferences(
  p_device_id => :'device_id',
  p_membership_id => :'viewer_membership',
  p_enabled => false,
  p_transition => 'column_wipe'
) \gset
reset role;

select pg_temp.assert(:'four_argument_result' = 'f', 'legitimate path broken: the four-argument call no longer works');

rollback;
