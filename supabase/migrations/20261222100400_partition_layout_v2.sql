begin;

-- Firmware releases for the larger update slots.
--
-- Boards flashed over USB from firmware 2.0.0 on have layout
-- addone-dual-ota-v2 (2,031,616 bytes per slot). Boards in use before that
-- keep addone-dual-ota-v1 (1,310,720 bytes) until they are flashed over USB.
-- One image runs on both, so a v1 release suits every board and a v2 release
-- suits only v2 boards. Until now the server compared layouts for equality
-- and would have refused v2 boards every update.
--
-- There is one active release per channel and hardware profile. While that is
-- a v2 release, v1 boards on the channel get no updates.
--
-- check_device_firmware_release (newest: 20261213105000) also stores the
-- layout the board reports, so the owner's update card
-- (get_device_firmware_update_summary, newest: 20260407080000) judges the
-- real layout instead of assuming v1. Both bodies are otherwise unchanged,
-- and so are the signatures and grants.

create or replace function public.firmware_layout_accepts(p_board_layout text, p_release_layout text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(
    p_board_layout = p_release_layout
      or (p_board_layout = 'addone-dual-ota-v2' and p_release_layout = 'addone-dual-ota-v1'),
    false
  );
$$;

revoke all on function public.firmware_layout_accepts(text, text) from public, anon, authenticated;

alter table public.devices
  add column if not exists partition_layout text;

comment on column public.devices.partition_layout is
  'The flash layout the board reported at its last update check. Null: not reported yet.';

alter table public.firmware_releases
  drop constraint firmware_releases_partition_layout_check,
  drop constraint firmware_releases_minimum_partition_layout_check,
  drop constraint firmware_releases_artifact_size_bytes_check,
  add constraint firmware_releases_partition_layout_check
    check (partition_layout in ('addone-dual-ota-v1', 'addone-dual-ota-v2')),
  add constraint firmware_releases_minimum_partition_layout_check
    check (minimum_partition_layout in ('addone-dual-ota-v1', 'addone-dual-ota-v2')),
  -- The image must fit the smallest slot the release names.
  add constraint firmware_releases_artifact_size_bytes_check
    check (
      artifact_size_bytes > 0
      and artifact_size_bytes <= case
        when 'addone-dual-ota-v1' in (partition_layout, minimum_partition_layout) then 1310720
        else 2031616
      end
    );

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
            version_compare := public.compare_firmware_versions(
              candidate_release.firmware_version,
              normalized_current_firmware_version
            );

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
        version_compare := public.compare_firmware_versions(
          candidate_release.firmware_version,
          normalized_current_firmware_version
        );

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
        version_compare := public.compare_firmware_versions(
          candidate_release.firmware_version,
          target_device.firmware_version
        );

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

commit;
