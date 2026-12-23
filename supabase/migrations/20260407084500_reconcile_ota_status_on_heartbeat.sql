begin;

create or replace function public.reconcile_device_firmware_ota_status_from_device_state(
  p_device_id uuid
)
returns public.device_firmware_ota_statuses
language plpgsql
security definer
set search_path = public
as $$
declare
  target_device public.devices;
  current_status public.device_firmware_ota_statuses;
  matched_release public.firmware_releases;
  progress_state boolean := false;
  needs_reconcile boolean := false;
begin
  select *
  into target_device
  from public.devices devices
  where devices.id = p_device_id;

  if not found then
    raise exception 'Device not found.';
  end if;

  select *
  into current_status
  from public.device_firmware_ota_statuses statuses
  where statuses.device_id = p_device_id
  for update;

  if not found then
    return null;
  end if;

  select *
  into matched_release
  from public.firmware_releases releases
  where releases.hardware_profile = target_device.hardware_profile
    and releases.channel = target_device.firmware_channel
    and releases.firmware_version = target_device.firmware_version
  order by case releases.status
    when 'active' then 0
    when 'paused' then 1
    when 'archived' then 2
    when 'rolled_back' then 3
    else 4
  end,
  releases.created_at desc
  limit 1;

  progress_state := current_status.current_state in (
    'requested',
    'downloading',
    'downloaded',
    'verifying',
    'staged',
    'rebooting',
    'pending_confirm'
  );

  needs_reconcile :=
    current_status.reported_firmware_version is distinct from target_device.firmware_version
    or (
      matched_release.release_id is not null
      and current_status.confirmed_release_id is distinct from matched_release.release_id
    )
    or (
      progress_state
      and matched_release.release_id is distinct from current_status.target_release_id
    );

  if not needs_reconcile then
    return current_status;
  end if;

  update public.device_firmware_ota_statuses statuses
  set
    current_state = case
      when matched_release.release_id is not null then 'succeeded'
      when progress_state then 'rolled_back'
      else statuses.current_state
    end,
    target_release_id = case
      when matched_release.release_id is not null then matched_release.release_id
      when progress_state then null
      else statuses.target_release_id
    end,
    confirmed_release_id = case
      when matched_release.release_id is not null then matched_release.release_id
      else statuses.confirmed_release_id
    end,
    reported_firmware_version = target_device.firmware_version,
    last_failure_code = case
      when matched_release.release_id is not null then null
      when progress_state then coalesce(statuses.last_failure_code, 'firmware_version_mismatch')
      else statuses.last_failure_code
    end,
    last_failure_detail = case
      when matched_release.release_id is not null then null
      when progress_state then coalesce(
        statuses.last_failure_detail,
        format(
          'Device reported firmware %s while OTA state %s for %s no longer matched the installed image.',
          coalesce(target_device.firmware_version, 'unknown'),
          coalesce(statuses.current_state::text, 'unknown'),
          coalesce(statuses.target_release_id, 'unknown release')
        )
      )
      else statuses.last_failure_detail
    end,
    last_reported_at = now(),
    ota_completed_at = case
      when matched_release.release_id is not null or progress_state
        then coalesce(statuses.ota_completed_at, now())
      else statuses.ota_completed_at
    end
  where statuses.device_id = p_device_id
  returning * into current_status;

  return current_status;
end;
$$;

create or replace function public.device_heartbeat(
  p_hardware_uid text,
  p_device_auth_token text,
  p_firmware_version text default null,
  p_hardware_profile text default null,
  p_last_sync_at timestamptz default now()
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

  return authenticated_device;
end;
$$;

do $$
declare
  status_row record;
begin
  for status_row in
    select statuses.device_id
    from public.device_firmware_ota_statuses statuses
  loop
    perform public.reconcile_device_firmware_ota_status_from_device_state(status_row.device_id);
  end loop;
end;
$$;

commit;
