-- Community follow-ups (20261216110000): the stored 18+ confirmation for
-- joining and the owner's per-board flash switch.
--
-- Fails if: with join_requires_age_confirmation on, a join without
-- p_age_confirmed = true goes through or counts a handle attempt; the
-- setting is not on by default (community second review); the
-- confirmation time is not stored, or can be set or changed by a client
-- directly; a two-argument join changes while the setting is off; another
-- person (or an anonymous caller) can flip a board's flash switch; the
-- switch is not rate-limited; the old join_community(text, text) overload is
-- left behind; grants differ from the C1 client RPCs.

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

create function pg_temp.try_as(p_user uuid, p_sql text)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.sign_in(p_user);
  if p_user is null then
    set local role anon;
  else
    set local role authenticated;
  end if;
  begin
    execute p_sql into result;
    result := coalesce(result, 'ok');
  exception when others then
    result := 'error ' || sqlstate || ': ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

insert into auth.users (id, email, aud, role) values
  ('50000000-0000-4000-8000-00000000000a', 't50-a@example.test', 'authenticated', 'authenticated'),
  ('50000000-0000-4000-8000-00000000000b', 't50-b@example.test', 'authenticated', 'authenticated'),
  ('50000000-0000-4000-8000-00000000000c', 't50-c@example.test', 'authenticated', 'authenticated');

-- ---------------------------------------------------------------------------
-- Age confirmation
-- ---------------------------------------------------------------------------

-- Community second review: on by default.
select pg_temp.assert(
  (select join_requires_age_confirmation from public.community_settings) is true,
  'join_requires_age_confirmation is not on by default'
);

-- Off: a two-argument join works as before and stores no confirmation.
update public.community_settings set join_requires_age_confirmation = false;
select pg_temp.try_as('50000000-0000-4000-8000-00000000000c', $$select public.join_community('t50_c', 'C')::text$$) as join_c \gset
select pg_temp.assert((:'join_c')::jsonb ->> 'status' = 'ok', 'a two-argument join failed while the setting is off: ' || :'join_c');
select pg_temp.assert(
  (select community_age_confirmed_at from public.profiles where user_id = '50000000-0000-4000-8000-00000000000c') is null,
  'a join without confirmation stored a confirmation time'
);

update public.community_settings set join_requires_age_confirmation = true;

select count(*) as handle_attempts_before from public.community_actions
where user_id = '50000000-0000-4000-8000-00000000000a' and action = 'handle' \gset
select pg_temp.try_as('50000000-0000-4000-8000-00000000000a', $$select public.join_community('t50_a', 'A')::text$$) as join_missing \gset
select pg_temp.try_as('50000000-0000-4000-8000-00000000000a', $$select public.join_community('t50_a', 'A', false)::text$$) as join_false \gset
select pg_temp.assert(
  (:'join_missing')::jsonb = '{"status":"age_confirmation_required"}'::jsonb
  and (:'join_false')::jsonb = '{"status":"age_confirmation_required"}'::jsonb,
  'a join without the age confirmation was not refused: ' || :'join_missing' || ' / ' || :'join_false'
);
select pg_temp.assert(
  (select community_joined_at is null and username is null from public.profiles where user_id = '50000000-0000-4000-8000-00000000000a')
  and (select count(*) from public.community_actions where user_id = '50000000-0000-4000-8000-00000000000a' and action = 'handle') = :handle_attempts_before,
  'a refused join changed the profile or counted a handle attempt'
);

select pg_temp.try_as('50000000-0000-4000-8000-00000000000a', $$select public.join_community('t50_a', 'A', true)::text$$) as join_ok \gset
select pg_temp.assert(
  (:'join_ok')::jsonb ->> 'status' = 'ok'
  and (:'join_ok')::jsonb ->> 'community_age_confirmed_at' is not null
  and (select community_age_confirmed_at is not null and community_joined_at is not null
       from public.profiles where user_id = '50000000-0000-4000-8000-00000000000a'),
  'a confirmed join did not store the confirmation time: ' || :'join_ok'
);

-- A client cannot write the confirmation itself.
select pg_temp.try_as('50000000-0000-4000-8000-00000000000b',
  $$update public.profiles set community_age_confirmed_at = now() where user_id = '50000000-0000-4000-8000-00000000000b' returning 'updated'$$) as direct_set \gset
select pg_temp.try_as('50000000-0000-4000-8000-00000000000a',
  $$update public.profiles set community_age_confirmed_at = null where user_id = '50000000-0000-4000-8000-00000000000a' returning 'updated'$$) as direct_clear \gset
select pg_temp.assert(
  (select community_age_confirmed_at from public.profiles where user_id = '50000000-0000-4000-8000-00000000000b') is null
  and (select community_age_confirmed_at from public.profiles where user_id = '50000000-0000-4000-8000-00000000000a') is not null,
  'a client set or cleared its age confirmation directly: ' || :'direct_set' || ' / ' || :'direct_clear'
);

select pg_temp.try_as(null, $$select public.join_community('t50_anon', 'Anon', true)::text$$) as join_anon \gset
select pg_temp.assert(:'join_anon' like 'error 42501%', 'an anonymous caller could call join_community: ' || :'join_anon');

select pg_temp.assert(
  (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'join_community') = 1
  and (select pg_get_function_identity_arguments('public.join_community(text, text, boolean)'::regprocedure)) = 'p_handle text, p_display_name text, p_age_confirmed boolean',
  'join_community has another definition or an unexpected signature'
);

-- ---------------------------------------------------------------------------
-- Owner's per-board flash switch
-- ---------------------------------------------------------------------------

select id as a_device from public.register_factory_device('AO_T50_000A', 't50-a') \gset
select public.claim_device_for_user('50000000-0000-4000-8000-00000000000a', 'AO_T50_000A') is not null as claimed \gset
select board_id as a_board from public.devices where id = :'a_device' \gset

select pg_temp.try_as('50000000-0000-4000-8000-00000000000b',
  format('select public.set_board_flash_for_followers(%L, false)::text', :'a_board')) as other_switch \gset
select pg_temp.try_as(null,
  format('select public.set_board_flash_for_followers(%L, false)::text', :'a_board')) as anon_switch \gset
select pg_temp.assert(:'other_switch' like '%Board not found.%', 'another person flipped the board''s flash switch: ' || :'other_switch');
select pg_temp.assert(:'anon_switch' like 'error 42501%', 'an anonymous caller could call set_board_flash_for_followers: ' || :'anon_switch');
select pg_temp.assert((select flash_for_following from public.devices where id = :'a_device'), 'a refused switch changed the board');

select pg_temp.try_as('50000000-0000-4000-8000-00000000000a',
  format('select public.set_board_flash_for_followers(%L, false)::text', :'a_board')) as own_off \gset
select pg_temp.assert(
  (:'own_off')::jsonb = jsonb_build_object('board_id', :'a_board', 'flash_for_following', false)
  and (select flash_for_following from public.devices where id = :'a_device') is false,
  'the owner could not turn the board''s flash switch off: ' || :'own_off'
);
select pg_temp.try_as('50000000-0000-4000-8000-00000000000a',
  format('select public.set_board_flash_for_followers(%L, null)::text', :'a_board')) as own_null \gset
select pg_temp.assert(:'own_null' like '%required%', 'a null switch value was accepted: ' || :'own_null');

-- Rate limit: shared with set_follow_flash (flash_setting_changes_per_hour).
update public.community_settings set flash_setting_changes_per_hour = 2;
select pg_temp.try_as('50000000-0000-4000-8000-00000000000a',
  format('select public.set_board_flash_for_followers(%L, true)::text', :'a_board')) as own_on \gset
select pg_temp.try_as('50000000-0000-4000-8000-00000000000a',
  format('select public.set_board_flash_for_followers(%L, false)::text', :'a_board')) as own_limited \gset
select pg_temp.assert(:'own_on' not like 'error%', 'the second change in the hour was refused: ' || :'own_on');
select pg_temp.assert(:'own_limited' like 'error 54000: rate_limited', 'the flash switch has no rate limit: ' || :'own_limited');
select pg_temp.assert((select flash_for_following from public.devices where id = :'a_device'), 'a rate-limited switch changed the board');

select pg_temp.assert(
  has_function_privilege('authenticated', 'public.set_board_flash_for_followers(uuid, boolean)', 'execute')
  and has_function_privilege('service_role', 'public.set_board_flash_for_followers(uuid, boolean)', 'execute')
  and not has_function_privilege('anon', 'public.set_board_flash_for_followers(uuid, boolean)', 'execute')
  and has_function_privilege('authenticated', 'public.join_community(text, text, boolean)', 'execute')
  and not has_function_privilege('anon', 'public.join_community(text, text, boolean)', 'execute'),
  'join_community or set_board_flash_for_followers grants differ from the C1 client RPCs'
);

rollback;
