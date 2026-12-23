-- F1, the account's first board (20261222200200).
--
-- Fails if: an account's board from before, or a second one, counts as its
-- first; the first one doesn't.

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

create function pg_temp.u(p_letter text)
returns uuid language sql immutable as $$ select ('81000000-0000-4000-8000-00000000000' || p_letter)::uuid; $$;

-- One text answer of a query, as this person.
create function pg_temp.ask(p_letter text, p_sql text)
returns text language plpgsql as $$
declare
  result text;
begin
  perform pg_temp.sign_in(pg_temp.u(p_letter));
  set local role authenticated;
  begin
    execute p_sql into result;
  exception when others then
    result := sqlstate;
  end;
  reset role;
  return result;
end;
$$;

create function pg_temp.board(p_letter text, p_uid text, p_lit boolean default true)
returns uuid language plpgsql as $$
declare
  board uuid;
begin
  perform public.register_factory_device(p_uid, p_uid || '-token');
  perform public.claim_device_for_user(pg_temp.u(p_letter), p_uid);
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.upload_device_runtime_snapshot(
    p_hardware_uid => p_uid, p_device_auth_token => p_uid || '-token', p_revision => 4,
    p_current_week_start => date_trunc('week', current_date)::date, p_today_row => 0,
    p_board_days => (
      select jsonb_agg(jsonb_build_array(p_lit and week = 1, false, false, false, false, false, false) order by week)
      from generate_series(1, 21) week
    ),
    p_settings => '{"name":"Habit","timezone":"Pacific/Chatham","weekly_target":3}'::jsonb,
    p_generated_at => now());
  reset role;
  select devices.board_id into board from public.devices devices where devices.hardware_uid = p_uid;
  return board;
end;
$$;


insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't81-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['a', 'b']) letter;
select pg_temp.board('a', 'AO_T81_000A') as a_board \gset
select pg_temp.board('a', 'AO_T81_001A') as a_second \gset

create function pg_temp.first_board(p_letter text)
returns text language sql as $$ select pg_temp.ask(p_letter, 'select public.get_my_board_choice() ->> ''first_board'''); $$;

select pg_temp.assert(pg_temp.first_board('b') = 'false', 'no board counts as the first one');
select pg_temp.board('b', 'AO_T81_000B') as b_board \gset
select pg_temp.assert(pg_temp.first_board('b') = 'true', 'a first board is not one');
update public.boards set created_at = now() - interval '2 days' where id = :'b_board';
select pg_temp.assert(pg_temp.first_board('b') = 'false', 'a board from before counts as the first one');
select pg_temp.assert(pg_temp.first_board('a') = 'false', 'a second board counts as the first one');

rollback;
