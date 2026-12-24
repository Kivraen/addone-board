-- Only real colors (20261224090000).
--
-- Fails if: a color name or color that stops the app is stored, by an upload or by the server's own
-- functions; an upload with one is refused; a real color, or a name this server doesn't know yet, is
-- changed; anyone can call the trigger's function.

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

\set owner '94000000-0000-4000-8000-00000000000a'
\set viewer '94000000-0000-4000-8000-00000000000b'

insert into auth.users (id, email, aud, role) values
  (:'owner', 't94-a@example.test', 'authenticated', 'authenticated'),
  (:'viewer', 't94-b@example.test', 'authenticated', 'authenticated');
update public.profiles set display_name = 'Person' where user_id in (:'owner', :'viewer');

-- An upload as the board makes it; p_day lights one more day each time.
create function pg_temp.upload(p_revision integer, p_name jsonb, p_colors jsonb default null)
returns void language plpgsql as $$
begin
  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.upload_device_runtime_snapshot(
    p_hardware_uid => 'AO_T94_000A', p_device_auth_token => 'AO_T94_000A-token', p_revision => p_revision,
    p_current_week_start => date_trunc('week', current_date)::date, p_today_row => 0,
    p_board_days => (
      select jsonb_agg(jsonb_build_array(week <= p_revision, false, false, false, false, false, false) order by week)
      from generate_series(1, 21) week
    ),
    p_settings => jsonb_strip_nulls(jsonb_build_object('name', 'Habit', 'timezone', 'Pacific/Chatham', 'weekly_target', 3, 'palette_preset', p_name))
      || case when p_colors is null then '{}'::jsonb else jsonb_build_object('palette_custom', p_colors) end,
    p_generated_at => now());
  reset role;
end;
$$;

create function pg_temp.row_of_board()
returns public.devices language sql as $$ select devices from public.devices devices where hardware_uid = 'AO_T94_000A'; $$;

select public.register_factory_device('AO_T94_000A', 'AO_T94_000A-token');
select public.claim_device_for_user(:'owner', 'AO_T94_000A');

-- Real values stay exactly as they are, also a name of a later version.
select pg_temp.upload(2, '"ice"', '{"dayOn":"#EAF9FF","weekFail":"#8201d1"}');
select pg_temp.assert((pg_temp.row_of_board()).palette_preset = 'ice'
  and (pg_temp.row_of_board()).palette_custom = '{"dayOn":"#EAF9FF","weekFail":"#8201d1"}', 'a real color was changed');
select pg_temp.upload(3, '"night-sky_2"');
select pg_temp.assert((pg_temp.row_of_board()).palette_preset = 'night-sky_2', 'a name of a later version was changed');
select pg_temp.assert((pg_temp.row_of_board()).palette_custom = '{"dayOn":"#EAF9FF","weekFail":"#8201d1"}', 'an upload without colors changed them');

-- Bad names become the first color, and the upload still arrives.
do $$
declare
  bad text;
  number integer := 3;
begin
  foreach bad in array array['constructor', ' constructor ', '__proto__', 'toString', 'valueOf', 'hasOwnProperty', 'Classic', 'a b', '<b>', E'ice\n', repeat('a', 41)] loop
    number := number + 1;
    perform pg_temp.upload(number, to_jsonb(bad));
    -- The upload itself trims spaces around a name.
    perform pg_temp.assert((pg_temp.row_of_board()).palette_preset = 'classic', format('the name %L was stored', bad));
    perform pg_temp.assert((select max(snapshots.revision) = number from public.device_runtime_snapshots snapshots
      where snapshots.device_id = (pg_temp.row_of_board()).id), format('the upload with %L was lost', bad));
  end loop;
end;
$$;

-- Of the colors only the real ones stay.
select pg_temp.upload(15, '"ice"', '{"dayOn":null,"socket":5,"socketEdge":"red","weekFail":{"a":"#fff"},"weekSuccess":"#38D6FF"}');
select pg_temp.assert((pg_temp.row_of_board()).palette_custom = '{"weekSuccess":"#38D6FF"}', 'a color that is none was stored');
select pg_temp.upload(16, '"ice"', '{"dayOn":null}');
select pg_temp.assert((pg_temp.row_of_board()).palette_custom = '{}', 'a null color was stored');

-- Straight into the table, as the server's own functions write it.
update public.devices set palette_preset = '__proto__', palette_custom = '["#fff"]' where hardware_uid = 'AO_T94_000A';
select pg_temp.assert((pg_temp.row_of_board()).palette_preset = 'classic' and (pg_temp.row_of_board()).palette_custom = '{}', 'a direct write got past');

-- The function can't be called by anyone.
select pg_temp.assert(not has_function_privilege(role_name, 'public.keep_only_real_colors()', 'execute'), role_name || ' may call the trigger function')
from unnest(array['anon', 'authenticated']) role_name;

rollback;
