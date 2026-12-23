-- Board modes, third review (P6.2). A snapshot without settings.recipe_caps
-- from a board already known to have a recipe engine, still on the same
-- firmware, does not lower the engine or turn the owner's Simple choice
-- back into Weekly goal. Other firmware (an older version reported by
-- heartbeat) without the key does, as before.
--
-- Fails if: one snapshot without recipe_caps sets recipe_engine to 0 or
-- rewrites a Simple era while the firmware is unchanged; or a board that
-- now runs other firmware and sends no recipe_caps keeps its engine.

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

create function pg_temp.upload(p_revision integer, p_settings jsonb)
returns void language plpgsql as $$
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.upload_device_runtime_snapshot('AO_T64_0001', 't64-token', p_revision,
    date_trunc('week', current_date)::date, (current_date - date_trunc('week', current_date)::date),
    (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)), p_settings);
  reset role;
end;
$$;

create function pg_temp.heartbeat(p_version text)
returns void language plpgsql as $$
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.device_heartbeat('AO_T64_0001', 't64-token', p_version);
  reset role;
end;
$$;

insert into auth.users (id, email, aud, role) values
  ('64000000-0000-4000-8000-00000000000a', 't64-owner@example.test', 'authenticated', 'authenticated');
select id as device_id from public.register_factory_device('AO_T64_0001', 't64-token') \gset
select public.claim_device_for_user('64000000-0000-4000-8000-00000000000a', 'AO_T64_0001') is not null as claimed \gset
select board_id from public.devices where id = :'device_id' \gset

select pg_temp.heartbeat('2.0.0');
select pg_temp.upload(1, jsonb_build_object('recipe', public.board_recipe_for_id('weekly_goal'), 'recipe_caps', 1, 'weekly_target', 3));
select pg_temp.assert(
  (select recipe_engine = 1 and recipe_engine_firmware_version = '2.0.0' from public.devices where id = :'device_id'),
  'setup: the engine and its firmware version were not recorded');

-- The owner picks Simple.
select pg_temp.sign_in('64000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.update_active_habit_metadata_from_app(:'device_id', 'Run', null, null, '{}'::jsonb) ->> 'recipe_id' as chosen \gset
reset role;
select pg_temp.assert(:'chosen' = 'simple', 'setup: the switch to Simple failed: ' || :'chosen');

-- Same firmware, a snapshot without recipe_caps (a partial settings object).
select pg_temp.upload(2, '{"brightness": 20}'::jsonb);
select pg_temp.assert(
  (select recipe from public.board_habit_eras where board_id = :'board_id' and history_era = 1) = public.board_recipe_for_id('simple')
  and (select recipe_engine from public.devices where id = :'device_id') = 1,
  format('a snapshot without recipe_caps flipped the choice: era %s, engine %s',
    (select recipe ->> 'id' from public.board_habit_eras where board_id = :'board_id' and history_era = 1),
    (select recipe_engine from public.devices where id = :'device_id')));

-- The board now runs older firmware without modes: it is engine 0 and the
-- cloud mirrors Weekly goal, as before.
select pg_temp.heartbeat('1.4.0');
select pg_temp.upload(3, '{"brightness": 20}'::jsonb);
select pg_temp.assert(
  (select recipe_engine from public.devices where id = :'device_id') = 0
  and (select recipe ->> 'id' from public.board_habit_eras where board_id = :'board_id' and history_era = 1) = 'weekly_goal'
  and (select recipe_id from public.devices where id = :'device_id') = 'weekly_goal',
  'a board on other firmware without recipe_caps kept its recipe engine');

-- Back on modes firmware, recipe_caps again: recorded with the new version.
select pg_temp.heartbeat('2.1.0');
select pg_temp.upload(4, jsonb_build_object('recipe', public.board_recipe_for_id('weekly_goal'), 'recipe_caps', 1));
select pg_temp.assert(
  (select recipe_engine = 1 and recipe_engine_firmware_version = '2.1.0' from public.devices where id = :'device_id'),
  'recipe_caps did not record the engine again with the current firmware');

rollback;
