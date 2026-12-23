-- Board modes. The changed functions have one definition each, the same
-- grants as before, and the signatures and columns the app and the setup page
-- are built against. New helpers are not callable by clients. The default
-- recipe for new boards is one setting.
--
-- Fails if: an old overload of a changed function is left behind, a grant
-- was added or lost, a metrics column moved or changed type, an internal
-- helper is executable by anon or authenticated, or flipping the default
-- does not change what a new board's habit gets.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.acl(p_signature text)
returns text language sql as $$
  select string_agg(
    case when acl.grantee = 0 then 'PUBLIC' else acl.grantee::regrole::text end || ':' || acl.privilege_type,
    ',' order by case when acl.grantee = 0 then 'PUBLIC' else acl.grantee::regrole::text end collate "C"
  )
  from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
  where p.oid = p_signature::regprocedure;
$$;

-- ---------------------------------------------------------------------------
-- One definition each
-- ---------------------------------------------------------------------------

select coalesce(string_agg(name || ' x' || n, ', '), '') as overloads
from (
  select p.proname as name, count(*) as n
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and p.proname in (
      'upload_device_runtime_snapshot',
      'update_active_habit_metadata_from_app',
      'reset_device_history_from_app',
      'list_device_history_metrics_for_user',
      'list_shared_board_history_metrics_for_user',
      'persist_visible_week_targets_for_history_era',
      'resolve_board_goal_for_week',
      'board_recipe_is_valid',
      'day_log_json_is_valid',
      'runtime_week_targets_json_is_valid'
    )
  group by p.proname
  having count(*) <> 1
) counted \gset
select pg_temp.assert(:'overloads' = '', 'functions with more than one definition: ' || :'overloads');

select pg_temp.assert(
  to_regprocedure('public.upload_device_runtime_snapshot(text, text, bigint, date, integer, jsonb, jsonb, jsonb, text, timestamptz)') is null
  and to_regprocedure('public.upload_device_runtime_snapshot(text, text, bigint, date, integer, jsonb, jsonb, jsonb, text, timestamptz, jsonb)') is not null,
  'upload_device_runtime_snapshot does not have exactly the new signature'
);

-- ---------------------------------------------------------------------------
-- Signatures the clients are built against
-- ---------------------------------------------------------------------------

select pg_temp.assert(
  pg_get_function_arguments('public.upload_device_runtime_snapshot(text, text, bigint, date, integer, jsonb, jsonb, jsonb, text, timestamptz, jsonb)'::regprocedure)
    = 'p_hardware_uid text, p_device_auth_token text, p_revision bigint, p_current_week_start date, p_today_row integer, p_board_days jsonb, p_settings jsonb DEFAULT ''{}''::jsonb, p_week_targets jsonb DEFAULT NULL::jsonb, p_board_hash text DEFAULT NULL::text, p_generated_at timestamp with time zone DEFAULT now(), p_day_log jsonb DEFAULT NULL::jsonb'
  and pg_get_function_result('public.upload_device_runtime_snapshot(text, text, bigint, date, integer, jsonb, jsonb, jsonb, text, timestamptz, jsonb)'::regprocedure) = 'device_runtime_snapshots',
  'upload_device_runtime_snapshot arguments changed'
);
select pg_temp.assert(
  pg_get_function_arguments('public.update_active_habit_metadata_from_app(uuid, text, text, integer, jsonb)'::regprocedure)
    = 'p_device_id uuid, p_habit_name text, p_daily_minimum text, p_weekly_target integer, p_settings_patch jsonb DEFAULT ''{}''::jsonb'
  and pg_get_function_result('public.update_active_habit_metadata_from_app(uuid, text, text, integer, jsonb)'::regprocedure) = 'jsonb',
  'update_active_habit_metadata_from_app signature changed'
);
select pg_temp.assert(
  pg_get_function_arguments('public.reset_device_history_from_app(uuid, text, text, integer, uuid)'::regprocedure)
    = 'p_device_id uuid, p_habit_name text, p_daily_minimum text, p_weekly_target integer, p_request_id uuid DEFAULT gen_random_uuid()',
  'reset_device_history_from_app signature changed'
);

-- Existing columns first, unchanged; the four new ones at the end.
select pg_temp.assert(
  pg_get_function_result('public.list_device_history_metrics_for_user()'::regprocedure)
    = 'TABLE(device_id uuid, recorded_days_total bigint, successful_weeks_total bigint, history_era_started_at timestamp with time zone, current_habit_name text, current_daily_minimum text, current_weekly_target integer, current_habit_started_on_local date, visible_week_targets jsonb, current_recipe_id text, goal_weeks_total bigint, current_streak_days integer, days_logged_total bigint)'
  and pg_get_function_result('public.list_shared_board_history_metrics_for_user(uuid[])'::regprocedure)
    = pg_get_function_result('public.list_device_history_metrics_for_user()'::regprocedure)
  and pg_get_function_arguments('public.list_shared_board_history_metrics_for_user(uuid[])'::regprocedure) = 'p_device_ids uuid[]',
  'the metrics columns changed: ' || pg_get_function_result('public.list_device_history_metrics_for_user()'::regprocedure)
);

-- ---------------------------------------------------------------------------
-- Grants: exactly as before the modes migrations
-- ---------------------------------------------------------------------------

select coalesce(string_agg(signature || ' = ' || coalesce(pg_temp.acl(signature), 'none') || ' (expected ' || expected || ')', '; '), '') as wrong_grants
from (values
  ('public.upload_device_runtime_snapshot(text, text, bigint, date, integer, jsonb, jsonb, jsonb, text, timestamptz, jsonb)',
   'PUBLIC:EXECUTE,anon:EXECUTE,authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE'),
  ('public.update_active_habit_metadata_from_app(uuid, text, text, integer, jsonb)',
   'anon:EXECUTE,authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE'),
  ('public.reset_device_history_from_app(uuid, text, text, integer, uuid)',
   'anon:EXECUTE,authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE'),
  ('public.list_device_history_metrics_for_user()',
   'PUBLIC:EXECUTE,anon:EXECUTE,authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE'),
  ('public.list_shared_board_history_metrics_for_user(uuid[])',
   'anon:EXECUTE,authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE'),
  ('public.persist_visible_week_targets_for_history_era(uuid, integer, date, jsonb, integer)',
   'postgres:EXECUTE,service_role:EXECUTE'),
  ('public.resolve_board_weekly_target_for_week(uuid, integer, date, integer)',
   'PUBLIC:EXECUTE,anon:EXECUTE,authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE'),
  ('public.week_targets_json_is_valid(jsonb)',
   'PUBLIC:EXECUTE,anon:EXECUTE,authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE'),
  -- new helpers
  ('public.default_board_recipe()', 'postgres:EXECUTE,service_role:EXECUTE'),
  ('public.resolve_board_goal_for_week(uuid, integer, date, integer)', 'postgres:EXECUTE,service_role:EXECUTE'),
  ('public.board_habit_era_anchor_date(uuid, integer, uuid)', 'postgres:EXECUTE,service_role:EXECUTE'),
  ('public.board_recipe_request_key(uuid, integer, text, date, timestamptz, boolean)', 'postgres:EXECUTE,service_role:EXECUTE')
) as expected_grants(signature, expected)
where pg_temp.acl(signature) is distinct from expected \gset
select pg_temp.assert(:'wrong_grants' = '', 'grants differ: ' || :'wrong_grants');

-- The changed functions keep SECURITY DEFINER with search_path = public.
select coalesce(string_agg(p.oid::regprocedure::text, ', '), '') as not_definer
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in (
    'upload_device_runtime_snapshot', 'update_active_habit_metadata_from_app', 'reset_device_history_from_app',
    'list_device_history_metrics_for_user', 'list_shared_board_history_metrics_for_user',
    'persist_visible_week_targets_for_history_era', 'resolve_board_goal_for_week', 'default_board_recipe',
    'board_habit_era_anchor_date'
  )
  and not (p.prosecdef and coalesce(p.proconfig, '{}') @> array['search_path=public']) \gset
select pg_temp.assert(:'not_definer' = '', 'not SECURITY DEFINER with search_path = public: ' || :'not_definer');

-- No client can read or change the default-recipe setting.
select pg_temp.assert(
  (select relrowsecurity from pg_class where oid = 'public.device_identity_settings'::regclass)
  and not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'device_identity_settings'
      and roles && array['public', 'anon', 'authenticated']::name[]
  ),
  'a client role has a policy on device_identity_settings'
);

-- The command kind exists.
select pg_temp.assert(
  'apply_board_recipe' = any(enum_range(null::public.device_command_kind)::text[]),
  'the apply_board_recipe command kind is missing'
);

-- ---------------------------------------------------------------------------
-- The default recipe for new boards
-- ---------------------------------------------------------------------------

select pg_temp.assert(
  (select default_recipe_for_new_boards from public.device_identity_settings where id) = 'weekly_goal'
  and public.default_board_recipe() = public.board_recipe_for_id('weekly_goal'),
  'the default recipe for new boards is not weekly_goal'
);
select pg_temp.assert(
  not exists (select 1 from public.board_habit_eras where not public.board_recipe_is_valid(recipe)),
  'a habit has no valid recipe'
);

insert into auth.users (id, email, aud, role) values
  ('44000000-0000-4000-8000-00000000000a', 't44-owner@example.test', 'authenticated', 'authenticated'),
  ('44000000-0000-4000-8000-00000000000b', 't44-owner2@example.test', 'authenticated', 'authenticated');

select id as weekly_device from public.register_factory_device('AO_T44_0001', 't44-token') \gset
select public.claim_device_for_user('44000000-0000-4000-8000-00000000000a', 'AO_T44_0001') is not null as claimed \gset

update public.device_identity_settings set default_recipe_for_new_boards = 'simple' where id;

select id as simple_device from public.register_factory_device('AO_T44_0002', 't44-token-2') \gset
select public.claim_device_for_user('44000000-0000-4000-8000-00000000000b', 'AO_T44_0002') is not null as claimed \gset

select pg_temp.assert(
  (select eras.recipe ->> 'id' from public.board_habit_eras eras join public.devices d on d.board_id = eras.board_id
   where d.id = :'weekly_device' and eras.history_era = 1) = 'weekly_goal'
  and (select eras.recipe ->> 'id' from public.board_habit_eras eras join public.devices d on d.board_id = eras.board_id
       where d.id = :'simple_device' and eras.history_era = 1) = 'simple',
  'flipping default_recipe_for_new_boards did not change only new habits'
);

do $$
begin
  update public.device_identity_settings set default_recipe_for_new_boards = 'streak' where id;
  perform set_config('t44.bad_default', 'stored', true);
exception when others then
  perform set_config('t44.bad_default', 'rejected', true);
end;
$$;
select pg_temp.assert(current_setting('t44.bad_default') = 'rejected', 'an unknown default recipe was stored');

rollback;
