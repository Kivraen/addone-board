-- Board modes: history by date, the habit start, setup, and the anchor
-- (20261216105000 and 20261216107000).
--
-- Fails if: a Simple habit's dated draft is refused or reaches the board
-- with week targets; an old app's goal row is stored for a Simple habit; a
-- date outside the habit's days is accepted; a Weekly-goal draft changes;
-- a non-owner can edit history or the start; moving the start does not send
-- the new anchor at once to a board with a recipe engine (or sends anything
-- to an old board); finishing setup does not send the recipe and anchor; a
-- future habit start is sent to the board unclamped; a Weekly-goal board
-- with a wrong anchor is not corrected; a Simple habit stays Simple on a
-- board without a recipe engine.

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

create function pg_temp.answer_as(p_user uuid, p_sql text)
returns jsonb language plpgsql as $$
declare
  result jsonb;
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  execute p_sql into result;
  reset role;
  return result;
end;
$$;

create function pg_temp.last_command(p_device uuid, p_kind text)
returns public.device_commands language sql as $$
  select * from public.device_commands
  where device_id = p_device and kind::text = p_kind and status = 'queued'
  order by requested_at desc limit 1;
$$;

create function pg_temp.upload(p_uid text, p_token text, p_revision bigint, p_settings jsonb, p_week_targets jsonb default null, p_day_log jsonb default null)
returns void language plpgsql as $$
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.upload_device_runtime_snapshot(
    p_hardware_uid => p_uid, p_device_auth_token => p_token, p_revision => p_revision,
    p_current_week_start => date_trunc('week', current_date)::date,
    p_today_row => (current_date - date_trunc('week', current_date)::date)::integer,
    p_board_days => (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
    p_settings => p_settings, p_week_targets => p_week_targets, p_generated_at => now(), p_day_log => p_day_log);
  reset role;
end;
$$;

insert into auth.users (id, email, aud, role) values
  ('48000000-0000-4000-8000-00000000000a', 't48-owner@example.test', 'authenticated', 'authenticated'),
  ('48000000-0000-4000-8000-00000000000b', 't48-other@example.test', 'authenticated', 'authenticated');

select id as s_device from public.register_factory_device('AO_T48_000S', 't48-s') \gset
select id as w_device from public.register_factory_device('AO_T48_000W', 't48-w') \gset
select id as o_device from public.register_factory_device('AO_T48_000O', 't48-o') \gset
select public.claim_device_for_user('48000000-0000-4000-8000-00000000000a', 'AO_T48_000S') is not null as c1 \gset
select public.claim_device_for_user('48000000-0000-4000-8000-00000000000a', 'AO_T48_000W') is not null as c2 \gset
select public.claim_device_for_user('48000000-0000-4000-8000-00000000000a', 'AO_T48_000O') is not null as c3 \gset
select board_id as s_board from public.devices where id = :'s_device' \gset
select board_id as w_board from public.devices where id = :'w_device' \gset
select board_id as o_board from public.devices where id = :'o_device' \gset
select date_trunc('week', current_date)::date as week_start \gset

-- S: Simple with a recipe engine, habit started 20 days ago.
update public.board_habit_eras set recipe = public.board_recipe_for_id('simple'), habit_started_on_local = current_date - 20
where board_id = :'s_board';
select pg_temp.upload('AO_T48_000S', 't48-s', 3,
  jsonb_build_object('name', 'Day one', 'timezone', 'UTC', 'weekly_target', 3,
    'recipe', public.board_recipe_for_id('simple'), 'recipe_caps', 1, 'anchor_date', (current_date - 20)::text),
  (select jsonb_agg(0) from generate_series(1, 21)),
  jsonb_build_object('end', current_date::text, 'n', 168, 'bits', repeat('0', 42)));
select pg_temp.assert(
  not exists (select 1 from public.device_commands where device_id = :'s_device' and kind = 'apply_board_recipe'),
  'setup: a board already on its habit''s recipe and anchor got apply_board_recipe'
);

-- ---------------------------------------------------------------------------
-- History by date (Simple)
-- ---------------------------------------------------------------------------

select pg_temp.try_as('48000000-0000-4000-8000-00000000000a',
  format('select public.apply_history_draft_from_app(%L, %L::jsonb, 3)', :'s_device',
    jsonb_build_array(jsonb_build_object('local_date', current_date - 10, 'is_done', true),
                      jsonb_build_object('local_date', current_date - 20, 'is_done', true),
                      jsonb_build_object('local_date', current_date, 'is_done', false)))) as simple_draft \gset
select pg_temp.assert(:'simple_draft' = 'ok', 'a Simple dated draft was refused: ' || :'simple_draft');
select (pg_temp.last_command(:'s_device', 'apply_history_draft')).payload as simple_payload \gset
select pg_temp.assert(
  jsonb_array_length((:'simple_payload')::jsonb -> 'updates') = 3 and not ((:'simple_payload')::jsonb ? 'week_targets'),
  'the Simple draft did not reach the board as dated days only: ' || :'simple_payload'
);

-- An old app on a Simple board sends its goal row: the days go, the goals do not.
select count(*) as changes_before from public.board_weekly_target_changes where board_id = :'s_board' \gset
select pg_temp.try_as('48000000-0000-4000-8000-00000000000a',
  format('select public.apply_history_draft_from_app(%L, %L::jsonb, 3, gen_random_uuid(), %L::date, %L::jsonb)', :'s_device',
    jsonb_build_array(jsonb_build_object('local_date', current_date - 5, 'is_done', true)), :'week_start',
    (select jsonb_agg(3) from generate_series(1, 21)))) as old_app_draft \gset
select pg_temp.assert(:'old_app_draft' = 'ok', 'an old app''s draft on a Simple board was refused: ' || :'old_app_draft');
select pg_temp.assert(
  not ((pg_temp.last_command(:'s_device', 'apply_history_draft')).payload ? 'week_targets')
  and (select count(*) from public.board_weekly_target_changes where board_id = :'s_board') = :changes_before,
  'an old app''s goal row was stored or sent for a Simple habit'
);

select pg_temp.try_as('48000000-0000-4000-8000-00000000000a',
  format('select public.apply_history_draft_from_app(%L, %L::jsonb, 3, gen_random_uuid(), %L::date, %L::jsonb)', :'s_device',
    '[]', :'week_start', (select jsonb_agg(3) from generate_series(1, 21)))) as only_goals \gset
select pg_temp.try_as('48000000-0000-4000-8000-00000000000a',
  format('select public.apply_history_draft_from_app(%L, %L::jsonb, 3)', :'s_device',
    jsonb_build_array(jsonb_build_object('local_date', current_date - 21, 'is_done', true)))) as before_start \gset
select pg_temp.try_as('48000000-0000-4000-8000-00000000000a',
  format('select public.apply_history_draft_from_app(%L, %L::jsonb, 3)', :'s_device',
    jsonb_build_array(jsonb_build_object('local_date', current_date + 2, 'is_done', true)))) as future_day \gset
select pg_temp.try_as('48000000-0000-4000-8000-00000000000a',
  format('select public.apply_history_draft_from_app(%L, %L::jsonb, 3)', :'s_device',
    jsonb_build_array(jsonb_build_object('local_date', 'yesterday', 'is_done', true)))) as bad_date \gset
select pg_temp.try_as('48000000-0000-4000-8000-00000000000a',
  format('select public.apply_history_draft_from_app(%L, %L::jsonb, 3)', :'s_device',
    jsonb_build_array(jsonb_build_object('local_date', current_date - 1, 'is_done', 'yes')))) as bad_done \gset
select pg_temp.try_as('48000000-0000-4000-8000-00000000000b',
  format('select public.apply_history_draft_from_app(%L, %L::jsonb, 3)', :'s_device',
    jsonb_build_array(jsonb_build_object('local_date', current_date - 1, 'is_done', true)))) as other_draft \gset
select pg_temp.assert(:'only_goals' like '%Simple mode%', 'a goals-only draft for a Simple habit was accepted: ' || :'only_goals');
select pg_temp.assert(:'before_start' like 'History update % is outside%', 'a day before the habit started was accepted: ' || :'before_start');
select pg_temp.assert(:'future_day' like 'History update % is outside%', 'a future day was accepted: ' || :'future_day');
select pg_temp.assert(:'bad_date' like '%YYYY-MM-DD%', 'a malformed date was accepted: ' || :'bad_date');
select pg_temp.assert(:'bad_done' like '%true or false%', 'a non-boolean is_done was accepted: ' || :'bad_done');
select pg_temp.assert(:'other_draft' like 'Only the owner%', 'another person edited the history: ' || :'other_draft');

-- 168 days at most: a Simple habit started long ago still ends at today - 167.
update public.board_habit_eras set habit_started_on_local = current_date - 400 where board_id = :'s_board';
select pg_temp.try_as('48000000-0000-4000-8000-00000000000a',
  format('select public.apply_history_draft_from_app(%L, %L::jsonb, 3)', :'s_device',
    jsonb_build_array(jsonb_build_object('local_date', current_date - 167, 'is_done', true)))) as oldest_ok \gset
select pg_temp.try_as('48000000-0000-4000-8000-00000000000a',
  format('select public.apply_history_draft_from_app(%L, %L::jsonb, 3)', :'s_device',
    jsonb_build_array(jsonb_build_object('local_date', current_date - 168, 'is_done', true)))) as too_old \gset
select pg_temp.assert(:'oldest_ok' = 'ok', 'the 168th day back was refused: ' || :'oldest_ok');
select pg_temp.assert(:'too_old' like 'History update % is outside%', 'a day beyond the board''s 168 was accepted: ' || :'too_old');
update public.board_habit_eras set habit_started_on_local = current_date - 20 where board_id = :'s_board';

-- Weekly goal (and every old app): unchanged, week targets stored and sent.
select pg_temp.try_as('48000000-0000-4000-8000-00000000000a',
  format('select public.apply_history_draft_from_app(%L, %L::jsonb, 0, gen_random_uuid(), %L::date, %L::jsonb)', :'w_device',
    jsonb_build_array(jsonb_build_object('local_date', current_date - 300, 'is_done', true)), :'week_start',
    (select jsonb_agg(4) from generate_series(1, 21)))) as weekly_draft \gset
select pg_temp.assert(:'weekly_draft' = 'ok', 'a Weekly-goal draft was refused: ' || :'weekly_draft');
select pg_temp.assert(
  (pg_temp.last_command(:'w_device', 'apply_history_draft')).payload
    = jsonb_build_object('base_revision', 0, 'current_week_start', :'week_start',
        'updates', jsonb_build_array(jsonb_build_object('local_date', current_date - 300, 'is_done', true)),
        'week_targets', (select jsonb_agg(4) from generate_series(1, 21))),
  'a Weekly-goal draft changed its payload'
);
select pg_temp.try_as('48000000-0000-4000-8000-00000000000a',
  format('select public.apply_history_draft_from_app(%L, %L::jsonb, 0, gen_random_uuid(), %L::date, %L::jsonb)', :'w_device',
    '[]', :'week_start', (select jsonb_agg(0) from generate_series(1, 21)))) as weekly_zero \gset
select pg_temp.assert(:'weekly_zero' like 'week_targets must be%', 'a Weekly-goal draft took 0 for this week: ' || :'weekly_zero');

-- Weeks without a goal (0: before the first goal, or in Simple) stay without one.
select pg_temp.try_as('48000000-0000-4000-8000-00000000000a',
  format('select public.apply_history_draft_from_app(%L, %L::jsonb, 0, gen_random_uuid(), %L::date, %L::jsonb)', :'w_device',
    jsonb_build_array(jsonb_build_object('local_date', current_date - 1, 'is_done', true)), :'week_start',
    (select jsonb_agg(case when week < 10 then 4 else 0 end order by week) from generate_series(0, 20) week))) as weeks_without_goal \gset
select pg_temp.assert(:'weeks_without_goal' = 'ok', 'a draft with weeks without a goal was refused: ' || :'weeks_without_goal');
select pg_temp.assert(
  (pg_temp.last_command(:'w_device', 'apply_history_draft')).payload -> 'week_targets'
    = (select jsonb_agg(case when week < 10 then 4 else 0 end order by week) from generate_series(0, 20) week),
  'the board was not sent 0 for the weeks without a goal'
);
select pg_temp.assert(
  (select changes.weekly_target is null from public.board_weekly_target_changes changes
   join public.devices devices on devices.board_id = changes.board_id
   where devices.id = :'w_device' and changes.effective_week_start < (:'week_start')::date - 63
   order by changes.effective_week_start desc limit 1)
  and (select changes.weekly_target = 4 from public.board_weekly_target_changes changes
   join public.devices devices on devices.board_id = changes.board_id
   where devices.id = :'w_device' and changes.effective_week_start = (:'week_start')::date - 63),
  'a week without a goal was stored as a goal'
);
select pg_temp.try_as('48000000-0000-4000-8000-00000000000a',
  format('select public.apply_history_draft_from_app(%L, %L::jsonb, 0, gen_random_uuid(), %L::date, %L::jsonb)', :'w_device',
    '[]', :'week_start', (select jsonb_agg(8) from generate_series(1, 21)))) as weekly_eight \gset
select pg_temp.assert(:'weekly_eight' like 'week_targets must be%', 'a goal of 8 was accepted: ' || :'weekly_eight');

-- ---------------------------------------------------------------------------
-- Moving the habit start
-- ---------------------------------------------------------------------------

select pg_temp.try_as('48000000-0000-4000-8000-00000000000b',
  format('select public.set_active_habit_start_date_from_app(%L, %L::date)', :'s_device', current_date - 30)) as other_start \gset
select pg_temp.assert(:'other_start' like 'Only the owner%', 'another person moved the habit start: ' || :'other_start');

select pg_temp.answer_as('48000000-0000-4000-8000-00000000000a',
  format('select public.set_active_habit_start_date_from_app(%L, %L::date)', :'s_device', current_date - 30)) as start_answer \gset
select (pg_temp.last_command(:'s_device', 'apply_board_recipe')).* \gset recipe_
select pg_temp.assert(
  (:'start_answer')::jsonb ->> 'recipe_command_id' = :'recipe_id'
  and (:'recipe_payload')::jsonb ->> 'anchor_date' = (current_date - 30)::text
  and (:'recipe_payload')::jsonb -> 'recipe' = public.board_recipe_for_id('simple'),
  'moving the start did not send the new anchor at once: ' || :'start_answer' || ' / ' || coalesce(:'recipe_payload', 'none')
);

-- Again: the first one, not picked up yet, is replaced.
select pg_temp.answer_as('48000000-0000-4000-8000-00000000000a',
  format('select public.set_active_habit_start_date_from_app(%L, %L::date)', :'s_device', current_date - 35)) as start_answer2 \gset
select pg_temp.assert(
  (select status::text from public.device_commands where id = :'recipe_id') = 'cancelled'
  and (pg_temp.last_command(:'s_device', 'apply_board_recipe')).payload ->> 'anchor_date' = (current_date - 35)::text
  and (select count(*) from public.device_commands where device_id = :'s_device' and kind = 'apply_board_recipe' and status = 'queued') = 1,
  'a second start move did not replace the waiting recipe command'
);

-- An old board: the start moves, nothing is sent.
select pg_temp.answer_as('48000000-0000-4000-8000-00000000000a',
  format('select public.set_active_habit_start_date_from_app(%L, %L::date)', :'o_device', current_date - 3)) as old_start \gset
select pg_temp.assert(
  (:'old_start')::jsonb -> 'recipe_command_id' = 'null'::jsonb
  and (:'old_start')::jsonb ->> 'habit_started_on_local' = (current_date - 3)::text
  and not exists (select 1 from public.device_commands where device_id = :'o_device' and kind = 'apply_board_recipe'),
  'an old board got apply_board_recipe for a start move: ' || :'old_start'
);

-- ---------------------------------------------------------------------------
-- The anchor never runs ahead of the board's today
-- ---------------------------------------------------------------------------

update public.board_habit_eras set habit_started_on_local = current_date + 1 where board_id = :'s_board';
select pg_temp.assert(
  public.board_habit_era_anchor_date(:'s_board', 1, :'s_device') = current_date,
  'a habit start ahead of the board''s today is not clamped to it'
);
update public.board_habit_eras set habit_started_on_local = current_date - 35 where board_id = :'s_board';

-- ---------------------------------------------------------------------------
-- Finishing setup
-- ---------------------------------------------------------------------------

update public.device_commands set status = 'cancelled' where device_id = :'w_device';
update public.devices set recipe_engine = 1 where id = :'w_device';
insert into public.device_onboarding_sessions (user_id, device_id, claim_token_hash, claim_token_prefix, status, claimed_at)
values ('48000000-0000-4000-8000-00000000000a', :'w_device', 't48-hash', 't48', 'claimed', now())
returning id as session_id \gset
insert into public.device_onboarding_sessions (user_id, device_id, claim_token_hash, claim_token_prefix, status, claimed_at)
values ('48000000-0000-4000-8000-00000000000b', :'w_device', 't48-hash-other', 't48o', 'claimed', now())
returning id as other_session_id \gset

-- Another person's session for the same board sends nothing.
select pg_temp.try_as('48000000-0000-4000-8000-00000000000b',
  format('select public.complete_device_onboarding_session(%L)', :'other_session_id')) as other_finish \gset
select pg_temp.assert(
  not exists (select 1 from public.device_commands where device_id = :'w_device' and kind = 'apply_board_recipe' and status = 'queued'),
  'finishing a session for a board one does not own queued a recipe'
);

select pg_temp.try_as('48000000-0000-4000-8000-00000000000a',
  format('select public.complete_device_onboarding_session(%L)', :'session_id')) as finish \gset
select pg_temp.assert(:'finish' = 'ok', 'finishing setup failed: ' || :'finish');
select (pg_temp.last_command(:'w_device', 'apply_board_recipe')).payload as setup_payload \gset
select pg_temp.assert(
  (:'setup_payload')::jsonb -> 'recipe' = (select recipe from public.board_habit_eras where board_id = :'w_board')
  and (:'setup_payload')::jsonb ->> 'anchor_date' = public.board_habit_era_anchor_date(:'w_board', 1, :'w_device')::text,
  'finishing setup did not send the habit''s recipe and anchor: ' || coalesce(:'setup_payload', 'none')
);

-- ---------------------------------------------------------------------------
-- Snapshot reconciliation: Weekly-goal anchor, and the old-board mirror
-- ---------------------------------------------------------------------------

update public.device_commands set status = 'cancelled' where device_id = :'w_device';
update public.board_habit_eras set habit_started_on_local = current_date - 9 where board_id = :'w_board';
select pg_temp.upload('AO_T48_000W', 't48-w', 4,
  jsonb_build_object('name', 'Read', 'timezone', 'UTC', 'weekly_target', 4,
    'recipe', public.board_recipe_for_id('weekly_goal'), 'recipe_caps', 1, 'anchor_date', current_date::text),
  (select jsonb_agg(4) from generate_series(1, 21)),
  jsonb_build_object('end', current_date::text, 'n', 168, 'bits', repeat('0', 42)));
select pg_temp.assert(
  (pg_temp.last_command(:'w_device', 'apply_board_recipe')).payload ->> 'anchor_date' = (current_date - 9)::text,
  'a Weekly-goal board with the wrong anchor was not sent the habit''s anchor'
);

update public.board_habit_eras set recipe = public.board_recipe_for_id('simple') where board_id = :'o_board';
select pg_temp.upload('AO_T48_000O', 't48-o', 2, '{"name":"Old","timezone":"UTC","weekly_target":2}'::jsonb);
select pg_temp.assert(
  (select recipe ->> 'id' from public.board_habit_eras where board_id = :'o_board') = 'weekly_goal'
  and not exists (select 1 from public.device_commands where device_id = :'o_device' and kind = 'apply_board_recipe'),
  'a Simple habit on a board without a recipe engine was not mirrored to Weekly goal'
);

-- Helpers stay internal.
select pg_temp.assert(
  not has_function_privilege('authenticated', 'public.queue_board_recipe_for_device(uuid, boolean)', 'execute')
  and not has_function_privilege('anon', 'public.queue_board_recipe_for_device(uuid, boolean)', 'execute')
  and not has_function_privilege('authenticated', 'public.device_board_today(uuid)', 'execute'),
  'an internal recipe helper is executable by clients'
);

rollback;
