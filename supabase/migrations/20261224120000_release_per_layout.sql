begin;

-- One active firmware release per layout, not one for all boards.
--
-- Boards set up over USB since 2.0.0 have large slots (addone-dual-ota-v2) and
-- the full build. Boards from before have small slots and the small build,
-- which leaves out the web app on the home network and the settings page on
-- the setup hotspot. With one active release in all, either the older boards
-- got no updates or every self-built board lost those pages with an update.
--
-- Now a channel can have an active release for each layout. A board gets the
-- one for its own layout, and without one, as before, a release it can take.
-- Firmware 2.0.0 and later already accepts both.
--
-- Two releases can now have the same version, so the heartbeat records the one
-- the board was installing, else the one for its layout.
--
-- Also: a board with its owner's own build (2.1.4-mine.1) refuses our updates,
-- so the app no longer offers it one.
--
-- And: the answer to a board held the release's whole allowlist, so a stranger's
-- board could read the hardware IDs of other people's boards. No firmware ever
-- read more of it than the mode, so the list is left out.
--
-- To start both for one version: the small one first, then the large one with
-- the small one as previous_stable_release_id. To take both back: the large
-- one first.
--
-- Bodies are otherwise unchanged from 20261222100400 (check, summary),
-- 20260326153000 (envelope), 20260407084500 (reconcile), 20260327143000 (activate) and 20261213105000
-- (rollback); signatures and grants stay.

drop index public.firmware_releases_one_active_per_channel_profile_idx;

create unique index firmware_releases_one_active_per_layout_idx
  on public.firmware_releases (channel, hardware_profile, minimum_partition_layout)
  where status = 'active';

-- The same rule as FirmwareVersion::isOwnBuild in the firmware.
create function public.is_own_firmware_build(p_firmware_version text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(trim(p_firmware_version) ~ '^[0-9]+\.[0-9]+\.[0-9]+-mine(\.[0-9]+)?$', false);
$$;

revoke all on function public.is_own_firmware_build(text) from public, anon, authenticated;

create or replace function public.build_firmware_release_envelope(
  p_release_id text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  target_release public.firmware_releases;
  rollout jsonb;
begin
  select *
  into target_release
  from public.firmware_releases releases
  where releases.release_id = nullif(trim(coalesce(p_release_id, '')), '');

  if not found then
    return null;
  end if;

  rollout := case target_release.rollout_mode
    when 'percentage' then jsonb_build_object(
      'mode', target_release.rollout_mode,
      'value', target_release.rollout_value
    )
    else jsonb_build_object(
      'mode', target_release.rollout_mode
    )
  end;

  return jsonb_build_object(
    'schema_version', target_release.schema_version,
    'release_id', target_release.release_id,
    'firmware_version', target_release.firmware_version,
    'hardware_profile', target_release.hardware_profile,
    'partition_layout', target_release.partition_layout,
    'channel', target_release.channel,
    'status', target_release.status,
    'install_policy', target_release.install_policy,
    'rollout', rollout,
    'artifact', jsonb_build_object(
      'kind', target_release.artifact_kind,
      'url', target_release.artifact_url,
      'sha256', target_release.artifact_sha256,
      'size_bytes', target_release.artifact_size_bytes
    ),
    'compatibility', jsonb_build_object(
      'minimum_partition_layout', target_release.minimum_partition_layout,
      'minimum_confirmed_firmware_version', target_release.minimum_confirmed_firmware_version,
      'minimum_app_version', target_release.minimum_app_version
    ),
    'rollback', jsonb_build_object(
      'previous_stable_release_id', target_release.previous_stable_release_id,
      'allow_downgrade_to_previous_stable', target_release.allow_downgrade_to_previous_stable
    ),
    'boot_confirmation', jsonb_build_object(
      'confirm_window_seconds', target_release.confirm_window_seconds,
      'require_normal_runtime_state', target_release.require_normal_runtime_state,
      'require_cloud_check_in', target_release.require_cloud_check_in
    )
  );
end;
$$;

create or replace function public.check_device_firmware_release(
  p_hardware_uid text,
  p_device_auth_token text,
  p_current_firmware_version text,
  p_current_confirmed_release_id text default null,
  p_current_partition_layout text default null
)
returns table (
  decision public.device_firmware_release_check_decision,
  reason text,
  release jsonb,
  target_release_id text,
  install_authorized boolean,
  request_id uuid,
  command_id uuid,
  requested_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  authenticated_device public.devices;
  normalized_current_firmware_version text := nullif(trim(coalesce(p_current_firmware_version, '')), '');
  normalized_current_release_id text := nullif(trim(coalesce(p_current_confirmed_release_id, '')), '');
  normalized_partition_layout text := nullif(trim(coalesce(p_current_partition_layout, '')), '');
  owner_membership_exists boolean := false;
  candidate_release public.firmware_releases;
  current_release public.firmware_releases;
  current_ota_status public.device_firmware_ota_statuses;
  active_request public.device_firmware_update_requests;
  version_compare integer;
  minimum_compare integer;
  rollout_eligible boolean := false;
  ota_in_progress boolean := false;
  recheck_existing_target boolean := false;
  result_decision public.device_firmware_release_check_decision := 'none';
  result_reason text := 'no_active_release';
  result_release jsonb := null;
  result_target_release_id text := null;
  result_install_authorized boolean := false;
  result_request_id uuid := null;
  result_command_id uuid := null;
  result_requested_at timestamptz := null;
begin
  if normalized_current_firmware_version is null then
    raise exception 'Current firmware version is required.';
  end if;

  if normalized_partition_layout is null then
    raise exception 'Current partition layout is required.';
  end if;

  authenticated_device := public.authenticate_device(p_hardware_uid, p_device_auth_token);

  update public.devices devices
  set
    firmware_version = normalized_current_firmware_version,
    partition_layout = normalized_partition_layout,
    last_seen_at = now(),
    last_sync_at = now()
  where devices.id = authenticated_device.id
  returning * into authenticated_device;

  select exists (
    select 1
    from public.device_memberships memberships
    where memberships.device_id = authenticated_device.id
      and memberships.role = 'owner'
      and memberships.status = 'approved'
  )
  into owner_membership_exists;

  if normalized_current_release_id is not null then
    select *
    into current_release
    from public.firmware_releases releases
    where releases.release_id = normalized_current_release_id;
  end if;

  select *
  into current_ota_status
  from public.device_firmware_ota_statuses statuses
  where statuses.device_id = authenticated_device.id;

  ota_in_progress := current_ota_status.current_state in (
    'requested',
    'downloading',
    'downloaded',
    'verifying',
    'staged',
    'rebooting',
    'pending_confirm'
  );
  recheck_existing_target := ota_in_progress and current_ota_status.target_release_id is not null;

  select *
  into active_request
  from public.device_firmware_update_requests requests
  where requests.device_id = authenticated_device.id
    and requests.status = 'requested'
  order by requests.requested_at desc
  limit 1
  for update;

  if not owner_membership_exists or authenticated_device.account_removal_state <> 'active' then
    result_decision := 'blocked';
    result_reason := 'not_provisioned';
  elsif active_request.id is not null then
    result_request_id := active_request.id;
    result_command_id := active_request.command_id;
    result_requested_at := active_request.requested_at;

    select *
    into candidate_release
    from public.firmware_releases releases
    where releases.release_id = active_request.release_id;

    if not found then
      result_decision := 'blocked';
      result_reason := 'release_not_found';
    elsif ota_in_progress and (
      current_ota_status.target_release_id is null
      or current_ota_status.target_release_id <> candidate_release.release_id
    ) then
      result_decision := 'blocked';
      result_reason := 'ota_already_in_progress';
    elsif candidate_release.hardware_profile <> authenticated_device.hardware_profile then
      result_decision := 'blocked';
      result_reason := 'hardware_profile_mismatch';
    elsif candidate_release.channel <> authenticated_device.firmware_channel then
      result_decision := 'blocked';
      result_reason := 'channel_mismatch';
    elsif not public.firmware_layout_accepts(normalized_partition_layout, candidate_release.minimum_partition_layout) then
      result_decision := 'blocked';
      result_reason := 'partition_layout_mismatch';
    elsif active_request.request_source = 'operator'
      and current_release.release_id is not null
      and current_release.status = 'rolled_back'
      and current_release.allow_downgrade_to_previous_stable = true
      and current_release.previous_stable_release_id = candidate_release.release_id then
      result_decision := 'install_ready';
      result_reason := 'operator_rollback';
      result_release := public.build_firmware_release_envelope(candidate_release.release_id);
      result_target_release_id := candidate_release.release_id;
      result_install_authorized := true;
    else
      if candidate_release.status = 'paused' then
        result_decision := 'blocked';
        result_reason := 'release_paused';
      elsif candidate_release.status = 'rolled_back' then
        result_decision := 'blocked';
        result_reason := 'release_rolled_back';
      elsif candidate_release.status <> 'active' then
        result_decision := 'blocked';
        result_reason := 'release_not_active';
      else
        rollout_eligible := case candidate_release.rollout_mode
          when 'all' then true
          when 'allowlist' then exists (
            select 1
            from public.firmware_release_rollout_allowlist allowlist
            where allowlist.release_id = candidate_release.release_id
              and allowlist.hardware_uid = authenticated_device.hardware_uid
          )
          when 'percentage' then public.device_rollout_bucket(authenticated_device.hardware_uid, candidate_release.release_id) < candidate_release.rollout_value
          else false
        end;

        if not rollout_eligible then
          result_decision := 'blocked';
          result_reason := 'not_in_rollout';
        else
          if normalized_current_release_id = candidate_release.release_id then
            result_decision := 'blocked';
            result_reason := 'version_not_allowed';
          else
            version_compare := case
              when public.is_own_firmware_build(normalized_current_firmware_version) then 0
              else public.compare_firmware_versions(candidate_release.firmware_version, normalized_current_firmware_version)
            end;

            if version_compare is not null and version_compare <= 0 then
              result_decision := 'blocked';
              result_reason := 'version_not_allowed';
            elsif candidate_release.minimum_confirmed_firmware_version is not null then
              minimum_compare := public.compare_firmware_versions(
                normalized_current_firmware_version,
                candidate_release.minimum_confirmed_firmware_version
              );

              if minimum_compare is not null and minimum_compare < 0 then
                result_decision := 'blocked';
                result_reason := 'minimum_version_not_met';
              else
                result_decision := 'install_ready';
              end if;
            else
              result_decision := 'install_ready';
            end if;
          end if;

          if result_decision = 'install_ready' then
            result_reason := case
              when active_request.request_source = 'auto_rollout' then 'auto_apply'
              else 'user_request'
            end;
            result_release := public.build_firmware_release_envelope(candidate_release.release_id);
            result_target_release_id := candidate_release.release_id;
            result_install_authorized := true;
          end if;
        end if;
      end if;
    end if;

    if result_decision = 'blocked' then
      update public.device_firmware_update_requests requests
      set
        status = 'cancelled',
        completed_at = now(),
        last_error = result_reason
      where requests.id = active_request.id
        and requests.status = 'requested';
    end if;
  else
    if recheck_existing_target then
      select *
      into candidate_release
      from public.firmware_releases releases
      where releases.release_id = current_ota_status.target_release_id;
    else
      select *
      into candidate_release
      from public.firmware_releases releases
      where releases.status = 'active'
        and releases.hardware_profile = authenticated_device.hardware_profile
        and releases.channel = authenticated_device.firmware_channel
      order by
        releases.minimum_partition_layout = normalized_partition_layout desc,
        public.firmware_layout_accepts(normalized_partition_layout, releases.minimum_partition_layout) desc
      limit 1;
    end if;

    if not found then
      if recheck_existing_target then
        result_decision := 'blocked';
        result_reason := 'release_not_found';
      else
        result_decision := 'none';
        result_reason := 'no_active_release';
      end if;
    elsif recheck_existing_target and (
      current_ota_status.target_release_id is null
      or current_ota_status.target_release_id <> candidate_release.release_id
    ) then
      result_decision := 'blocked';
      result_reason := 'ota_already_in_progress';
    elsif recheck_existing_target and candidate_release.status = 'paused' then
      result_decision := 'blocked';
      result_reason := 'release_paused';
    elsif recheck_existing_target and candidate_release.status = 'rolled_back' then
      result_decision := 'blocked';
      result_reason := 'release_rolled_back';
    elsif recheck_existing_target and candidate_release.status <> 'active' then
      result_decision := 'blocked';
      result_reason := 'release_not_active';
    elsif not public.firmware_layout_accepts(normalized_partition_layout, candidate_release.minimum_partition_layout) then
      result_decision := 'blocked';
      result_reason := 'partition_layout_mismatch';
      result_release := public.build_firmware_release_envelope(candidate_release.release_id);
      result_target_release_id := candidate_release.release_id;
    else
      rollout_eligible := case candidate_release.rollout_mode
        when 'all' then true
        when 'allowlist' then exists (
          select 1
          from public.firmware_release_rollout_allowlist allowlist
          where allowlist.release_id = candidate_release.release_id
            and allowlist.hardware_uid = authenticated_device.hardware_uid
        )
        when 'percentage' then public.device_rollout_bucket(authenticated_device.hardware_uid, candidate_release.release_id) < candidate_release.rollout_value
        else false
      end;

      if not rollout_eligible then
        result_decision := case
          when recheck_existing_target then 'blocked'
          else 'none'
        end;
        result_reason := 'not_in_rollout';
      elsif normalized_current_release_id = candidate_release.release_id then
        result_decision := case
          when recheck_existing_target then 'blocked'
          else 'none'
        end;
        result_reason := case
          when recheck_existing_target then 'version_not_allowed'
          else 'up_to_date'
        end;
      else
        version_compare := case
          when public.is_own_firmware_build(normalized_current_firmware_version) then 0
          else public.compare_firmware_versions(candidate_release.firmware_version, normalized_current_firmware_version)
        end;

        if version_compare is not null and version_compare <= 0 then
          result_decision := case
            when recheck_existing_target then 'blocked'
            else 'none'
          end;
          result_reason := case
            when recheck_existing_target then 'version_not_allowed'
            else 'up_to_date'
          end;
        elsif candidate_release.minimum_confirmed_firmware_version is not null then
          minimum_compare := public.compare_firmware_versions(
            normalized_current_firmware_version,
            candidate_release.minimum_confirmed_firmware_version
          );

          if minimum_compare is not null and minimum_compare < 0 then
            result_decision := 'blocked';
            result_reason := 'minimum_version_not_met';
          else
            result_release := public.build_firmware_release_envelope(candidate_release.release_id);
            result_target_release_id := candidate_release.release_id;
            result_decision := case
              when recheck_existing_target then 'install_ready'
              when candidate_release.install_policy = 'auto_apply' then 'install_ready'
              else 'available'
            end;
            result_reason := case
              when recheck_existing_target then 'in_progress_recheck'
              when candidate_release.install_policy = 'auto_apply' then 'auto_apply'
              else 'user_confirmation_required'
            end;
            result_install_authorized := recheck_existing_target or candidate_release.install_policy = 'auto_apply';
          end if;
        else
          result_release := public.build_firmware_release_envelope(candidate_release.release_id);
          result_target_release_id := candidate_release.release_id;
          result_decision := case
            when recheck_existing_target then 'install_ready'
            when candidate_release.install_policy = 'auto_apply' then 'install_ready'
            else 'available'
          end;
          result_reason := case
            when recheck_existing_target then 'in_progress_recheck'
            when candidate_release.install_policy = 'auto_apply' then 'auto_apply'
            else 'user_confirmation_required'
          end;
          result_install_authorized := recheck_existing_target or candidate_release.install_policy = 'auto_apply';
        end if;
      end if;
    end if;
  end if;

  -- R2 firmware floor: a board with an identity is never offered, or
  -- authorised to install, a release below identity_min_firmware_version.
  -- This covers the previous-stable rollback branch too.
  if result_target_release_id is not null
     and result_decision in ('install_ready', 'available')
     and exists (
       select 1
       from public.device_identities identities
       where identities.device_id = authenticated_device.id
     )
     and public.firmware_version_below_identity_floor((
       select releases.firmware_version
       from public.firmware_releases releases
       where releases.release_id = result_target_release_id
     )) then
    if active_request.id is not null then
      update public.device_firmware_update_requests requests
      set
        status = 'cancelled',
        completed_at = now(),
        last_error = 'identity_floor'
      where requests.id = active_request.id
        and requests.status = 'requested';
    end if;

    result_decision := 'blocked';
    result_reason := 'identity_floor';
    result_release := null;
    result_target_release_id := null;
    result_install_authorized := false;
  end if;

  return query
  select
    result_decision,
    result_reason,
    result_release,
    result_target_release_id,
    result_install_authorized,
    result_request_id,
    result_command_id,
    result_requested_at;
end;
$$;

create or replace function public.get_device_firmware_update_summary(
  p_device_id uuid,
  p_app_version text default null
)
returns table (
  device_id uuid,
  current_firmware_version text,
  current_firmware_channel text,
  current_state public.device_firmware_ota_state,
  target_release_id text,
  confirmed_release_id text,
  reported_firmware_version text,
  last_failure_code text,
  last_failure_detail text,
  last_requested_at timestamptz,
  last_reported_at timestamptz,
  ota_started_at timestamptz,
  ota_completed_at timestamptz,
  available_release_id text,
  available_firmware_version text,
  available_install_policy public.firmware_release_install_policy,
  minimum_app_version text,
  minimum_confirmed_firmware_version text,
  availability_reason text,
  update_available boolean,
  can_request_update boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  target_device public.devices;
  current_ota_status public.device_firmware_ota_statuses;
  status_target_release public.firmware_releases;
  status_confirmed_release public.firmware_releases;
  candidate_release public.firmware_releases;
  normalized_app_version text := nullif(trim(coalesce(p_app_version, '')), '');
  version_compare integer := null;
  minimum_compare integer := null;
  app_compare integer := null;
  rollout_eligible boolean := false;
  ota_in_progress boolean := false;
  result_available_release_id text := null;
  result_available_firmware_version text := null;
  result_available_install_policy public.firmware_release_install_policy := null;
  result_minimum_app_version text := null;
  result_minimum_confirmed_firmware_version text := null;
  result_reason text := 'no_active_release';
  computed_update_available boolean := false;
  computed_can_request_update boolean := false;
  stale_summary_status boolean := false;
  visible_current_state public.device_firmware_ota_state := null;
  visible_target_release_id text := null;
  visible_confirmed_release_id text := null;
  visible_reported_firmware_version text := null;
  visible_last_failure_code text := null;
  visible_last_failure_detail text := null;
  visible_last_requested_at timestamptz := null;
  visible_last_reported_at timestamptz := null;
  visible_ota_started_at timestamptz := null;
  visible_ota_completed_at timestamptz := null;
begin
  if auth.uid() is null and auth.role() <> 'service_role' then
    raise exception 'Authentication required.';
  end if;

  if auth.role() <> 'service_role' and not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can view firmware update status for this device.';
  end if;

  select *
  into target_device
  from public.devices devices
  where devices.id = p_device_id;

  if not found then
    raise exception 'Device not found.';
  end if;

  select *
  into current_ota_status
  from public.device_firmware_ota_statuses statuses
  where statuses.device_id = p_device_id;

  if current_ota_status.device_id is not null then
    if current_ota_status.target_release_id is not null then
      select *
      into status_target_release
      from public.firmware_releases releases
      where releases.release_id = current_ota_status.target_release_id;
    end if;

    if current_ota_status.confirmed_release_id is not null then
      select *
      into status_confirmed_release
      from public.firmware_releases releases
      where releases.release_id = current_ota_status.confirmed_release_id;
    end if;

    stale_summary_status :=
      (
        status_target_release.release_id is not null
        and status_target_release.status = 'rolled_back'
        and target_device.firmware_version is distinct from status_target_release.firmware_version
      )
      or (
        status_confirmed_release.release_id is not null
        and target_device.firmware_version is distinct from status_confirmed_release.firmware_version
      );

    if not stale_summary_status then
      visible_current_state := current_ota_status.current_state;
      visible_target_release_id := current_ota_status.target_release_id;
      visible_confirmed_release_id := current_ota_status.confirmed_release_id;
      visible_reported_firmware_version := current_ota_status.reported_firmware_version;
      visible_last_failure_code := current_ota_status.last_failure_code;
      visible_last_failure_detail := current_ota_status.last_failure_detail;
      visible_last_requested_at := current_ota_status.last_requested_at;
      visible_last_reported_at := current_ota_status.last_reported_at;
      visible_ota_started_at := current_ota_status.ota_started_at;
      visible_ota_completed_at := current_ota_status.ota_completed_at;
    end if;
  end if;

  ota_in_progress := coalesce(visible_current_state in (
    'requested',
    'downloading',
    'downloaded',
    'verifying',
    'staged',
    'rebooting',
    'pending_confirm'
  ), false);

  if ota_in_progress and visible_target_release_id is not null then
    select *
    into candidate_release
    from public.firmware_releases releases
    where releases.release_id = visible_target_release_id;
  else
    select *
    into candidate_release
    from public.firmware_releases releases
    where releases.status = 'active'
      and releases.hardware_profile = target_device.hardware_profile
      and releases.channel = target_device.firmware_channel
    order by
      releases.minimum_partition_layout = coalesce(target_device.partition_layout, 'addone-dual-ota-v1') desc,
      public.firmware_layout_accepts(
        coalesce(target_device.partition_layout, 'addone-dual-ota-v1'),
        releases.minimum_partition_layout
      ) desc
    limit 1;
  end if;

  if target_device.account_removal_state <> 'active' then
    result_reason := 'device_not_active';
  elsif candidate_release.release_id is null then
    result_reason := 'no_active_release';
  else
    result_available_release_id := candidate_release.release_id;
    result_available_firmware_version := candidate_release.firmware_version;
    result_available_install_policy := candidate_release.install_policy;
    result_minimum_app_version := candidate_release.minimum_app_version;
    result_minimum_confirmed_firmware_version := candidate_release.minimum_confirmed_firmware_version;

    if ota_in_progress and (
      visible_target_release_id is null
      or visible_target_release_id <> candidate_release.release_id
    ) then
      result_reason := 'ota_already_in_progress';
    elsif candidate_release.status = 'paused' then
      result_reason := 'release_paused';
    elsif candidate_release.status = 'rolled_back' then
      result_reason := 'release_rolled_back';
    elsif candidate_release.status <> 'active' then
      result_reason := 'release_not_active';
    elsif not public.firmware_layout_accepts(
      -- A board that has not checked for updates since this migration.
      coalesce(target_device.partition_layout, 'addone-dual-ota-v1'),
      candidate_release.minimum_partition_layout
    ) then
      result_reason := 'partition_layout_unknown';
    else
      rollout_eligible := case candidate_release.rollout_mode
        when 'all' then true
        when 'allowlist' then exists (
          select 1
          from public.firmware_release_rollout_allowlist allowlist
          where allowlist.release_id = candidate_release.release_id
            and allowlist.hardware_uid = target_device.hardware_uid
        )
        when 'percentage' then public.device_rollout_bucket(target_device.hardware_uid, candidate_release.release_id) < candidate_release.rollout_value
        else false
      end;

      if not rollout_eligible then
        result_reason := 'not_in_rollout';
      else
        version_compare := case
          when public.is_own_firmware_build(target_device.firmware_version) then 0
          else public.compare_firmware_versions(candidate_release.firmware_version, target_device.firmware_version)
        end;

        if version_compare is not null and version_compare <= 0 then
          result_reason := 'up_to_date';
        else
          if candidate_release.minimum_confirmed_firmware_version is not null then
            minimum_compare := public.compare_firmware_versions(
              target_device.firmware_version,
              candidate_release.minimum_confirmed_firmware_version
            );
          end if;

          if candidate_release.minimum_confirmed_firmware_version is not null
            and minimum_compare is not null
            and minimum_compare < 0 then
            result_reason := 'minimum_version_not_met';
          elsif candidate_release.minimum_app_version is not null then
            if normalized_app_version is null then
              result_reason := 'minimum_app_version_unknown';
            else
              app_compare := public.compare_firmware_versions(
                normalized_app_version,
                candidate_release.minimum_app_version
              );

              if app_compare is null then
                result_reason := 'minimum_app_version_unknown';
              elsif app_compare < 0 then
                result_reason := 'minimum_app_version_not_met';
              else
                result_reason := case
                  when ota_in_progress then 'in_progress_recheck'
                  when candidate_release.install_policy = 'auto_apply' then 'auto_apply'
                  else 'user_confirmation_required'
                end;
                computed_update_available := not ota_in_progress;
                computed_can_request_update := not ota_in_progress;
              end if;
            end if;
          else
            result_reason := case
              when ota_in_progress then 'in_progress_recheck'
              when candidate_release.install_policy = 'auto_apply' then 'auto_apply'
              else 'user_confirmation_required'
            end;
            computed_update_available := not ota_in_progress;
            computed_can_request_update := not ota_in_progress;
          end if;
        end if;
      end if;
    end if;
  end if;

  return query
  select
    p_device_id,
    target_device.firmware_version,
    target_device.firmware_channel,
    visible_current_state,
    visible_target_release_id,
    visible_confirmed_release_id,
    visible_reported_firmware_version,
    visible_last_failure_code,
    visible_last_failure_detail,
    visible_last_requested_at,
    visible_last_reported_at,
    visible_ota_started_at,
    visible_ota_completed_at,
    result_available_release_id,
    result_available_firmware_version,
    result_available_install_policy,
    result_minimum_app_version,
    result_minimum_confirmed_firmware_version,
    result_reason,
    computed_update_available,
    computed_can_request_update;
end;
$$;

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
  releases.release_id is not distinct from current_status.target_release_id desc,
  releases.minimum_partition_layout = coalesce(target_device.partition_layout, 'addone-dual-ota-v1') desc,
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

create or replace function public.operator_activate_firmware_release(
  p_release_id text
)
returns table (
  release_id text,
  status public.firmware_release_status,
  firmware_version text,
  previous_stable_release_id text,
  archived_release_id text,
  archived_release_status public.firmware_release_status,
  rollout_mode public.firmware_release_rollout_mode,
  rollout_value integer,
  allowlist_count bigint,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_release_id text := nullif(trim(coalesce(p_release_id, '')), '');
  target_release public.firmware_releases;
  current_active public.firmware_releases;
  result_allowlist_count bigint := 0;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Operator activation requires service role.';
  end if;

  if normalized_release_id is null then
    raise exception 'Release ID is required.';
  end if;

  select *
  into target_release
  from public.firmware_releases releases
  where releases.release_id = normalized_release_id
  for update;

  if not found then
    raise exception 'Firmware release not found.';
  end if;

  if target_release.status = 'rolled_back' then
    raise exception 'Rolled-back releases cannot be reactivated.';
  elsif target_release.status = 'archived' then
    raise exception 'Archived releases cannot be activated directly. Use rollback to restore the previous stable release.';
  end if;

  if target_release.status = 'active' then
    select count(*)
    into result_allowlist_count
    from public.firmware_release_rollout_allowlist entries
    where entries.release_id = target_release.release_id;

    return query
    select
      target_release.release_id,
      target_release.status,
      target_release.firmware_version,
      target_release.previous_stable_release_id,
      null::text,
      null::public.firmware_release_status,
      target_release.rollout_mode,
      target_release.rollout_value,
      result_allowlist_count,
      target_release.updated_at;
    return;
  end if;

  if target_release.previous_stable_release_id is null then
    raise exception 'Target release must declare previous_stable_release_id before activation.';
  end if;

  select *
  into current_active
  from public.firmware_releases releases
  where releases.channel = target_release.channel
    and releases.hardware_profile = target_release.hardware_profile
    and releases.minimum_partition_layout = target_release.minimum_partition_layout
    and releases.status = 'active'
  for update;

  if not found then
    -- The first release for a layout: its fallback is the active release those
    -- boards could take until now.
    if not exists (
      select 1
      from public.firmware_releases previous
      where previous.release_id = target_release.previous_stable_release_id
        and previous.channel = target_release.channel
        and previous.hardware_profile = target_release.hardware_profile
        and previous.status = 'active'
        and public.firmware_layout_accepts(target_release.minimum_partition_layout, previous.minimum_partition_layout)
    ) then
      raise exception 'No active release exists for this channel, hardware profile and layout.';
    end if;

    update public.firmware_releases releases
    set status = 'active'
    where releases.release_id = target_release.release_id
    returning * into target_release;

    select count(*)
    into result_allowlist_count
    from public.firmware_release_rollout_allowlist entries
    where entries.release_id = target_release.release_id;

    return query
    select
      target_release.release_id,
      target_release.status,
      target_release.firmware_version,
      target_release.previous_stable_release_id,
      null::text,
      null::public.firmware_release_status,
      target_release.rollout_mode,
      target_release.rollout_value,
      result_allowlist_count,
      target_release.updated_at;
    return;
  end if;

  if current_active.release_id = target_release.release_id then
    raise exception 'Target release is already active.';
  end if;

  if target_release.previous_stable_release_id <> current_active.release_id then
    raise exception 'Target release previous_stable_release_id must match the current active release.';
  end if;

  update public.firmware_releases releases
  set status = 'archived'
  where releases.release_id = current_active.release_id
  returning * into current_active;

  update public.firmware_releases releases
  set status = 'active'
  where releases.release_id = target_release.release_id
  returning * into target_release;

  select count(*)
  into result_allowlist_count
  from public.firmware_release_rollout_allowlist entries
  where entries.release_id = target_release.release_id;

  return query
  select
    target_release.release_id,
    target_release.status,
    target_release.firmware_version,
    target_release.previous_stable_release_id,
    current_active.release_id,
    current_active.status,
    target_release.rollout_mode,
    target_release.rollout_value,
    result_allowlist_count,
    target_release.updated_at;
end;
$$;

create or replace function public.operator_rollback_firmware_release(
  p_release_id text
)
returns table (
  rolled_back_release_id text,
  rolled_back_status public.firmware_release_status,
  rollback_target_release_id text,
  rollback_target_status public.firmware_release_status,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_release_id text := nullif(trim(coalesce(p_release_id, '')), '');
  target_release public.firmware_releases;
  rollback_target public.firmware_releases;
  current_active public.firmware_releases;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Operator rollback requires service role.';
  end if;

  if normalized_release_id is null then
    raise exception 'Release ID is required.';
  end if;

  select *
  into target_release
  from public.firmware_releases releases
  where releases.release_id = normalized_release_id
  for update;

  if not found then
    raise exception 'Firmware release not found.';
  end if;

  if target_release.status = 'draft' then
    raise exception 'Draft releases cannot be rolled back.';
  end if;

  if target_release.previous_stable_release_id is null or target_release.allow_downgrade_to_previous_stable <> true then
    raise exception 'Release does not declare a previous stable rollback target.';
  end if;

  select *
  into rollback_target
  from public.firmware_releases releases
  where releases.release_id = target_release.previous_stable_release_id
  for update;

  if not found then
    raise exception 'Previous stable release not found.';
  end if;

  if rollback_target.status = 'rolled_back' then
    raise exception 'Previous stable release is already rolled back and cannot be restored.';
  elsif rollback_target.status = 'draft' then
    raise exception 'Previous stable release is still draft and cannot be restored.';
  end if;

  select *
  into current_active
  from public.firmware_releases releases
  where releases.channel = target_release.channel
    and releases.hardware_profile = target_release.hardware_profile
    and releases.minimum_partition_layout = target_release.minimum_partition_layout
    and releases.status = 'active'
  for update;

  if found and current_active.release_id not in (target_release.release_id, rollback_target.release_id) then
    raise exception 'Another release is currently active for this channel and hardware profile.';
  end if;

  -- The first release for the large slots falls back to one for the small
  -- slots. That one can only stay active, not come back over a newer one.
  if rollback_target.status <> 'active' and exists (
    select 1
    from public.firmware_releases others
    where others.channel = rollback_target.channel
      and others.hardware_profile = rollback_target.hardware_profile
      and others.minimum_partition_layout = rollback_target.minimum_partition_layout
      and others.status = 'active'
      and others.release_id <> target_release.release_id
  ) then
    raise exception 'A newer release than the previous stable one is active for its layout.';
  end if;

  -- R2 firmware floor: never reactivate a release below the floor while a
  -- board with an identity is on its channel and hardware profile.
  if public.firmware_version_below_identity_floor(rollback_target.firmware_version)
     and exists (
       select 1
       from public.devices devices
       join public.device_identities identities
         on identities.device_id = devices.id
       where devices.firmware_channel = rollback_target.channel
         and devices.hardware_profile = rollback_target.hardware_profile
     ) then
    raise exception 'Previous stable release is below the minimum version for boards with an identity.';
  end if;

  if target_release.status <> 'rolled_back' then
    update public.firmware_releases releases
    set status = 'rolled_back'
    where releases.release_id = target_release.release_id
    returning * into target_release;
  end if;

  if rollback_target.status <> 'active' then
    update public.firmware_releases releases
    set status = 'active'
    where releases.release_id = rollback_target.release_id
    returning * into rollback_target;
  end if;

  return query
  select
    target_release.release_id,
    target_release.status,
    rollback_target.release_id,
    rollback_target.status,
    greatest(target_release.updated_at, rollback_target.updated_at);
end;
$$;

commit;
