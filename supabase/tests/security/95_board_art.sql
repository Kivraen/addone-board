-- Art after a check-in (20261224100100).
--
-- Fails if: someone other than the owner, or nobody, can send art to a board; a
-- board that doesn't report art_caps is sent any; a wrong value, an unknown
-- field, a broken piece or a piece without its name gets through; a waiting
-- piece is lost when another setting follows; a try-out has no end or pushes a
-- waiting choice out.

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
returns uuid language sql immutable as $$ select ('94000000-0000-4000-8000-00000000000' || p_letter)::uuid; $$;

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

create function pg_temp.board(p_letter text, p_uid text, p_caps integer default null)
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
      select jsonb_agg(jsonb_build_array(week = 1, false, false, false, false, false, false) order by week)
      from generate_series(1, 21) week
    ),
    p_settings => '{"name":"Habit","timezone":"Pacific/Chatham","weekly_target":3}'::jsonb
      || case when p_caps is null then '{}'::jsonb else jsonb_build_object('art_caps', p_caps) end,
    p_generated_at => now());
  reset role;
  select devices.board_id into board from public.devices devices where devices.hardware_uid = p_uid;
  return board;
end;
$$;



insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't94-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['a', 'b']) letter;

-- A piece of p_pictures pictures, with a changed byte if wanted.
create function pg_temp.piece(p_pictures integer, p_byte integer default 4, p_value integer default 0)
returns text language sql immutable as $$
  select translate(encode(set_byte(
    decode('01' || lpad(to_hex(p_pictures), 2, '0') || '640000' || repeat('0a', 48 + 84 * p_pictures), 'hex'),
    p_byte, p_value), 'base64'), E'+/=\n', '-_');
$$;

create function pg_temp.board_id(p_uid text)
returns uuid language sql stable security definer as $$ select id from public.devices where hardware_uid = p_uid; $$;

create function pg_temp.send(p_letter text, p_uid text, p_choice jsonb)
returns text language sql as $$
  select pg_temp.ask(p_letter, format('select public.send_board_art_from_app(%L, %L) ->> ''status''', pg_temp.board_id(p_uid), p_choice));
$$;

create function pg_temp.waiting(p_uid text)
returns setof jsonb language sql stable as $$
  select commands.payload from public.device_commands commands
  where commands.device_id = pg_temp.board_id(p_uid) and commands.kind = 'apply_board_art' and commands.status = 'queued'
  order by commands.payload ? 'expires_at';
$$;

select pg_temp.board('a', 'AO_T94_NEW', 1);
select pg_temp.board('a', 'AO_T94_OLD');

-- Who.
select pg_temp.assert(pg_temp.send('b', 'AO_T94_NEW', '{"show":"clock"}') = 'P0001', 'someone else can choose what a board shows');
select pg_temp.assert(not has_function_privilege('anon', 'public.send_board_art_from_app(uuid, jsonb)', 'execute'), 'art can be sent without an account');
select pg_temp.assert(not has_function_privilege('authenticated', 'public.board_art_data_is_valid(text)', 'execute'), 'the check of a piece is open to everyone');
select pg_temp.assert(pg_temp.send('a', 'AO_T94_OLD', '{"show":"clock"}') = 'P0001', 'a board that can''t show art is sent some');

-- What.
do $$
declare
  choice text;
begin
  foreach choice in array array[
    '{}', '[]', '"clock"', 'null', '{"show":"film"}', '{"show":null}', '{"show":1}', '{"minutes":61}', '{"minutes":1.5}',
    '{"minutes":"15"}', '{"minutes":-1}', '{"tone":4}', '{"day":256}', '{"goal":1000}', '{"hour12":"yes"}', '{"try":false}', '{"name":"x"}',
    '{"expires_at":"2099-01-01T00:00:00Z"}', '{"piece":"rocket"}', '{"piece":"Rocket!","data":"AQ"}', '{"stop":true,"show":"off"}'
  ] loop
    perform pg_temp.assert(pg_temp.send('a', 'AO_T94_NEW', choice::jsonb) = 'P0001', 'accepted: ' || choice);
  end loop;
end;
$$;
select pg_temp.assert(pg_temp.send('a', 'AO_T94_NEW', jsonb_build_object('piece', 'x', 'data', data)) = 'P0001', 'a broken piece is accepted: ' || why)
from (values
  (pg_temp.piece(1, 0, 2), 'format'), (pg_temp.piece(2, 1, 3), 'length'), (pg_temp.piece(1, 1, 0), 'no pictures'), (pg_temp.piece(33), 'too many'),
  (pg_temp.piece(1, 2, 10), 'too fast'), (pg_temp.piece(1, 3, 200), 'too slow'), ('!' || pg_temp.piece(1), 'text'), ('', 'empty')
) broken(data, why);
select pg_temp.assert(pg_temp.send('a', 'AO_T94_NEW', jsonb_build_object('data', pg_temp.piece(1))) = 'P0001', 'a piece without a name is accepted');
select pg_temp.assert(not exists (select from pg_temp.waiting('AO_T94_NEW')) and not exists (select from pg_temp.waiting('AO_T94_OLD')), 'something refused is waiting for a board');

-- The largest piece fits, and stays when the next choice doesn't have one.
select pg_temp.assert(
  pg_temp.send('a', 'AO_T94_NEW', jsonb_build_object('show', 'piece', 'minutes', 15, 'day', 0, 'goal', 255, 'extra', 14, 'tone', 3, 'hour12', true, 'piece', 'rocket', 'data', pg_temp.piece(32))) = 'queued',
  'a good choice is refused');
select pg_temp.assert(pg_temp.send('a', 'AO_T94_NEW', '{"minutes":0}') = 'queued', 'art until the next day is refused');
select pg_temp.assert(pg_temp.send('a', 'AO_T94_NEW', '{"minutes":60}') = 'queued', 'the minutes are refused');
select pg_temp.assert((select count(*) = 1 and bool_and(payload ->> 'minutes' = '60' and payload ->> 'data' = pg_temp.piece(32) and payload ->> 'piece' = 'rocket')
  from pg_temp.waiting('AO_T94_NEW') payload), 'a waiting piece is lost when the minutes change');

-- A try-out ends, and leaves the choice alone; the next replaces it.
select pg_temp.assert(pg_temp.send('a', 'AO_T94_NEW', '{"try":true,"show":"clock"}') = 'queued', 'a try-out is refused');
select pg_temp.assert(pg_temp.send('a', 'AO_T94_NEW', '{"stop":true}') = 'queued', 'stop is refused');
select pg_temp.assert(
  (select array_agg(payload ? 'stop') = array[false, true] and (array_agg(payload ->> 'minutes'))[1] = '60'
    and (array_agg(payload ->> 'expires_at'))[2] between to_char(timezone('UTC', now()), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
      and to_char(timezone('UTC', now()) + interval '61 seconds', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    from pg_temp.waiting('AO_T94_NEW') payload),
  'a try-out has no end, stays beside "stop" or pushes the choice out');

rollback;
