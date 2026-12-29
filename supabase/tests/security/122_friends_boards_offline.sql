-- Friends' boards that are offline (20270110100000).
--
-- Fails if: a friend can't see it; or anybody sees it whom the owner doesn't follow back or has blocked.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
  end if;
end;
$$;
create function pg_temp.u(p_number integer) returns uuid language sql immutable as $$ select ('12200000-0000-4000-8000-' || lpad(p_number::text, 12, '0'))::uuid; $$;
create function pg_temp.sign_in(p_user uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true),
    set_config('request.jwt.claim.role', case when p_user is null then 'service_role' else 'authenticated' end, true),
    set_config('request.jwt.claims', case when p_user is null then '{"role":"service_role"}'
      else jsonb_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
$$;
create function pg_temp.asks(p_user integer, p_function text) returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in(pg_temp.u(p_user));
  set local role authenticated;
  execute format('select public.%I()', p_function) into answer;
  reset role;
  perform pg_temp.sign_in(null);
  return answer;
end;
$$;

insert into auth.users (id, email) select pg_temp.u(number), 'test-offline-' || number || '@example.invalid' from generate_series(1, 3) number;
update public.community_settings set community_enabled = true, flash_quiet_hours_enforced = false where id;
update public.notification_settings set enabled = true, cheers = true, nudges = true;
select (now() at time zone 'UTC')::date as today \gset
select public.register_factory_device('AO_T122_' || number, 'AO_T122_' || number || '-token') from generate_series(1, 3) number;
do $$ begin
  for number in 1..3 loop
    perform public.claim_device_for_user(pg_temp.u(number), 'AO_T122_' || number);
    perform pg_temp.sign_in(pg_temp.u(number));
    perform public.set_my_boards_shown(true);
    perform pg_temp.sign_in(null);
  end loop;
  for number in 2..3 loop
    perform pg_temp.sign_in(pg_temp.u(number));
    perform public.follow_person(pg_temp.u(1));
    perform pg_temp.sign_in(pg_temp.u(1));
    perform public.follow_person(pg_temp.u(number));
    perform pg_temp.sign_in(null);
  end loop;
end $$;
update public.devices set timezone = 'UTC', day_reset_time = '00:00', weekly_target = 7, recipe_id = 'weekly_goal', recipe_engine = 1, last_seen_at = now(), flash_for_following = true
where hardware_uid like 'AO_T122_%';
select id as device, board_id as board from public.devices where hardware_uid = 'AO_T122_1' \gset
create function pg_temp.offline(p_user integer) returns jsonb language sql as $$ select pg_temp.asks(p_user, 'get_nudges') -> 'offline'; $$;
update public.notification_settings set nudges = false, nudge_trial = '{}';

select pg_temp.assert(pg_temp.offline(2) = '[]', 'a board that was just seen is offline');
update public.devices set last_seen_at = now() - interval '9 minutes' where id = :'device';
select pg_temp.assert(pg_temp.offline(2) = '[]', 'a short break counts as offline');
update public.devices set last_seen_at = now() - interval '11 minutes' where id = :'device';
select pg_temp.assert(pg_temp.offline(2) = jsonb_build_array(:'board'), 'a friend doesn''t see that it is offline, with nudges off');
select pg_temp.assert(pg_temp.offline(3) = jsonb_build_array(:'board'), 'the other friend doesn''t see it');
select pg_temp.assert(pg_temp.offline(1) = '[]', 'my own board is among my friends''');
savepoint offline;

-- Only while both follow each other, and nobody is blocked.
delete from public.device_memberships viewers using public.device_memberships owners
where viewers.user_id = pg_temp.u(1) and viewers.role = 'viewer' and owners.device_id = viewers.device_id and owners.role = 'owner' and owners.user_id = pg_temp.u(2);
select pg_temp.assert(pg_temp.offline(2) = '[]', 'somebody sees it whom the owner doesn''t follow');
rollback to offline;
select pg_temp.sign_in(pg_temp.u(1));
select public.block_user(pg_temp.u(2));
select pg_temp.sign_in(null);
select pg_temp.assert(pg_temp.offline(2) = '[]', 'somebody blocked sees it');
rollback to offline;

select pg_temp.assert(not has_function_privilege('authenticated', 'public.friends_boards_offline(uuid, timestamptz)', 'execute')
  and not has_function_privilege('anon', 'public.friends_boards_offline(uuid, timestamptz)', 'execute'), 'friends_boards_offline is open');

rollback;
