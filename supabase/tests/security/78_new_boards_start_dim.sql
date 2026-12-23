-- New boards start dim, with automatic brightness off (20261222100500).
--
-- Fails if: a new row starts bright or with the light sensor on; changing
-- one setting sends the board brightness settings the owner did not touch;
-- or what the board itself reports is not kept.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
  end if;
end;
$$;

insert into auth.users (id, email, aud, role) values
  ('78000000-0000-4000-8000-00000000000a', 't78-owner@example.test', 'authenticated', 'authenticated');

select id as board from public.register_factory_device('AO_T78_0001', 't78-token') \gset
select public.claim_device_for_user('78000000-0000-4000-8000-00000000000a', 'AO_T78_0001') \g /dev/null

select pg_temp.assert(
  (select brightness = 25 and not ambient_auto from public.devices where id = :'board'),
  'a new board does not start at 25% with the light sensor off');

-- The first settings change, before the first snapshot.
select
  set_config('request.jwt.claim.sub', '78000000-0000-4000-8000-00000000000a', true),
  set_config('request.jwt.claim.role', 'authenticated', true),
  set_config('request.jwt.claims', '{"sub":"78000000-0000-4000-8000-00000000000a","role":"authenticated"}', true) \g /dev/null
set local role authenticated;
select public.apply_device_settings_from_app(:'board', '{"timezone":"Europe/Kyiv"}', gen_random_uuid()) \g /dev/null
reset role;
select pg_temp.assert(
  (select count(*) = 1 and bool_and(payload ? 'timezone' and not payload ?| array['ambient_auto', 'brightness'])
   from public.device_commands where device_id = :'board' and kind = 'apply_device_settings'),
  'changing the time zone also sent brightness settings');

-- A board that has been used brighter, with a sensor.
select set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', 'anon', true),
  set_config('request.jwt.claims', '{"role":"anon"}', true) \g /dev/null
set local role anon;
select public.upload_device_runtime_snapshot('AO_T78_0001', 't78-token', 1,
  date_trunc('week', current_date)::date, current_date - date_trunc('week', current_date)::date,
  (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
  '{"ambient_auto":true,"brightness":80}', null, null, now()) \g /dev/null
reset role;
select pg_temp.assert(
  (select brightness = 80 and ambient_auto from public.devices where id = :'board'),
  'the board''s own setting was not kept');

rollback;
