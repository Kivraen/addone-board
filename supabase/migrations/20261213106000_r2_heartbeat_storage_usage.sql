begin;

-- R2 (board identity), Phase A: the heartbeat reports storage usage
-- (nvs_get_stats used and free entries), so an automatic storage erase by the
-- Arduino core can be seen coming (design section 2, "Storage rules").
--
-- Dropped and recreated in this one transaction so there is never a second
-- overload: with two, a call that leaves out the new arguments would be
-- ambiguous to PostgREST. Old callers, the gateway included, resolve through
-- the defaults. Body otherwise identical to
-- 20260407084500_reconcile_ota_status_on_heartbeat.sql:126-158.
--
-- Values outside 0..65535 are ignored rather than refused, so a firmware bug
-- in this report can never stop the heartbeat.

-- Both signatures are dropped first so the file can be re-run.
drop function if exists public.device_heartbeat(text, text, text, text, timestamptz);
drop function if exists public.device_heartbeat(text, text, text, text, timestamptz, integer, integer);

create function public.device_heartbeat(
  p_hardware_uid text,
  p_device_auth_token text,
  p_firmware_version text default null,
  p_hardware_profile text default null,
  p_last_sync_at timestamptz default now(),
  p_nvs_used_entries integer default null,
  p_nvs_free_entries integer default null
)
returns public.devices
language plpgsql
security definer
set search_path = public
as $$
declare
  authenticated_device public.devices;
  normalized_profile text := nullif(trim(coalesce(p_hardware_profile, '')), '');
  normalized_firmware text := nullif(trim(coalesce(p_firmware_version, '')), '');
  used_entries integer := case when p_nvs_used_entries between 0 and 65535 then p_nvs_used_entries end;
  free_entries integer := case when p_nvs_free_entries between 0 and 65535 then p_nvs_free_entries end;
begin
  authenticated_device := public.authenticate_device(p_hardware_uid, p_device_auth_token);

  update public.devices devices
  set
    hardware_profile = coalesce(normalized_profile, devices.hardware_profile),
    firmware_version = coalesce(normalized_firmware, devices.firmware_version),
    last_seen_at = now(),
    last_sync_at = coalesce(p_last_sync_at, now())
  where devices.id = authenticated_device.id
  returning * into authenticated_device;

  perform public.reconcile_device_firmware_ota_status_from_device_state(authenticated_device.id);

  if used_entries is not null or free_entries is not null then
    insert into public.device_health (device_id, nvs_used_entries, nvs_free_entries, reported_at)
    values (authenticated_device.id, used_entries, free_entries, now())
    on conflict (device_id) do update
    set
      nvs_used_entries = excluded.nvs_used_entries,
      nvs_free_entries = excluded.nvs_free_entries,
      reported_at = excluded.reported_at;
  end if;

  return authenticated_device;
end;
$$;

revoke all on function public.device_heartbeat(text, text, text, text, timestamptz, integer, integer) from public, anon, authenticated, service_role;
grant execute on function public.device_heartbeat(text, text, text, text, timestamptz, integer, integer) to anon, authenticated, service_role;

commit;
