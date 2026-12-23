-- Board modes. Only the two v1 recipes and the exact day log shape are
-- accepted; anything else is refused and changes nothing.
--
-- Fails if: a validator accepts something outside the contract or refuses
-- the contract's own examples, or a snapshot with a bad recipe, recipe_caps,
-- anchor_date, day_log or week target is stored or touches the board.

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

-- ---------------------------------------------------------------------------
-- Validators against the contract text
-- ---------------------------------------------------------------------------

select pg_temp.assert(
  public.board_recipe_is_valid('{"v":1,"id":"simple","step":"day","mark":"toggle","layout":{"rows":8,"block":8,"align":"anchor"},"goal":null}')
  and public.board_recipe_is_valid('{"v":1,"id":"weekly_goal","step":"day","mark":"toggle","layout":{"rows":7,"block":7,"align":"monday"},"goal":{"per":"week"}}')
  -- key order and whitespace do not matter
  and public.board_recipe_is_valid('{ "goal": null, "layout": {"align":"anchor","block":8,"rows":8}, "mark":"toggle", "step":"day", "id":"simple", "v":1 }'),
  'legitimate path broken: a contract recipe is refused'
);

select coalesce(string_agg(bad.label, ', '), '') as accepted_recipes
from (values
  ('null', null::jsonb),
  ('json null', 'null'::jsonb),
  ('array', '[]'::jsonb),
  ('empty', '{}'::jsonb),
  ('unknown id', '{"v":1,"id":"streak","step":"day","mark":"toggle","layout":{"rows":8,"block":8,"align":"anchor"},"goal":null}'),
  ('v 2', '{"v":2,"id":"simple","step":"day","mark":"toggle","layout":{"rows":8,"block":8,"align":"anchor"},"goal":null}'),
  ('v 1.0', '{"v":1.0,"id":"simple","step":"day","mark":"toggle","layout":{"rows":8,"block":8,"align":"anchor"},"goal":null}'),
  ('v string', '{"v":"1","id":"simple","step":"day","mark":"toggle","layout":{"rows":8,"block":8,"align":"anchor"},"goal":null}'),
  ('extra key', '{"v":1,"id":"simple","step":"day","mark":"toggle","layout":{"rows":8,"block":8,"align":"anchor"},"goal":null,"x":1}'),
  ('missing goal', '{"v":1,"id":"simple","step":"day","mark":"toggle","layout":{"rows":8,"block":8,"align":"anchor"}}'),
  ('simple with a goal', '{"v":1,"id":"simple","step":"day","mark":"toggle","layout":{"rows":8,"block":8,"align":"anchor"},"goal":{"per":"week"}}'),
  ('weekly without a goal', '{"v":1,"id":"weekly_goal","step":"day","mark":"toggle","layout":{"rows":7,"block":7,"align":"monday"},"goal":null}'),
  ('mixed layout', '{"v":1,"id":"simple","step":"day","mark":"toggle","layout":{"rows":7,"block":7,"align":"monday"},"goal":null}'),
  ('extra layout key', '{"v":1,"id":"simple","step":"day","mark":"toggle","layout":{"rows":8,"block":8,"align":"anchor","x":0},"goal":null}'),
  ('rows 9', '{"v":1,"id":"simple","step":"day","mark":"toggle","layout":{"rows":9,"block":8,"align":"anchor"},"goal":null}'),
  ('mark set', '{"v":1,"id":"simple","step":"day","mark":"set","layout":{"rows":8,"block":8,"align":"anchor"},"goal":null}'),
  ('step week', '{"v":1,"id":"simple","step":"week","mark":"toggle","layout":{"rows":8,"block":8,"align":"anchor"},"goal":null}'),
  ('goal per day', '{"v":1,"id":"weekly_goal","step":"day","mark":"toggle","layout":{"rows":7,"block":7,"align":"monday"},"goal":{"per":"day"}}'),
  ('goal extra key', '{"v":1,"id":"weekly_goal","step":"day","mark":"toggle","layout":{"rows":7,"block":7,"align":"monday"},"goal":{"per":"week","n":3}}'),
  ('id upper case', '{"v":1,"id":"SIMPLE","step":"day","mark":"toggle","layout":{"rows":8,"block":8,"align":"anchor"},"goal":null}'),
  ('too large', ('{"v":1,"id":"simple","step":"day","mark":"toggle","layout":{"rows":8,"block":8,"align":"anchor"},"goal":null,"pad":"' || repeat('x', 300) || '"}')::jsonb)
) as bad(label, recipe)
where public.board_recipe_is_valid(bad.recipe) is not false \gset
select pg_temp.assert(:'accepted_recipes' = '', 'board_recipe_is_valid accepts: ' || :'accepted_recipes');

select pg_temp.assert(
  public.day_log_json_is_valid(null)
  and public.day_log_json_is_valid('{"end":"2026-12-13","n":168,"bits":"000000000000000000000000000000000000000000"}')
  and public.day_log_json_is_valid('{"bits":"0123456789abcdef0123456789abcdef0123456789","n":168,"end":"2024-02-29"}'),
  'legitimate path broken: a contract day log is refused'
);

select coalesce(string_agg(bad.label, ', '), '') as accepted_day_logs
from (values
  ('json null', 'null'::jsonb),
  ('array', '[]'::jsonb),
  ('empty', '{}'::jsonb),
  ('n 167', '{"end":"2026-12-13","n":167,"bits":"000000000000000000000000000000000000000000"}'::jsonb),
  ('n 168.0', '{"end":"2026-12-13","n":168.0,"bits":"000000000000000000000000000000000000000000"}'),
  ('n string', '{"end":"2026-12-13","n":"168","bits":"000000000000000000000000000000000000000000"}'),
  ('bits upper case', '{"end":"2026-12-13","n":168,"bits":"00000000000000000000000000000000000000000A"}'),
  ('bits 40', '{"end":"2026-12-13","n":168,"bits":"0000000000000000000000000000000000000000"}'),
  ('bits 44', '{"end":"2026-12-13","n":168,"bits":"00000000000000000000000000000000000000000000"}'),
  ('bits not hex', '{"end":"2026-12-13","n":168,"bits":"00000000000000000000000000000000000000000g"}'),
  ('bits number', '{"end":"2026-12-13","n":168,"bits":0}'),
  ('extra key', '{"end":"2026-12-13","n":168,"bits":"000000000000000000000000000000000000000000","x":1}'),
  ('missing end', '{"n":168,"bits":"000000000000000000000000000000000000000000"}'),
  ('end not a date', '{"end":"2026-02-30","n":168,"bits":"000000000000000000000000000000000000000000"}'),
  ('end other format', '{"end":"13.12.2026","n":168,"bits":"000000000000000000000000000000000000000000"}'),
  ('end with time', '{"end":"2026-12-13T00:00:00Z","n":168,"bits":"000000000000000000000000000000000000000000"}'),
  ('end number', '{"end":20261213,"n":168,"bits":"000000000000000000000000000000000000000000"}')
) as bad(label, day_log)
where public.day_log_json_is_valid(bad.day_log) is not false \gset
select pg_temp.assert(:'accepted_day_logs' = '', 'day_log_json_is_valid accepts: ' || :'accepted_day_logs');

select pg_temp.assert(
  public.runtime_week_targets_json_is_valid(null)
  and public.runtime_week_targets_json_is_valid((select jsonb_agg(0) from generate_series(1, 21)))
  and public.runtime_week_targets_json_is_valid((select jsonb_agg(w % 8) from generate_series(1, 21) as w))
  and not public.runtime_week_targets_json_is_valid((select jsonb_agg(8) from generate_series(1, 21)))
  and not public.runtime_week_targets_json_is_valid((select jsonb_agg(-1) from generate_series(1, 21)))
  and not public.runtime_week_targets_json_is_valid((select jsonb_agg(1.5) from generate_series(1, 21)))
  and not public.runtime_week_targets_json_is_valid((select jsonb_agg(3) from generate_series(1, 20)))
  -- the old validator is unchanged for its other callers
  and not public.week_targets_json_is_valid((select jsonb_agg(0) from generate_series(1, 21))),
  'week target validators do not match the contract'
);

-- The habit's recipe column refuses anything else too.
do $$
begin
  insert into public.board_habit_eras (board_id, history_era, habit_name, weekly_target, recipe)
  values (gen_random_uuid(), 1, 'x', 3, '{"v":1,"id":"other"}');
  perform set_config('t42.era_recipe', 'stored', true);
exception when others then
  perform set_config('t42.era_recipe', 'rejected', true);
end;
$$;
select pg_temp.assert(current_setting('t42.era_recipe') = 'rejected', 'board_habit_eras stored an unknown recipe');

-- ---------------------------------------------------------------------------
-- Snapshots with bad values
-- ---------------------------------------------------------------------------

insert into auth.users (id, email, aud, role) values
  ('42000000-0000-4000-8000-00000000000a', 't42-owner@example.test', 'authenticated', 'authenticated');
select id as device_id from public.register_factory_device('AO_T42_0001', 't42-token') \gset
select public.claim_device_for_user('42000000-0000-4000-8000-00000000000a', 'AO_T42_0001') is not null as claimed \gset

select date_trunc('week', current_date)::date as week_start \gset
select (current_date - date_trunc('week', current_date)::date) as today_row \gset
select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) as board_days from generate_series(1, 21) \gset

-- One good snapshot first.
select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot(
  p_hardware_uid => 'AO_T42_0001', p_device_auth_token => 't42-token', p_revision => 1,
  p_current_week_start => :'week_start', p_today_row => :today_row, p_board_days => :'board_days',
  p_settings => jsonb_build_object('recipe', public.board_recipe_for_id('simple'), 'recipe_caps', 1, 'anchor_date', current_date::text),
  p_week_targets => (select jsonb_agg(0) from generate_series(1, 21)),
  p_day_log => jsonb_build_object('end', current_date::text, 'n', 168, 'bits', repeat('0', 42))) \gset
reset role;

select count(*) as day_states_before from public.device_day_states where device_id = :'device_id' \gset

create temp table t42_cases (label text, settings jsonb, week_targets jsonb, day_log jsonb);
insert into t42_cases values
  ('unknown recipe', jsonb_build_object('recipe', '{"v":1,"id":"streak"}'::jsonb, 'recipe_caps', 1), null, null),
  ('recipe as a string', jsonb_build_object('recipe', 'simple', 'recipe_caps', 1), null, null),
  ('recipe with an extra key', jsonb_build_object('recipe', public.board_recipe_for_id('simple') || '{"x":1}', 'recipe_caps', 1), null, null),
  ('recipe_caps string', jsonb_build_object('recipe_caps', '1'), null, null),
  ('recipe_caps negative', jsonb_build_object('recipe_caps', -1), null, null),
  ('recipe_caps fraction', jsonb_build_object('recipe_caps', 1.5), null, null),
  ('recipe_caps huge', jsonb_build_object('recipe_caps', 100000), null, null),
  ('anchor not a date', jsonb_build_object('recipe_caps', 1, 'anchor_date', '2026-02-30'), null, null),
  ('anchor other format', jsonb_build_object('recipe_caps', 1, 'anchor_date', '13/12/2026'), null, null),
  ('recipe_fallback string', jsonb_build_object('recipe_caps', 1, 'recipe_fallback', 'yes'), null, null),
  ('week target 8', '{}', (select jsonb_agg(8) from generate_series(1, 21)), null),
  ('week target -1', '{}', (select jsonb_agg(-1) from generate_series(1, 21)), null),
  ('day log n 167', '{}', null, jsonb_build_object('end', current_date::text, 'n', 167, 'bits', repeat('0', 42))),
  ('day log upper case', '{}', null, jsonb_build_object('end', current_date::text, 'n', 168, 'bits', repeat('F', 42))),
  ('day log short', '{}', null, jsonb_build_object('end', current_date::text, 'n', 168, 'bits', repeat('0', 40))),
  ('day log extra key', '{}', null, jsonb_build_object('end', current_date::text, 'n', 168, 'bits', repeat('0', 42), 'x', 1)),
  ('day log as an array', '{}', null, '[]'::jsonb),
  -- end must be the board's today (current_week_start + today_row)
  ('day log end yesterday', '{}', null, jsonb_build_object('end', (current_date - 1)::text, 'n', 168, 'bits', repeat('f', 42))),
  ('day log end next week', '{}', null, jsonb_build_object('end', (current_date + 7)::text, 'n', 168, 'bits', repeat('f', 42)));

grant select on t42_cases to anon;
select pg_temp.sign_in(null);
set local role anon;
do $$
declare
  test_case record;
  stored text := '';
begin
  for test_case in select * from t42_cases loop
    begin
      perform public.upload_device_runtime_snapshot(
        p_hardware_uid => 'AO_T42_0001', p_device_auth_token => 't42-token', p_revision => 2,
        p_current_week_start => date_trunc('week', current_date)::date,
        p_today_row => current_date - date_trunc('week', current_date)::date,
        p_board_days => (select jsonb_agg('[true,true,true,true,true,true,true]'::jsonb) from generate_series(1, 21)),
        p_settings => test_case.settings, p_week_targets => test_case.week_targets, p_day_log => test_case.day_log);
      stored := stored || test_case.label || ', ';
    exception when others then
      null;
    end;
  end loop;
  perform set_config('t42.stored', stored, true);
end;
$$;
reset role;

select pg_temp.assert(current_setting('t42.stored') = '', 'snapshots with bad values were stored: ' || current_setting('t42.stored'));
select pg_temp.assert(
  (select last_runtime_revision = 1 and recipe_id = 'simple' and recipe_engine = 1 from public.devices where id = :'device_id')
  and (select count(*) from public.device_runtime_snapshots where device_id = :'device_id') = 1
  and (select count(*) from public.device_day_states where device_id = :'device_id') = :day_states_before
  and not exists (select 1 from public.device_day_states where device_id = :'device_id' and is_done),
  'a refused snapshot changed the board'
);

-- A board token that is wrong is refused before anything else matters.
select pg_temp.sign_in(null);
set local role anon;
do $$
begin
  perform public.upload_device_runtime_snapshot(
    p_hardware_uid => 'AO_T42_0001', p_device_auth_token => 'not-the-token', p_revision => 3,
    p_current_week_start => date_trunc('week', current_date)::date,
    p_today_row => current_date - date_trunc('week', current_date)::date,
    p_board_days => (select jsonb_agg('[true,true,true,true,true,true,true]'::jsonb) from generate_series(1, 21)),
    p_settings => '{}'::jsonb,
    p_day_log => jsonb_build_object('end', current_date::text, 'n', 168, 'bits', repeat('f', 42)));
  perform set_config('t42.wrong_token', 'stored', true);
exception when others then
  perform set_config('t42.wrong_token', 'rejected', true);
end;
$$;
reset role;
select pg_temp.assert(current_setting('t42.wrong_token') = 'rejected', 'a day log with a wrong board token was stored');

rollback;
