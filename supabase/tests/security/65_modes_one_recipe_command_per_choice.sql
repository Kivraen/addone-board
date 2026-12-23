-- Board modes, third review (P6.3) and confirmation review. The snapshot
-- reconciliation sends at most two apply_board_recipe per owner choice (one
-- with the real start, one with an anchor clamped to the board's today),
-- even while the clamped anchor moves with the board's today: the request
-- key carries the stored start and an "anchor was clamped" flag, not the
-- clamped date. A new choice (moved start date, new mode) is sent again.
--
-- Fails if: 20 snapshots with a moving board today and a board that keeps
-- refusing the recipe produce more than the app's command plus one clamped
-- one; or a moved start date is not sent once.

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

-- A snapshot whose today is p_today, still drawing Weekly goal with
-- anchor p_anchor; then every waiting command counts as applied (the board
-- took it and still reports its own recipe).
create function pg_temp.upload(p_revision integer, p_today date, p_anchor date)
returns void language plpgsql as $$
declare week_start date := date_trunc('week', p_today)::date;
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.upload_device_runtime_snapshot('AO_T65_0001', 't65-token', p_revision, week_start, p_today - week_start,
    (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
    jsonb_build_object('recipe', public.board_recipe_for_id('weekly_goal'), 'recipe_caps', 1, 'anchor_date', p_anchor::text),
    null, null, now(),
    jsonb_build_object('end', p_today::text, 'n', 168, 'bits', repeat('00', 21)));
  reset role;
  update public.device_commands set status = 'applied', applied_at = now()
  where kind = 'apply_board_recipe' and status in ('queued', 'delivered');
end;
$$;

create function pg_temp.recipe_commands()
returns integer language sql as $$
  select count(*)::integer from public.device_commands commands
  join public.devices devices on devices.id = commands.device_id
  where devices.hardware_uid = 'AO_T65_0001' and commands.kind = 'apply_board_recipe';
$$;

insert into auth.users (id, email, aud, role) values
  ('65000000-0000-4000-8000-00000000000a', 't65-owner@example.test', 'authenticated', 'authenticated');
select id as device_id from public.register_factory_device('AO_T65_0001', 't65-token') \gset
select public.claim_device_for_user('65000000-0000-4000-8000-00000000000a', 'AO_T65_0001') is not null as claimed \gset
select board_id from public.devices where id = :'device_id' \gset
update public.board_habit_eras set habit_started_on_local = current_date where board_id = :'board_id' and history_era = 1;

select pg_temp.upload(1, current_date, current_date);
delete from public.device_commands where device_id = :'device_id';

-- The owner picks Simple: one command (the app's).
select pg_temp.sign_in('65000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.update_active_habit_metadata_from_app(:'device_id', 'Run', null, null, '{}'::jsonb) ->> 'recipe_id' as chosen \gset
reset role;
select pg_temp.assert(:'chosen' = 'simple' and pg_temp.recipe_commands() = 1, 'setup: the switch did not queue one command');

-- 20 snapshots, the board's today moving (before the habit's start, so the
-- clamped anchor moves too), the board still on Weekly goal.
do $$
declare i integer;
begin
  for i in 1..20 loop
    perform pg_temp.upload(10 + i, current_date - 200 + i * 7, current_date - 300 + i);
  end loop;
end $$;
select pg_temp.assert(pg_temp.recipe_commands() = 2,
  format('one choice gave %s apply_board_recipe commands (expected the app''s and one clamped)', pg_temp.recipe_commands()));

-- A moved start date is a new choice: sent once.
update public.board_habit_eras set habit_started_on_local = current_date - 400 where board_id = :'board_id' and history_era = 1;
select pg_temp.upload(40, current_date - 50, current_date - 300);
select pg_temp.upload(41, current_date - 43, current_date - 300);
select pg_temp.assert(pg_temp.recipe_commands() = 3
  and exists (select 1 from public.device_commands where device_id = :'device_id' and kind = 'apply_board_recipe'
              and payload ->> 'anchor_date' = (current_date - 400)::text),
  format('a moved start date was not sent once: %s commands', pg_temp.recipe_commands()));

rollback;
