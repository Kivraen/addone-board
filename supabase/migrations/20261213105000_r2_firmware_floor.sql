begin;

-- R2 (board identity), Phase A: the firmware floor (design 3.9).
-- One setting, device_identity_settings.identity_min_firmware_version (null
-- until rollout step 4). For a board that has an identity:
--   * check_device_firmware_release answers blocked / identity_floor for any
--     target below the floor, including the previous-stable branch;
--   * begin_firmware_update refuses such a target;
--   * operator_rollback_firmware_release refuses to reactivate a release
--     below the floor while any board with an identity is on its channel
--     and hardware profile.
-- A version compare_firmware_versions cannot read counts as below the floor.
-- Bodies otherwise identical to the newest definitions
-- (20260326153000:549, :766; 20260327143000:220). Signatures and grants are
-- unchanged.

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
    elsif normalized_partition_layout <> candidate_release.minimum_partition_layout then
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
    elsif normalized_partition_layout <> candidate_release.minimum_partition_layout then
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

create or replace function public.begin_firmware_update(
  p_device_id uuid,
  p_release_id text,
  p_request_id uuid default gen_random_uuid(),
  p_request_source public.device_firmware_update_request_source default 'user'
)
returns table (
  request_id uuid,
  command_id uuid,
  release_id text,
  request_status public.device_firmware_update_request_status,
  command_status public.device_command_status,
  requested_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  target_device public.devices;
  target_release public.firmware_releases;
  queued_command public.device_commands;
  existing_request public.device_firmware_update_requests;
  created_request public.device_firmware_update_requests;
  current_ota_status public.device_firmware_ota_statuses;
  normalized_release_id text := nullif(trim(coalesce(p_release_id, '')), '');
  normalized_request_key text := format(
    'begin-firmware-update:%s:%s',
    p_device_id,
    coalesce(p_request_id::text, '')
  );
begin
  if auth.uid() is null and auth.role() <> 'service_role' then
    raise exception 'Authentication required.';
  end if;

  if auth.role() <> 'service_role' and p_request_source <> 'user' then
    raise exception 'Only operator flows can set a non-user firmware update request source.';
  end if;

  if auth.role() <> 'service_role' and not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can request firmware updates for this device.';
  end if;

  if normalized_release_id is null then
    raise exception 'Release ID is required.';
  end if;

  select *
  into target_device
  from public.devices devices
  where devices.id = p_device_id
  for update;

  if not found then
    raise exception 'Device not found.';
  end if;

  if target_device.account_removal_state <> 'active' then
    raise exception 'Inactive or removed devices cannot start firmware updates.';
  end if;

  select *
  into target_release
  from public.firmware_releases releases
  where releases.release_id = normalized_release_id
  for update;

  if not found then
    raise exception 'Firmware release not found.';
  end if;

  if target_release.hardware_profile <> target_device.hardware_profile then
    raise exception 'Firmware release hardware profile does not match the device.';
  end if;

  if target_release.channel <> target_device.firmware_channel then
    raise exception 'Firmware release channel does not match the device.';
  end if;

  -- R2 firmware floor.
  if exists (
       select 1
       from public.device_identities identities
       where identities.device_id = target_device.id
     )
     and public.firmware_version_below_identity_floor(target_release.firmware_version) then
    raise exception 'Firmware release is below the minimum version for boards with an identity.';
  end if;

  if p_request_source = 'user' and target_release.status <> 'active' then
    raise exception 'User-triggered firmware updates require an active release.';
  end if;

  if p_request_source = 'auto_rollout' and (
    target_release.status <> 'active'
    or target_release.install_policy <> 'auto_apply'
  ) then
    raise exception 'Auto-rollout requests require an active auto-apply release.';
  end if;

  if p_request_source = 'operator' and target_release.status in ('draft', 'paused', 'rolled_back') then
    raise exception 'Operator-triggered firmware updates cannot target draft, paused, or rolled-back releases.';
  end if;

  select *
  into existing_request
  from public.device_firmware_update_requests requests
  where requests.request_key = normalized_request_key
  limit 1;

  if found then
    return query
    select
      existing_request.id,
      existing_request.command_id,
      existing_request.release_id,
      existing_request.status,
      coalesce((
        select commands.status
        from public.device_commands commands
        where commands.id = existing_request.command_id
      ), 'queued'::public.device_command_status),
      existing_request.requested_at;
    return;
  end if;

  select *
  into current_ota_status
  from public.device_firmware_ota_statuses statuses
  where statuses.device_id = p_device_id;

  if current_ota_status.current_state in (
    'requested',
    'downloading',
    'downloaded',
    'verifying',
    'staged',
    'rebooting',
    'pending_confirm'
  ) and (
    current_ota_status.target_release_id is null
    or current_ota_status.target_release_id <> target_release.release_id
  ) then
    raise exception 'Device already has a different OTA in progress.';
  end if;

  update public.device_firmware_update_requests requests
  set
    status = 'cancelled',
    completed_at = now(),
    last_error = 'Superseded by a newer firmware update request.'
  where requests.device_id = p_device_id
    and requests.status = 'requested';

  queued_command := public.queue_device_command(
    p_device_id => p_device_id,
    p_kind => 'begin_firmware_update',
    p_payload => jsonb_build_object(
      'release_id', target_release.release_id,
      'request_id', p_request_id,
      'request_source', p_request_source,
      'requested_at', to_char(timezone('UTC', now()), 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    ),
    p_request_key => normalized_request_key
  );

  insert into public.device_firmware_update_requests (
    device_id,
    release_id,
    command_id,
    status,
    request_source,
    requested_by_user_id,
    request_key
  )
  values (
    p_device_id,
    target_release.release_id,
    queued_command.id,
    'requested',
    p_request_source,
    auth.uid(),
    normalized_request_key
  )
  returning * into created_request;

  insert into public.device_firmware_ota_statuses (
    device_id,
    current_state,
    target_release_id,
    install_request_id,
    command_id,
    last_requested_at,
    ota_completed_at
  )
  values (
    p_device_id,
    'requested',
    target_release.release_id,
    created_request.id,
    queued_command.id,
    created_request.requested_at,
    null
  )
  on conflict (device_id) do update
  set
    current_state = 'requested',
    target_release_id = excluded.target_release_id,
    install_request_id = excluded.install_request_id,
    command_id = excluded.command_id,
    last_requested_at = excluded.last_requested_at,
    ota_completed_at = null,
    last_failure_code = null,
    last_failure_detail = null;

  return query
  select
    created_request.id,
    queued_command.id,
    created_request.release_id,
    created_request.status,
    queued_command.status,
    created_request.requested_at;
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
    and releases.status = 'active'
  for update;

  if found and current_active.release_id not in (target_release.release_id, rollback_target.release_id) then
    raise exception 'Another release is currently active for this channel and hardware profile.';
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
