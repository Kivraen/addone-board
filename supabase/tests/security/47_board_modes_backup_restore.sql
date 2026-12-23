-- Board modes, backup and restore (20261216108000).
--
-- Fails if: a backup of a Simple board (0 week targets, day log) is not
-- valid, listed or restorable; a restore to a board with a recipe engine
-- does not carry recipe (with its "goal": null), anchor_date and day_log, or
-- does not set the restored habit's recipe; a restore to a board without one
-- gets 0 targets or recipe keys; restore_owned_board_to_device_from_app does
-- not rebuild the day log from the cloud's days; a malformed day log or
-- recipe is accepted from the app; a non-owner can restore; an old-shape
-- restore changes its payload; an overload is left behind.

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
  result text := 'ok';
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  begin
    execute p_sql;
  exception when others then
    result := sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

create function pg_temp.last_restore(p_device uuid)
returns jsonb language sql as $$
  select payload from public.device_commands
  where device_id = p_device and kind = 'restore_board_backup' and status = 'queued'
  order by requested_at desc limit 1;
$$;

insert into auth.users (id, email, aud, role) values
  ('47000000-0000-4000-8000-00000000000a', 't47-owner@example.test', 'authenticated', 'authenticated'),
  ('47000000-0000-4000-8000-00000000000b', 't47-other@example.test', 'authenticated', 'authenticated');

select id as s_device from public.register_factory_device('AO_T47_000S', 't47-s') \gset
select id as o_device from public.register_factory_device('AO_T47_000O', 't47-o') \gset
select id as x_device from public.register_factory_device('AO_T47_000X', 't47-x') \gset
select public.claim_device_for_user('47000000-0000-4000-8000-00000000000a', 'AO_T47_000S') is not null as c1 \gset
select public.claim_device_for_user('47000000-0000-4000-8000-00000000000a', 'AO_T47_000O') is not null as c2 \gset
select public.claim_device_for_user('47000000-0000-4000-8000-00000000000b', 'AO_T47_000X') is not null as c3 \gset
select board_id as s_board from public.devices where id = :'s_device' \gset
update public.devices set weekly_target = 5 where id = :'o_device';

select date_trunc('week', current_date)::date as week_start \gset
select (current_date - date_trunc('week', current_date)::date) as today_row \gset
select current_date as today \gset

-- S: Simple, recipe engine; today and two days ago done.
select jsonb_build_object('end', :'today', 'n', 168, 'bits', '05' || repeat('0', 40)) as day_log \gset
select jsonb_agg(0) as zero_targets from generate_series(1, 21) \gset
select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) as board_days from generate_series(1, 21) \gset
select jsonb_build_object(
  'name', 'Day one', 'timezone', 'UTC', 'weekly_target', 3,
  'recipe', public.board_recipe_for_id('simple'), 'recipe_caps', 1,
  'anchor_date', (current_date - 30)::text
) as simple_settings \gset
update public.board_habit_eras set recipe = public.board_recipe_for_id('simple'), habit_started_on_local = current_date - 30
where board_id = :'s_board';

select pg_temp.sign_in(null);
set local role anon;
select revision from public.upload_device_runtime_snapshot(
  p_hardware_uid => 'AO_T47_000S', p_device_auth_token => 't47-s', p_revision => 5,
  p_current_week_start => :'week_start', p_today_row => :today_row, p_board_days => :'board_days',
  p_settings => :'simple_settings', p_week_targets => :'zero_targets', p_generated_at => now(), p_day_log => :'day_log'
) \gset
reset role;

select id as backup_id from public.board_backups where board_id = :'s_board' \gset
select pg_temp.assert(:'backup_id' is not null, 'setup: the Simple snapshot left no backup');
select pg_temp.assert(
  public.board_backup_is_valid((select board_days from public.board_backups where id = :'backup_id'), :today_row,
    (select settings from public.board_backups where id = :'backup_id'), :'zero_targets'::jsonb)
  and public.board_has_valid_backup(:'s_board', 1),
  'a backup with 0 week targets is not valid'
);
select pg_temp.assert(
  (select settings -> 'recipe' from public.board_backups where id = :'backup_id') = public.board_recipe_for_id('simple')
  and (select settings ->> 'anchor_date' from public.board_backups where id = :'backup_id') = (current_date - 30)::text
  and (select day_log from public.board_backups where id = :'backup_id') = (:'day_log')::jsonb,
  'the backup did not keep the recipe, anchor and day log'
);
select pg_temp.assert(not public.board_backup_is_valid(:'board_days'::jsonb, 0, '{}'::jsonb,
  (select jsonb_agg(8) from generate_series(1, 21))), 'week targets of 8 are valid in a backup');

select pg_temp.sign_in('47000000-0000-4000-8000-00000000000a');
set local role authenticated;
select count(*) as listed from public.list_restorable_board_backups_for_user() where backup_id = :'backup_id' \gset
reset role;
select pg_temp.assert(:listed = 1, 'a Simple backup is not listed for restore');

-- Old habit choice first, to see the restore set it.
update public.board_habit_eras set recipe = public.board_recipe_for_id('weekly_goal') where board_id = :'s_board';

-- ---------------------------------------------------------------------------
-- Non-owner refused
-- ---------------------------------------------------------------------------

select pg_temp.try_as('47000000-0000-4000-8000-00000000000b',
  format('select public.restore_board_backup_to_device(%L, %L)', :'backup_id', :'x_device')) as other_backup \gset
select pg_temp.try_as('47000000-0000-4000-8000-00000000000b',
  format('select public.restore_board_backup_to_device(%L, %L)', :'backup_id', :'s_device')) as other_target \gset
select pg_temp.try_as('47000000-0000-4000-8000-00000000000b',
  format('select public.restore_owned_board_to_device_from_app(%L, %L)', :'x_device', :'s_board')) as other_owned \gset
select pg_temp.try_as('47000000-0000-4000-8000-00000000000b',
  format('select public.restore_board_snapshot_to_device_from_app(%L, %L, %L::jsonb, %L::date, 0, %L::jsonb, p_day_log => %L::jsonb)',
    :'x_device', :'s_board', :'board_days', :'week_start', '{}', :'day_log')) as other_snapshot \gset
select pg_temp.assert(:'other_backup' = 'You do not have access to that board backup.', 'another person restored the backup: ' || :'other_backup');
select pg_temp.assert(:'other_target' like 'Only the owner%', 'another person restored to the owner''s board: ' || :'other_target');
select pg_temp.assert(:'other_owned' = 'Source board not found.', 'another person restored an owned board: ' || :'other_owned');
select pg_temp.assert(:'other_snapshot' = 'Board not found.', 'another person restored a snapshot to a foreign board: ' || :'other_snapshot');
select pg_temp.assert(
  (select board_id from public.devices where id = :'x_device') is distinct from (:'s_board')::uuid
  and (select recipe ->> 'id' from public.board_habit_eras where board_id = :'s_board') = 'weekly_goal',
  'a refused restore changed something'
);

-- ---------------------------------------------------------------------------
-- Backup to a board without a recipe engine: Weekly-goal payload
-- ---------------------------------------------------------------------------

select pg_temp.try_as('47000000-0000-4000-8000-00000000000a',
  format('select public.restore_board_backup_to_device(%L, %L)', :'backup_id', :'o_device')) as to_old \gset
select pg_temp.assert(:'to_old' = 'ok', 'restore of a Simple backup to an old board failed: ' || :'to_old');
select pg_temp.last_restore(:'o_device') as old_payload \gset
select pg_temp.assert(
  (:'old_payload')::jsonb -> 'week_targets' = (select jsonb_agg(5) from generate_series(1, 21))
  and not ((:'old_payload')::jsonb ?| array['recipe', 'anchor_date', 'day_log'])
  and not ((:'old_payload')::jsonb -> 'settings' ?| array['recipe', 'recipe_caps', 'anchor_date', 'recipe_fallback'])
  and (:'old_payload')::jsonb -> 'settings' ->> 'weekly_target' = '3',
  'the old board got 0 targets or recipe keys: ' || :'old_payload'
);
select pg_temp.assert(
  (select recipe ->> 'id' from public.board_habit_eras where board_id = :'s_board') = 'simple',
  'the restore did not set the habit''s recipe from the backup'
);

-- ---------------------------------------------------------------------------
-- Backup to a board with a recipe engine: recipe, anchor, day log
-- ---------------------------------------------------------------------------

select pg_temp.try_as('47000000-0000-4000-8000-00000000000a',
  format('select public.restore_board_backup_to_device(%L, %L)', :'backup_id', :'s_device')) as to_new \gset
select pg_temp.assert(:'to_new' = 'ok', 'restore to the recipe-engine board failed: ' || :'to_new');
select pg_temp.last_restore(:'s_device') as new_payload \gset
select pg_temp.assert(
  (:'new_payload')::jsonb -> 'recipe' = public.board_recipe_for_id('simple')
  and (:'new_payload')::jsonb -> 'recipe' ? 'goal'
  and (:'new_payload')::jsonb ->> 'anchor_date' = (current_date - 30)::text
  and (:'new_payload')::jsonb -> 'day_log' = (:'day_log')::jsonb
  and (:'new_payload')::jsonb -> 'week_targets' = (:'zero_targets')::jsonb,
  'the recipe-engine board did not get recipe, anchor_date, day_log and 0 targets: ' || :'new_payload'
);

-- ---------------------------------------------------------------------------
-- Snapshot from the app
-- ---------------------------------------------------------------------------

select pg_temp.try_as('47000000-0000-4000-8000-00000000000a',
  format('select public.restore_board_snapshot_to_device_from_app(%L, %L, %L::jsonb, %L::date, %s, %L::jsonb, 5, gen_random_uuid(), %L::jsonb, null, %L::jsonb)',
    :'s_device', :'s_board', :'board_days', :'week_start', :today_row, :'simple_settings', :'zero_targets', :'day_log')) as snap_ok \gset
select pg_temp.assert(:'snap_ok' = 'ok', 'a Simple snapshot restore from the app failed: ' || :'snap_ok');
select pg_temp.last_restore(:'s_device') as snap_payload \gset
select pg_temp.assert(
  (:'snap_payload')::jsonb -> 'day_log' = (:'day_log')::jsonb
  and (:'snap_payload')::jsonb -> 'recipe' = public.board_recipe_for_id('simple')
  and (:'snap_payload')::jsonb ->> 'anchor_date' = (current_date - 30)::text,
  'the snapshot restore did not carry the modes fields: ' || :'snap_payload'
);

select pg_temp.try_as('47000000-0000-4000-8000-00000000000a',
  format('select public.restore_board_snapshot_to_device_from_app(%L, %L, %L::jsonb, %L::date, %s, %L::jsonb, p_day_log => %L::jsonb)',
    :'s_device', :'s_board', :'board_days', :'week_start', :today_row, '{}', '{"end":"2026-01-01","n":168,"bits":"zz"}')) as snap_bad_log \gset
select pg_temp.try_as('47000000-0000-4000-8000-00000000000a',
  format('select public.restore_board_snapshot_to_device_from_app(%L, %L, %L::jsonb, %L::date, %s, %L::jsonb, p_day_log => %L::jsonb)',
    :'s_device', :'s_board', :'board_days', :'week_start', :today_row, '{}',
    jsonb_build_object('end', (current_date - 1)::text, 'n', 168, 'bits', repeat('0', 42)))) as snap_bad_end \gset
select pg_temp.try_as('47000000-0000-4000-8000-00000000000a',
  format('select public.restore_board_snapshot_to_device_from_app(%L, %L, %L::jsonb, %L::date, %s, %L::jsonb)',
    :'s_device', :'s_board', :'board_days', :'week_start', :today_row, '{"recipe":{"v":1,"id":"spiral"}}')) as snap_bad_recipe \gset
select pg_temp.assert(:'snap_bad_log' = 'The provided board snapshot is invalid.', 'a malformed day log was accepted: ' || :'snap_bad_log');
select pg_temp.assert(:'snap_bad_end' = 'The provided board snapshot is invalid.', 'a day log not ending on the snapshot''s today was accepted: ' || :'snap_bad_end');
select pg_temp.assert(:'snap_bad_recipe' = 'The provided board snapshot is invalid.', 'an unknown recipe was accepted: ' || :'snap_bad_recipe');

-- Old-shape call (no p_day_log, Weekly settings) to the old board: payload
-- as before, with the revision raised above the board's (20261222100800) and a
-- habit number this device has never used (20261222200300).
update public.board_habit_eras set recipe = public.board_recipe_for_id('weekly_goal') where board_id = :'s_board';
select jsonb_agg(4) as four_targets from generate_series(1, 21) \gset
select pg_temp.try_as('47000000-0000-4000-8000-00000000000a',
  format('select public.restore_board_snapshot_to_device_from_app(%L, %L, %L::jsonb, %L::date, %s, %L::jsonb, 7, gen_random_uuid(), %L::jsonb, %L::date)',
    :'o_device', :'s_board', :'board_days', :'week_start', :today_row, '{"name":"Read","weekly_target":4}', :'four_targets', current_date - 30)) as snap_old \gset
select pg_temp.assert(:'snap_old' = 'ok', 'an old-shape snapshot restore failed: ' || :'snap_old');
select pg_temp.last_restore(:'o_device') as snap_old_payload \gset
select pg_temp.assert(
  (:'snap_old_payload')::jsonb = jsonb_build_object(
    'board_id', :'s_board', 'board_days', :'board_days'::jsonb, 'current_week_start', :'week_start',
    'today_row', :today_row, 'week_targets', :'four_targets'::jsonb, 'settings', '{"name":"Read","weekly_target":4}'::jsonb,
    'history_era', public.device_active_history_era(:'o_device'), 'habit_started_on_local', (current_date - 30)::text, 'source_snapshot_revision', 1007),
  'an old-shape snapshot restore changed its payload: ' || :'snap_old_payload'
);

-- ---------------------------------------------------------------------------
-- Restore from the cloud's days
-- ---------------------------------------------------------------------------

update public.board_habit_eras set recipe = public.board_recipe_for_id('simple') where board_id = :'s_board';
-- The board goes back to its first device, with its days.
select public.move_board_days_to_device(:'s_board', :'s_device');
update public.devices set board_id = :'s_board', recovery_state = 'ready' where id = :'s_device';
update public.devices set board_id = null where id = :'o_device';
select pg_temp.try_as('47000000-0000-4000-8000-00000000000a',
  format('select public.restore_owned_board_to_device_from_app(%L, %L)', :'s_device', :'s_board')) as owned_ok \gset
select pg_temp.assert(:'owned_ok' = 'ok', 'restore_owned_board_to_device_from_app failed: ' || :'owned_ok');
select pg_temp.last_restore(:'s_device') as owned_payload \gset
select pg_temp.assert(
  (:'owned_payload')::jsonb -> 'day_log' ->> 'end' = :'today'
  and (:'owned_payload')::jsonb -> 'day_log' ->> 'bits' = '05' || repeat('0', 40)
  and (:'owned_payload')::jsonb -> 'recipe' = public.board_recipe_for_id('simple')
  and (:'owned_payload')::jsonb ->> 'anchor_date' = (current_date - 30)::text
  and (:'owned_payload')::jsonb -> 'week_targets' = (:'zero_targets')::jsonb,
  'the owned-board restore did not rebuild the day log, recipe, anchor and 0 targets: ' || :'owned_payload'
);

-- ---------------------------------------------------------------------------
-- One definition, grants as before
-- ---------------------------------------------------------------------------

select pg_temp.assert(
  (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'restore_board_snapshot_to_device_from_app') = 1,
  'restore_board_snapshot_to_device_from_app has more than one definition'
);
select pg_temp.assert(
  has_function_privilege('authenticated', 'public.restore_board_snapshot_to_device_from_app(uuid, uuid, jsonb, date, integer, jsonb, bigint, uuid, jsonb, date, jsonb)', 'execute')
  and has_function_privilege('anon', 'public.restore_board_snapshot_to_device_from_app(uuid, uuid, jsonb, date, integer, jsonb, bigint, uuid, jsonb, date, jsonb)', 'execute')
  and has_function_privilege('service_role', 'public.restore_board_snapshot_to_device_from_app(uuid, uuid, jsonb, date, integer, jsonb, bigint, uuid, jsonb, date, jsonb)', 'execute'),
  'restore_board_snapshot_to_device_from_app lost its grant'
);
select pg_temp.assert(
  not exists (
    select 1 from pg_proc p, aclexplode(p.proacl) acl
    where p.oid = 'public.restore_board_snapshot_to_device_from_app(uuid, uuid, jsonb, date, integer, jsonb, bigint, uuid, jsonb, date, jsonb)'::regprocedure
      and acl.grantee = 0
  ),
  'restore_board_snapshot_to_device_from_app is executable by PUBLIC'
);
select pg_temp.assert(
  not has_function_privilege('authenticated', 'public.board_restore_payload_for_device(jsonb, integer, jsonb, date, jsonb, integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.board_restore_set_era_recipe(uuid, integer, jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.board_day_log_from_states(uuid, integer, date)', 'execute'),
  'an internal restore helper is executable by clients'
);

rollback;
