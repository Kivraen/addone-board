-- Community second review (decision). join_requires_age_confirmation is on
-- by default. A re-join asks again only if no confirmation is stored: a
-- person who confirmed once, left and comes back joins without the box; a
-- person who joined while the setting was off (no confirmation stored) is
-- asked when they come back with it on.
--
-- Fails if: the default is off; a first join without confirmation goes
-- through; a re-join of someone with a stored confirmation is refused, or
-- moves the stored time; a re-join of someone without one goes through
-- without confirmation.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.try_as(p_user uuid, p_sql text)
returns text language plpgsql as $$
declare
  result text;
begin
  perform set_config('request.jwt.claim.sub', p_user::text, true),
    set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    execute p_sql into result;
  exception when others then
    result := 'error ' || sqlstate || ': ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

select pg_temp.assert(
  (select column_default from information_schema.columns
   where table_schema = 'public' and table_name = 'community_settings' and column_name = 'join_requires_age_confirmation') = 'true'
  and (select join_requires_age_confirmation from public.community_settings),
  'join_requires_age_confirmation is not on by default');

insert into auth.users (id, email, aud, role) values
  ('61000000-0000-4000-8000-00000000000a', 't61-a@example.test', 'authenticated', 'authenticated'),
  ('61000000-0000-4000-8000-00000000000b', 't61-b@example.test', 'authenticated', 'authenticated');

-- a: first join without the box is refused; with it, it goes through.
select pg_temp.try_as('61000000-0000-4000-8000-00000000000a', $$select public.join_community('t61_a', 'A') ->> 'status'$$) as a_first_missing \gset
select pg_temp.try_as('61000000-0000-4000-8000-00000000000a', $$select public.join_community('t61_a', 'A', true) ->> 'status'$$) as a_first \gset
select community_age_confirmed_at as a_confirmed_at from public.profiles where user_id = '61000000-0000-4000-8000-00000000000a' \gset
select pg_temp.assert(:'a_first_missing' = 'age_confirmation_required' and :'a_first' = 'ok',
  format('first join: without=%s with=%s', :'a_first_missing', :'a_first'));

-- a leaves (the confirmation stays) and comes back without the box.
update public.profiles set community_age_confirmed_at = community_age_confirmed_at - interval '30 days'
where user_id = '61000000-0000-4000-8000-00000000000a';
select community_age_confirmed_at as a_confirmed_at from public.profiles where user_id = '61000000-0000-4000-8000-00000000000a' \gset
select pg_temp.try_as('61000000-0000-4000-8000-00000000000a', $$select public.leave_community() ->> 'status'$$) as a_left \gset
select pg_temp.try_as('61000000-0000-4000-8000-00000000000a', $$select public.join_community('t61_a', 'A') ->> 'status'$$) as a_rejoin \gset
select pg_temp.assert(:'a_left' = 'ok' and :'a_rejoin' = 'ok',
  format('a re-join with a stored confirmation asked again: left=%s rejoin=%s', :'a_left', :'a_rejoin'));
select pg_temp.assert(
  (select community_age_confirmed_at from public.profiles where user_id = '61000000-0000-4000-8000-00000000000a') = (:'a_confirmed_at')::timestamptz,
  'a re-join moved the stored confirmation time');

-- b joined while the setting was off: nothing stored. Back with it on, b
-- is asked.
update public.community_settings set join_requires_age_confirmation = false;
select pg_temp.try_as('61000000-0000-4000-8000-00000000000b', $$select public.join_community('t61_b', 'B') ->> 'status'$$) as b_first \gset
select pg_temp.try_as('61000000-0000-4000-8000-00000000000b', $$select public.leave_community() ->> 'status'$$) as b_left \gset
update public.community_settings set join_requires_age_confirmation = true;
select pg_temp.try_as('61000000-0000-4000-8000-00000000000b', $$select public.join_community('t61_b', 'B') ->> 'status'$$) as b_rejoin_missing \gset
select pg_temp.try_as('61000000-0000-4000-8000-00000000000b', $$select public.join_community('t61_b', 'B', true) ->> 'status'$$) as b_rejoin \gset
select pg_temp.assert(:'b_first' = 'ok' and :'b_left' = 'ok' and :'b_rejoin_missing' = 'age_confirmation_required' and :'b_rejoin' = 'ok'
  and (select community_age_confirmed_at is not null from public.profiles where user_id = '61000000-0000-4000-8000-00000000000b'),
  format('a re-join without a stored confirmation: first=%s left=%s without=%s with=%s', :'b_first', :'b_left', :'b_rejoin_missing', :'b_rejoin'));

rollback;
