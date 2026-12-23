-- Board modes, third review (cheap fixes) and confirmation review. A
-- snapshot whose week starts more than 7 days after the server's UTC date
-- is refused (a board at UTC+14 still passes); and no day state is written
-- after the server's date + 7 days (a
-- board's today is at most one day ahead of UTC; the old shape also writes
-- the rest of its current week as not done). A board on today's week still
-- writes exactly what it did. The invoker validators have a fixed
-- search_path.
--
-- Fails if: a snapshot dated a year ahead (old shape or day log) is
-- stored or stores day states after current_date + 7; a UTC+14 board is
-- refused; a normal old-shape snapshot does not
-- write its full current week; a validator has no fixed search_path.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.upload(p_revision integer, p_week_start date, p_today_row integer, p_day_log jsonb)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', '', true),
    set_config('request.jwt.claim.role', 'anon', true),
    set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;
  perform public.upload_device_runtime_snapshot('AO_T68_0001', 't68-token', p_revision, p_week_start, p_today_row,
    (select jsonb_agg('[true,true,true,true,true,true,true]'::jsonb) from generate_series(1, 21)),
    '{}'::jsonb, null, null, now(), p_day_log);
  reset role;
end;
$$;

create function pg_temp.try_upload(p_revision integer, p_week_start date, p_today_row integer, p_day_log jsonb)
returns text language plpgsql as $$
begin
  perform pg_temp.upload(p_revision, p_week_start, p_today_row, p_day_log);
  return 'ok';
exception when others then
  reset role;
  return 'error: ' || sqlerrm;
end;
$$;

insert into auth.users (id, email, aud, role) values
  ('68000000-0000-4000-8000-00000000000a', 't68-owner@example.test', 'authenticated', 'authenticated');
select id as device_id from public.register_factory_device('AO_T68_0001', 't68-token') \gset
select public.claim_device_for_user('68000000-0000-4000-8000-00000000000a', 'AO_T68_0001') is not null as claimed \gset

-- Today's week, old shape: all 147 days, including the rest of this week.
select pg_temp.upload(1, date_trunc('week', current_date)::date, (current_date - date_trunc('week', current_date)::date)::integer, null);
select pg_temp.assert(
  (select count(*) from public.device_day_states where device_id = :'device_id') = 147
  and (select max(local_date) from public.device_day_states where device_id = :'device_id') = date_trunc('week', current_date)::date + 6,
  'a normal old-shape snapshot no longer writes its whole current week');

-- A board at UTC+14 (its today one day after the server's UTC date), old
-- shape: accepted.
select timezone('UTC', now())::date + 1 as ahead_today, date_trunc('week', timezone('UTC', now())::date + 1)::date as ahead_week \gset
select pg_temp.try_upload(2, :'ahead_week', (:'ahead_today'::date - :'ahead_week'::date)::integer, null) as ahead \gset
select pg_temp.assert(:'ahead' = 'ok', 'a board at UTC+14 was refused: ' || :'ahead');

-- Confirmation review: a week starting more than 7 days after the server's
-- date is refused (old shape and day log), so it is neither stored nor
-- shown on community cards.
select date_trunc('week', current_date + 360)::date as far_week, timezone('UTC', now())::date + 8 as next_plus_8 \gset
select pg_temp.try_upload(3, :'far_week', 0, null) as far_old \gset
select pg_temp.try_upload(4, :'far_week', 0, jsonb_build_object('end', :'far_week', 'n', 168, 'bits', repeat('ff', 21))) as far_log \gset
select pg_temp.try_upload(5, :'next_plus_8', 0, null) as plus_8 \gset
select pg_temp.assert(
  :'far_old' like '%current_week_start is out of range%' and :'far_log' like '%current_week_start is out of range%'
  and :'plus_8' like '%current_week_start is out of range%'
  and not exists (select 1 from public.device_runtime_snapshots where device_id = :'device_id' and current_week_start > timezone('UTC', now())::date + 7),
  format('a future-dated week was stored: %s / %s / %s', :'far_old', :'far_log', :'plus_8'));
select pg_temp.assert(
  (select count(*) from public.device_day_states where device_id = :'device_id' and local_date > timezone('UTC', now())::date + 7) = 0,
  'a snapshot dated a year ahead stored future day states: '
  || (select max(local_date)::text from public.device_day_states where device_id = :'device_id'));

-- The validators.
select pg_temp.assert(
  (select bool_and(proconfig is not null and 'search_path=public' = any(proconfig))
   from pg_proc where pronamespace = 'public'::regnamespace
     and proname in ('runtime_week_targets_json_is_valid', 'board_backup_is_valid')),
  'an invoker validator has no fixed search_path');
select pg_temp.assert(
  (select count(*) from pg_proc
   where pronamespace = 'public'::regnamespace and proconfig is null
     and proname in (select proname from pg_proc where pronamespace = 'public'::regnamespace and proname like '%_is_valid')) = 0,
  'a public *_is_valid function has no fixed search_path');

rollback;
