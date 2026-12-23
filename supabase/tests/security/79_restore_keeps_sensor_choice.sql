-- A restore leaves the receiving board's light sensor choice alone
-- (20261222100600).
--
-- Fails if any of the three restore functions sends ambient_auto; sends the
-- brightness of a board that ran on automatic; or loses the brightness of
-- one that did not, or any other setting.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'TEST FAILED: %', p_message;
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

insert into auth.users (id, email, aud, role) values
  ('79000000-0000-4000-8000-00000000000a', 't79-owner@example.test', 'authenticated', 'authenticated');

select date_trunc('week', current_date)::date as week_start, current_date - date_trunc('week', current_date)::date as today_row \gset
select jsonb_agg('[false,false,false,false,false,false,false]'::jsonb) as board_days from generate_series(1, 21) \gset

-- An old board that reported p_auto and brightness 70, restored onto a new
-- one in the way p_way names. Returns the settings the new board is sent.
create function pg_temp.restored(p_way text, p_auto boolean, p_week_start date, p_today_row integer, p_days jsonb)
returns jsonb language plpgsql as $$
declare
  tag text := p_way || case when p_auto then '1' else '0' end;
  owner constant uuid := '79000000-0000-4000-8000-00000000000a';
  settings constant jsonb := jsonb_build_object('ambient_auto', p_auto, 'brightness', 70, 'name', 'Run', 'palette_preset', 'classic', 'weekly_target', 3);
  old_board uuid;
  new_device uuid;
begin
  perform public.register_factory_device('AO_T79_OLD' || tag, 't79-old');
  select id into new_device from public.register_factory_device('AO_T79_NEW' || tag, 't79-new');
  perform public.claim_device_for_user(owner, 'AO_T79_OLD' || tag);
  perform public.claim_device_for_user(owner, 'AO_T79_NEW' || tag);
  select board_id into old_board from public.devices where hardware_uid = 'AO_T79_OLD' || tag;

  perform pg_temp.sign_in(null);
  set local role anon;
  perform public.upload_device_runtime_snapshot('AO_T79_OLD' || tag, 't79-old', 5, p_week_start, p_today_row, p_days, settings, null, null, now());
  reset role;

  perform pg_temp.sign_in(owner);
  if p_way = 'backup' then
    perform public.restore_board_backup_to_device((select id from public.board_backups where board_id = old_board), new_device);
  elsif p_way = 'snapshot' then
    perform public.restore_board_snapshot_to_device_from_app(new_device, old_board, p_days, p_week_start, p_today_row, settings);
  else
    perform public.restore_owned_board_to_device_from_app(new_device, old_board);
  end if;
  return (select payload -> 'settings' from public.device_commands where device_id = new_device and kind = 'restore_board_backup');
end;
$$;

create temp table sent as
select way, auto, pg_temp.restored(way, auto, :'week_start', :today_row, :'board_days') as settings
from unnest(array['backup', 'snapshot', 'owned']) way, unnest(array[true, false]) auto;

select pg_temp.assert(settings ->> 'name' = 'Run' and settings ->> 'palette_preset' = 'classic' and settings ? 'weekly_target',
  format('%s: other settings were lost: %s', way, settings)) from sent;
select pg_temp.assert(not settings ? 'ambient_auto', format('%s: the light sensor choice was copied', way)) from sent;
select pg_temp.assert(not settings ? 'brightness', format('%s: the sensor''s upper limit was copied as brightness', way)) from sent where auto;
select pg_temp.assert(settings ->> 'brightness' = '70', format('%s: the chosen brightness was lost', way)) from sent where not auto;

rollback;
