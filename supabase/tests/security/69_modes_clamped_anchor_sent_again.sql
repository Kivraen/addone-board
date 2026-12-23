-- Board modes, confirmation review (A). A choice sent with a clamped anchor
-- (the board's today was before the habit's start) is sent once more with
-- the real start when the board reaches it, and no more: the request key
-- carries an "anchor was clamped" flag.
--
-- Fails if: the board that reached the habit's start is never sent the
-- real start (it would keep the earlier anchor and the app would refuse
-- its edits); or one choice produces more than two commands.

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

-- A snapshot: the board's today p_today, drawing p_recipe from p_anchor;
-- then every waiting command counts as applied.
create function pg_temp.upload(p_revision integer, p_today date, p_recipe text, p_anchor date)
returns void language plpgsql as $$
declare week_start date := date_trunc('week', p_today)::date;
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.upload_device_runtime_snapshot('AO_T69_0001', 't69-token', p_revision, week_start, p_today - week_start,
    (select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
    jsonb_build_object('recipe', public.board_recipe_for_id(p_recipe), 'recipe_caps', 1, 'anchor_date', p_anchor::text),
    null, null, now(),
    jsonb_build_object('end', p_today::text, 'n', 168, 'bits', repeat('00', 21)));
  reset role;
  update public.device_commands set status = 'applied', applied_at = now()
  where kind = 'apply_board_recipe' and status in ('queued', 'delivered');
end;
$$;

create function pg_temp.sent_anchors()
returns text language sql as $$
  select coalesce(string_agg(payload ->> 'anchor_date', ',' order by payload ->> 'anchor_date'), '')
  from public.device_commands commands
  join public.devices devices on devices.id = commands.device_id
  where devices.hardware_uid = 'AO_T69_0001' and commands.kind = 'apply_board_recipe';
$$;

insert into auth.users (id, email, aud, role) values
  ('69000000-0000-4000-8000-00000000000a', 't69-owner@example.test', 'authenticated', 'authenticated');
select id as device_id from public.register_factory_device('AO_T69_0001', 't69-token') \gset
select public.claim_device_for_user('69000000-0000-4000-8000-00000000000a', 'AO_T69_0001') is not null as claimed \gset
select board_id from public.devices where id = :'device_id' \gset
update public.board_habit_eras set habit_started_on_local = current_date where board_id = :'board_id' and history_era = 1;

-- The board is a day behind (its today is yesterday).
select pg_temp.upload(1, current_date - 1, 'weekly_goal', current_date - 1);
delete from public.device_commands where device_id = :'device_id';

select pg_temp.sign_in('69000000-0000-4000-8000-00000000000a');
set local role authenticated;
select public.update_active_habit_metadata_from_app(:'device_id', 'K', null, null, '{}'::jsonb) ->> 'recipe_id' as chosen \gset
reset role;
select pg_temp.assert(:'chosen' = 'simple' and pg_temp.sent_anchors() = (current_date - 1)::text,
  'setup: the switch should send the clamped anchor (yesterday): ' || pg_temp.sent_anchors());
update public.device_commands set status = 'applied', applied_at = now() where device_id = :'device_id';

-- Still behind, several snapshots: nothing more.
select pg_temp.upload(2, current_date - 1, 'simple', current_date - 1);
select pg_temp.upload(3, current_date - 1, 'simple', current_date - 1);
select pg_temp.assert(pg_temp.sent_anchors() = (current_date - 1)::text, 'a board still behind got another command: ' || pg_temp.sent_anchors());

-- The board reaches the habit's start, still on the clamped anchor: the
-- real start goes out once.
select pg_temp.upload(4, current_date, 'simple', current_date - 1);
select pg_temp.upload(5, current_date, 'simple', current_date - 1);
select pg_temp.upload(6, current_date, 'simple', current_date - 1);
select pg_temp.assert(pg_temp.sent_anchors() = (current_date - 1)::text || ',' || current_date::text,
  'the real start was not sent exactly once when the board reached it: ' || pg_temp.sent_anchors());

rollback;
