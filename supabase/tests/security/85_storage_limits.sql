-- One account can't fill the database or the file storage (20261222100700).
--
-- Fails if a signed-in account can write reward_artworks or device_day_events
-- directly, store long texts or a second picture, or start setups or day
-- events without end; or if the normal ways in stop working.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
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

-- Runs a statement and answers its error code, or null when it worked.
create function pg_temp.fails(p_sql text)
returns text language plpgsql as $$
begin
  execute p_sql;
  return null;
exception when others then
  return sqlstate;
end;
$$;

insert into auth.users (id, email, aud, role) values
  ('85000000-0000-4000-8000-00000000000a', 't85-owner@example.test', 'authenticated', 'authenticated');

select public.register_factory_device('AO_T85_BOARD', 't85-token');
select public.claim_device_for_user('85000000-0000-4000-8000-00000000000a', 'AO_T85_BOARD');
select id as device_id from public.devices where hardware_uid = 'AO_T85_BOARD' \gset
select set_config('t85.device', :'device_id', true);

select pg_temp.sign_in('85000000-0000-4000-8000-00000000000a');
set local role authenticated;

-- Direct writes
select pg_temp.assert(pg_temp.fails($q$insert into public.reward_artworks (owner_user_id, name, source) values (auth.uid(), 'x', 'custom')$q$) = '42501', 'reward_artworks takes direct inserts');
select pg_temp.assert(pg_temp.fails($q$insert into public.device_day_events (device_id, local_date, desired_state, source, history_era) values (current_setting('t85.device')::uuid, current_date, true, 'cloud', 1)$q$) = '42501', 'device_day_events takes direct inserts');
select pg_temp.assert(pg_temp.fails($q$select public.record_day_state_event(current_setting('t85.device')::uuid, current_date, true)$q$) = '42501', 'record_day_state_event is open to accounts');

-- Profile
insert into public.profiles (user_id, display_name, first_name, last_name)
values (auth.uid(), repeat('n', 1000000), repeat('f', 1000000), 'Doe')
on conflict (user_id) do update set display_name = excluded.display_name, first_name = excluded.first_name, last_name = excluded.last_name;
select pg_temp.assert(char_length(display_name) = 120 and char_length(first_name) = 60 and last_name = 'Doe', 'profile names keep long text') from public.profiles where user_id = auth.uid();
select pg_temp.assert(pg_temp.fails($q$update public.profiles set avatar_url = repeat('a', 1000000) where user_id = auth.uid()$q$) = '23514', 'a long avatar_url is stored');
select pg_temp.assert(pg_temp.fails($q$update public.profiles set avatar_url = 'https://example.test/storage/v1/object/public/profile-avatars/x/avatar?v=1' where user_id = auth.uid()$q$) is null, 'a normal avatar_url is refused');

-- Pictures
select pg_temp.assert(pg_temp.fails($q$insert into storage.objects (bucket_id, name) values ('profile-avatars', auth.uid()::text || '/avatar')$q$) is null, 'the picture of the app is refused');
select pg_temp.assert(pg_temp.fails($q$insert into storage.objects (bucket_id, name) values ('profile-avatars', auth.uid()::text || '/avatar2')$q$) = '42501', 'a second picture is stored');

-- Setups
do $$
begin
  for i in 1..60 loop
    perform public.create_device_onboarding_session(repeat('h', 100000));
  end loop;
end;
$$;
select pg_temp.assert(pg_temp.fails($q$select public.create_device_onboarding_session('addone-v1')$q$) = 'P0001', 'setups can be started without end');
select pg_temp.assert(max(char_length(hardware_profile_hint)) = 64, 'the setup hint keeps long text') from public.device_onboarding_sessions where user_id = auth.uid();

-- The board
select pg_temp.sign_in(null);
set local role anon;
select public.device_heartbeat('AO_T85_BOARD', 't85-token', repeat('9', 1000000), repeat('p', 1000000));
select public.device_heartbeat('AO_T85_BOARD', 't85-token', '1.0.1');
reset role;
select pg_temp.assert(firmware_version = '1.0.1' and char_length(hardware_profile) = 64, 'the heartbeat keeps long text') from public.devices where id = current_setting('t85.device')::uuid;

do $$
begin
  for i in 1..600 loop
    perform public.record_day_state_from_device('AO_T85_BOARD', 't85-token', current_date, i % 2 = 0, 't85-' || i);
  end loop;
end;
$$;
select pg_temp.assert(pg_temp.fails($q$select public.record_day_state_from_device('AO_T85_BOARD', 't85-token', current_date, true, 't85-last')$q$) = 'P0001', 'day events can be sent without end');

rollback;
