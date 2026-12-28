-- The setup page saves a first @username in the person's own profile row, then
-- shows their boards (web/setup/src/main.ts, onShow).
--
-- Fails if: the chosen username is replaced by a made-up one, a taken, held or
-- reserved one is accepted or refused without 23505, a refusal shows a board,
-- somebody else's row can be written, or "Keep private" needs a name.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
  end if;
end;
$$;

-- As the page asks: signed in, through the row rules.
create function pg_temp.try_as(p_user uuid, p_sql text)
returns text language plpgsql as $$
declare
  result text := 'ok';
  changed integer;
begin
  perform set_config('request.jwt.claim.sub', p_user::text, true),
    set_config('request.jwt.claim.role', 'authenticated', true),
    set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    if p_sql like 'select%' then
      execute p_sql into result;
    else
      execute p_sql;
      get diagnostics changed = row_count;
      result := changed::text;
    end if;
  exception when others then
    result := sqlstate;
  end;
  reset role;
  return result;
end;
$$;

\set ana '11000000-0000-4000-8000-000000000001'
\set ben '11000000-0000-4000-8000-000000000002'
\set cleo '11000000-0000-4000-8000-000000000003'

insert into auth.users (id, email) values
  (:'ana', 'test-username-ana@example.invalid'),
  (:'ben', 'test-username-ben@example.invalid'),
  (:'cleo', 'test-username-cleo@example.invalid');
update public.community_settings set community_enabled = true where id;
insert into public.reserved_handles (handle) values ('t110reserved') on conflict do nothing;
insert into public.held_handles (handle, held_until) values ('t110held', now() + interval '1 day');

select pg_temp.assert(pg_temp.try_as(:'ana', format('update public.profiles set first_name = %L, last_name = %L where user_id = %L', 'Ana', 'Lima', :'ana')) = '1', 'names');
select pg_temp.assert(pg_temp.try_as(:'ana', format('update public.profiles set username = %L where user_id = %L', 't110ana', :'ana')) = '1', 'a free username was refused');
select pg_temp.assert(pg_temp.try_as(:'ana', $$select public.set_my_boards_shown(true, 'Ana Lima') ->> 'status'$$) = 'ok', 'boards could not be shown');
select pg_temp.assert(
  (select username = 't110ana' and display_name = 'Ana Lima' and community_joined_at is not null and handle_changed_at is null
   from public.profiles where user_id = :'ana'), 'the chosen name or username was not kept');

select pg_temp.assert(pg_temp.try_as(:'ben', format('update public.profiles set username = %L where user_id = %L', name, :'ben')) = '23505', name || ' was not refused as taken')
from unnest(array['t110ana', 't110held', 't110reserved']) as names(name);
select pg_temp.assert((select username is null from public.profiles where user_id = :'ben'), 'a refused username was stored');
select pg_temp.assert(not exists (select 1 from public.board_choices where user_id = :'ben'), 'a refusal answered the question');
select pg_temp.assert(pg_temp.try_as(:'ben', format('update public.profiles set username = %L where user_id = %L', 't110ana27', :'ben')) = '1', 'another username was refused');
-- The page asks again after a lost answer.
select pg_temp.assert(pg_temp.try_as(:'ben', format('update public.profiles set username = %L where user_id = %L', 't110ana27', :'ben')) = '1', 'the same username again was refused');
select pg_temp.assert(pg_temp.try_as(:'ben', format('update public.profiles set username = %L where user_id = %L', 't110other', :'cleo')) = '0', 'somebody else''s row was written');

select pg_temp.assert(pg_temp.try_as(:'cleo', $$select public.set_my_boards_shown(false, null) ->> 'status'$$) = 'ok', 'Keep private needs a name');
select pg_temp.assert(
  (select username is null and community_joined_at is null from public.profiles where user_id = :'cleo'), 'Keep private gave the person a page');
select pg_temp.assert(pg_temp.try_as(:'cleo', $$select public.get_my_board_choice() ->> 'answered'$$) = 'true', 'Keep private was not remembered');

rollback;
