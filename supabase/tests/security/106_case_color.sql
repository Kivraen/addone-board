-- The color a case was printed in (20261229100000).
--
-- Fails if: anyone but the owner can set it, something that is no color gets
-- in, it changes the colors the board itself gets, or somebody who sees the
-- board's colors doesn't see it.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.u(p_letter text)
returns uuid language sql immutable as $$ select ('a0000000-0000-4000-8000-00000000000' || p_letter)::uuid; $$;

create function pg_temp.sign_in(p_user_id uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', p_user_id::text, true),
    set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claims', json_build_object('sub', p_user_id, 'role', 'authenticated')::text, true);
$$;

create function pg_temp.fails(p_sql text)
returns boolean language plpgsql as $$
begin
  execute p_sql;
  return false;
exception when others then
  return true;
end;
$$;

insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't106-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['a', 'b']) letter;
select id as device_id from public.register_factory_device('AO_T106_0001', 't106-token') \gset
select public.claim_device_for_user(pg_temp.u('a'), 'AO_T106_0001') is not null as claimed \gset
update public.devices set palette_custom = '{"dayOn": "#112233"}' where id = :'device_id';
select board_id from public.devices where id = :'device_id' \gset

create function pg_temp.set_color(p_color text)
returns text language sql as $$
  select format('select public.set_case_color(%L, %L)', (select id from public.devices where hardware_uid = 'AO_T106_0001'), p_color);
$$;

select pg_temp.assert(
  (select rows.palette_custom = '{"dayOn": "#112233"}' from public.community_board_card_rows(array[:'board_id'::uuid]) rows),
  'without a case color, a card has only the board''s own colors');

select pg_temp.sign_in(pg_temp.u('b'));
select pg_temp.assert(pg_temp.fails(pg_temp.set_color('#5AA9A3')), 'somebody else set the case color');
select set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true);
select pg_temp.assert(pg_temp.fails(pg_temp.set_color('#5AA9A3')), 'somebody without an account set the case color');
select pg_temp.assert(not has_function_privilege('anon', 'public.set_case_color(uuid, text)', 'execute'), 'anon may call it');

select pg_temp.sign_in(pg_temp.u('a'));
select pg_temp.assert(pg_temp.fails(pg_temp.set_color(wrong)), 'accepted ' || wrong)
from unnest(array['red', '#12345', '#1234567', '', 'constructor', E'#112233\n']) wrong;
select pg_temp.assert(public.set_case_color(:'device_id', '#5aa9a3') = '#5AA9A3', 'the owner sets it');
select pg_temp.assert(
  (select case_color = '#5AA9A3' and palette_custom = '{"dayOn": "#112233"}' from public.devices where id = :'device_id'),
  'it is stored apart from the colors the board gets');
select pg_temp.assert(
  (select rows.palette_custom = '{"dayOn": "#112233", "caseColor": "#5AA9A3"}' from public.community_board_card_rows(array[:'board_id'::uuid]) rows),
  'a card shows it');
select pg_temp.assert(public.set_case_color(:'device_id', null) is null, 'back to speckled white');
select pg_temp.assert((select case_color is null from public.devices where id = :'device_id'), 'speckled white is stored');

rollback;
