-- Board modes and the friend flash (queue_friend_celebration_from_device,
-- 20261216106000, on top of C1's 20261215108000).
--
-- Fails if: a Simple source flashes a board without a recipe engine; a
-- skipped board spends its daily cap or a place in the per-completion limit;
-- a recipient with a recipe engine does not get recipe, anchor_date and
-- day_log; a recipient without one gets 0 targets or recipe keys; an
-- old-shape call from an old board changes its payload; bad recipes, day
-- logs or targets are accepted; the board's own credential learns a count;
-- an overload of the function is left behind or its grants change.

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

create function pg_temp.as_service()
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', '', true),
    set_config('request.jwt.claim.role', 'service_role', true),
    set_config('request.jwt.claims', '{"role":"service_role"}', true);
$$;

create function pg_temp.board_days()
returns jsonb language sql as $$
  select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21);
$$;

create function pg_temp.today_row()
returns integer language sql as $$
  select (current_date - date_trunc('week', current_date)::date)::integer;
$$;

create function pg_temp.day_log(p_end date default current_date)
returns jsonb language sql as $$
  select jsonb_build_object('end', p_end::text, 'n', 168, 'bits', repeat('0', 40) || '07');
$$;

-- Flash as the gateway (service role); answers the RPC's answer or the error.
create function pg_temp.flash(p_uid text, p_token text, p_key text, p_week_targets jsonb, p_recipe jsonb, p_day_log jsonb)
returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.as_service();
  set local role service_role;
  begin
    answer := public.queue_friend_celebration_from_device(p_uid, p_token, current_date,
      date_trunc('week', current_date)::date, pg_temp.today_row(), 3,
      pg_temp.board_days(), 'classic', '{}'::jsonb, p_key, p_week_targets, p_recipe, p_day_log);
  exception when others then
    answer := jsonb_build_object('error', sqlerrm);
  end;
  reset role;
  return answer;
end;
$$;

create function pg_temp.flash_payload(p_recipient text, p_source text)
returns jsonb language sql as $$
  select commands.payload
  from public.device_commands commands
  join public.devices recipient on recipient.id = commands.device_id
  where recipient.hardware_uid = p_recipient
    and commands.kind = 'play_friend_celebration'
    and commands.status = 'queued'
    -- A community recipient's payload has no source id: match its hashed key.
    and (commands.payload ->> 'source_device_id' = (select id::text from public.devices where hardware_uid = p_source)
      or commands.request_key like 'friend-celebration:c:' || encode(sha256(convert_to('addone.flash-pair:' || (select id::text from public.devices where hardware_uid = p_source) || ':' || commands.device_id::text, 'UTF8')), 'hex') || ':%')
  order by commands.requested_at desc
  limit 1;
$$;

create function pg_temp.flashes(p_recipient text)
returns integer language sql as $$
  select count(*)::integer
  from public.device_commands commands
  join public.devices recipient on recipient.id = commands.device_id
  where recipient.hardware_uid = p_recipient
    and commands.kind = 'play_friend_celebration';
$$;

-- a: owner of S (source, recipe engine); b: owner of T (source, old firmware)
-- c: owner of N (recipient, recipe engine); d: owner of O (recipient, old firmware)
insert into auth.users (id, email, aud, role) values
  ('46000000-0000-4000-8000-00000000000a', 't46-a@example.test', 'authenticated', 'authenticated'),
  ('46000000-0000-4000-8000-00000000000b', 't46-b@example.test', 'authenticated', 'authenticated'),
  ('46000000-0000-4000-8000-00000000000c', 't46-c@example.test', 'authenticated', 'authenticated'),
  ('46000000-0000-4000-8000-00000000000d', 't46-d@example.test', 'authenticated', 'authenticated');

select id as s_device from public.register_factory_device('AO_T46_000S', 't46-s') \gset
select id as t_device from public.register_factory_device('AO_T46_000T', 't46-t') \gset
select id as n_device from public.register_factory_device('AO_T46_000N', 't46-n') \gset
select id as o_device from public.register_factory_device('AO_T46_000O', 't46-o') \gset
select public.claim_device_for_user('46000000-0000-4000-8000-00000000000a', 'AO_T46_000S') is not null as c1 \gset
select public.claim_device_for_user('46000000-0000-4000-8000-00000000000b', 'AO_T46_000T') is not null as c2 \gset
select public.claim_device_for_user('46000000-0000-4000-8000-00000000000c', 'AO_T46_000N') is not null as c3 \gset
select public.claim_device_for_user('46000000-0000-4000-8000-00000000000d', 'AO_T46_000O') is not null as c4 \gset
update public.devices set last_seen_at = now(), flash_quiet_hours = false where hardware_uid like 'AO_T46_%';
-- What the boards confirm (normally from their snapshots).
update public.devices set recipe_engine = 1, recipe_id = 'simple' where hardware_uid = 'AO_T46_000S';
update public.devices set recipe_engine = 1 where hardware_uid = 'AO_T46_000N';
select board_id as s_board from public.devices where id = :'s_device' \gset
select board_id as o_board from public.devices where id = :'o_device' \gset
update public.board_habit_eras set recipe = public.board_recipe_for_id('simple'), habit_started_on_local = current_date - 40
where board_id = :'s_board';

create function pg_temp.join_public(p_user uuid, p_handle text, p_device uuid)
returns void language plpgsql as $$
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  perform public.join_community(p_handle, 'Person', true);
  perform public.set_board_visibility(p_device, 'public');
  reset role;
end;
$$;

select pg_temp.join_public('46000000-0000-4000-8000-00000000000a', 't46_a', :'s_device');
select pg_temp.join_public('46000000-0000-4000-8000-00000000000b', 't46_b', :'t_device');
select pg_temp.join_public('46000000-0000-4000-8000-00000000000c', 't46_c', :'n_device');
select pg_temp.join_public('46000000-0000-4000-8000-00000000000d', 't46_d', :'o_device');

-- c and d follow S and T with flashes on; a follows d back (so O is a mutual
-- follow of S and comes first in the per-completion order).
create function pg_temp.follow_with_flash(p_user uuid, p_owner uuid)
returns void language plpgsql as $$
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  perform public.follow_person(p_owner);
  perform public.set_follow_flash(follows.board_id, true)
  from public.list_following() follows
  where follows.status = 'following' and follows.owner_user_id = p_owner;
  reset role;
end;
$$;

select pg_temp.follow_with_flash('46000000-0000-4000-8000-00000000000c', '46000000-0000-4000-8000-00000000000a');
select pg_temp.follow_with_flash('46000000-0000-4000-8000-00000000000c', '46000000-0000-4000-8000-00000000000b');
select pg_temp.follow_with_flash('46000000-0000-4000-8000-00000000000d', '46000000-0000-4000-8000-00000000000a');
select pg_temp.follow_with_flash('46000000-0000-4000-8000-00000000000d', '46000000-0000-4000-8000-00000000000b');
select pg_temp.follow_with_flash('46000000-0000-4000-8000-00000000000a', '46000000-0000-4000-8000-00000000000d');

select pg_temp.assert(
  (select count(*) from public.device_memberships m
   where m.role = 'viewer' and m.status = 'approved' and m.celebration_enabled
     and m.device_id in (:'s_device', :'t_device')) = 4,
  'setup: the four follows with flashes on are not in place'
);

-- One flash a day per recipient, one recipient per completion.
update public.community_settings set flash_max_per_recipient_per_day = 1, flash_max_recipients_per_completion = 1;

-- ---------------------------------------------------------------------------
-- A Simple source skips the old board without spending anything
-- ---------------------------------------------------------------------------

select jsonb_agg(0) as zero_targets from generate_series(1, 21) \gset
select pg_temp.flash('AO_T46_000S', 't46-s', 'k-simple', :'zero_targets', public.board_recipe_for_id('simple'), pg_temp.day_log()) as simple_answer \gset
select pg_temp.assert(not ((:'simple_answer')::jsonb ? 'error'), 'a Simple flash was refused: ' || :'simple_answer');
select pg_temp.assert(pg_temp.flashes('AO_T46_000O') = 0, 'a Simple source flashed a board without a recipe engine');
select pg_temp.assert(pg_temp.flashes('AO_T46_000N') = 1,
  'the skipped board took the only place in the per-completion limit (N got no flash)');
select pg_temp.assert(((:'simple_answer')::jsonb ->> 'queued_count')::integer = 1, 'the service-role answer does not count the one recipient');

select pg_temp.flash_payload('AO_T46_000N', 'AO_T46_000S') as n_payload \gset
select pg_temp.assert(
  (:'n_payload')::jsonb -> 'recipe' = public.board_recipe_for_id('simple')
  and (:'n_payload')::jsonb ->> 'anchor_date' = (current_date - 40)::text
  and (:'n_payload')::jsonb -> 'day_log' = pg_temp.day_log()
  and (:'n_payload')::jsonb -> 'week_targets' = (:'zero_targets')::jsonb,
  'the recipe-engine recipient did not get recipe, anchor_date, day_log and the 0 targets: ' || :'n_payload'
);

-- The skipped board's daily cap is untouched: a flash from the old board T
-- still reaches it.
update public.community_settings set flash_max_recipients_per_completion = 100;
select pg_temp.flash('AO_T46_000T', 't46-t', 'k-old', null, null, null) as old_answer \gset
select pg_temp.assert(pg_temp.flashes('AO_T46_000O') = 1, 'the skipped board spent its daily cap on a flash it never got');

-- ---------------------------------------------------------------------------
-- Old-shape call from an old board: payload as before, less the source id
-- and board time a community recipient no longer gets (third review; a
-- share-code recipient's payload is exactly as before: test 63)
-- ---------------------------------------------------------------------------

select pg_temp.flash_payload('AO_T46_000O', 'AO_T46_000T') as o_payload \gset
select pg_temp.assert(
  (select array_agg(key order by key) from jsonb_object_keys((:'o_payload')::jsonb) as key)
    = array['board_days', 'current_week_start', 'dwell_seconds', 'expires_at', 'habit_started_on_local',
            'palette_custom', 'palette_preset', 'source_local_date', 'today_row',
            'transition_speed', 'transition_style', 'weekly_target']::text[],
  'an old-shape flash payload changed its keys: ' || :'o_payload'
);

-- ---------------------------------------------------------------------------
-- A Weekly-goal source with 0 weeks reaches an old board with 1..7
-- ---------------------------------------------------------------------------

update public.devices set recipe_id = 'weekly_goal' where hardware_uid = 'AO_T46_000S';
update public.board_habit_eras set recipe = public.board_recipe_for_id('weekly_goal') where board_id = :'s_board';
update public.community_settings set flash_max_per_recipient_per_day = 20;
select jsonb_agg(case when w < 2 then 0 else 4 end order by w) as mixed_targets from generate_series(0, 20) as w \gset
select pg_temp.flash('AO_T46_000S', 't46-s', 'k-weekly', :'mixed_targets', public.board_recipe_for_id('weekly_goal'), pg_temp.day_log()) as weekly_answer \gset
select pg_temp.assert(not ((:'weekly_answer')::jsonb ? 'error'), 'a Weekly-goal flash with 0 weeks was refused: ' || :'weekly_answer');
select pg_temp.flash_payload('AO_T46_000O', 'AO_T46_000S') as o_weekly \gset
select pg_temp.flash_payload('AO_T46_000N', 'AO_T46_000S') as n_weekly \gset
select pg_temp.assert(
  (:'o_weekly')::jsonb -> 'week_targets' = (select jsonb_agg(case when w < 2 then 3 else 4 end order by w) from generate_series(0, 20) as w)
  and not ((:'o_weekly')::jsonb ?| array['recipe', 'anchor_date', 'day_log']),
  'the old board got 0 targets or recipe keys: ' || coalesce(:'o_weekly', 'none')
);
select pg_temp.assert(
  (:'n_weekly')::jsonb -> 'week_targets' = (:'mixed_targets')::jsonb
  and (:'n_weekly')::jsonb -> 'recipe' = public.board_recipe_for_id('weekly_goal'),
  'the recipe-engine board did not get the 0 targets and the recipe: ' || coalesce(:'n_weekly', 'none')
);

-- ---------------------------------------------------------------------------
-- Refusals
-- ---------------------------------------------------------------------------

select jsonb_agg(8) as eight_targets from generate_series(1, 21) \gset
select pg_temp.flash('AO_T46_000S', 't46-s', 'k-bad1', :'eight_targets', null, null) ->> 'error' as bad_targets \gset
select pg_temp.flash('AO_T46_000S', 't46-s', 'k-bad2', null, '{"v":1,"id":"spiral"}'::jsonb, null) ->> 'error' as bad_recipe \gset
select pg_temp.flash('AO_T46_000S', 't46-s', 'k-bad3', null, null, '{"end":"2026-01-01","n":168,"bits":"zz"}'::jsonb) ->> 'error' as bad_log \gset
select pg_temp.flash('AO_T46_000S', 't46-s', 'k-bad4', null, null, pg_temp.day_log(current_date - 1)) ->> 'error' as bad_end \gset
select pg_temp.assert(:'bad_targets' like 'week_targets must be%', 'targets of 8 were accepted: ' || coalesce(:'bad_targets', 'no error'));
select pg_temp.assert(:'bad_recipe' like 'recipe is not%', 'an unknown recipe was accepted: ' || coalesce(:'bad_recipe', 'no error'));
select pg_temp.assert(:'bad_log' like 'day_log must be%', 'a malformed day log was accepted: ' || coalesce(:'bad_log', 'no error'));
select pg_temp.assert(:'bad_end' like 'day_log end must be%', 'a day log not ending today was accepted: ' || coalesce(:'bad_end', 'no error'));

-- The board's own credential gets no count, also with the new arguments.
select pg_temp.sign_in(null);
set local role anon;
select public.queue_friend_celebration_from_device('AO_T46_000S', 't46-s', current_date,
  date_trunc('week', current_date)::date, pg_temp.today_row(), 3, pg_temp.board_days(), 'classic', '{}'::jsonb,
  'k-board', :'mixed_targets'::jsonb, public.board_recipe_for_id('weekly_goal'), pg_temp.day_log()) as board_answer \gset
reset role;
select pg_temp.assert(
  (select array_agg(key) from jsonb_object_keys((:'board_answer')::jsonb) as key) = array['expires_at'],
  'the board''s own credential got more than expires_at: ' || :'board_answer'
);

-- A wrong credential is refused.
select pg_temp.flash('AO_T46_000S', 'wrong-token', 'k-wrong', null, null, null) ->> 'error' as wrong_token \gset
select pg_temp.assert(:'wrong_token' is not null, 'a wrong device credential queued a flash');

-- ---------------------------------------------------------------------------
-- One definition, grants as before
-- ---------------------------------------------------------------------------

select pg_temp.assert(
  (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'queue_friend_celebration_from_device') = 1,
  'queue_friend_celebration_from_device has more than one definition'
);
select pg_temp.assert(
  (select pg_get_function_identity_arguments(oid) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'queue_friend_celebration_from_device')
    = 'p_hardware_uid text, p_device_auth_token text, p_source_local_date date, p_current_week_start date, p_today_row integer, p_weekly_target integer, p_board_days jsonb, p_palette_preset text, p_palette_custom jsonb, p_emitted_at text, p_week_targets jsonb, p_recipe jsonb, p_day_log jsonb',
  'queue_friend_celebration_from_device has an unexpected signature'
);
select pg_temp.assert(
  has_function_privilege('anon', 'public.queue_friend_celebration_from_device(text, text, date, date, integer, integer, jsonb, text, jsonb, text, jsonb, jsonb, jsonb)', 'execute')
  and has_function_privilege('authenticated', 'public.queue_friend_celebration_from_device(text, text, date, date, integer, integer, jsonb, text, jsonb, text, jsonb, jsonb, jsonb)', 'execute')
  and has_function_privilege('service_role', 'public.queue_friend_celebration_from_device(text, text, date, date, integer, integer, jsonb, text, jsonb, text, jsonb, jsonb, jsonb)', 'execute'),
  'queue_friend_celebration_from_device lost a grant'
);

rollback;
