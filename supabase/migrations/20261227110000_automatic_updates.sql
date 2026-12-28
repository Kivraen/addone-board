begin;

-- Boards install new firmware by themselves, unless their owner turned that off.
--
-- A board asks for a release about every hour. For a release marked
-- `auto_apply`, the answer is now "install it" when:
--   * the owner has not turned automatic updates off (on by default);
--   * the board runs 2.2.1 or later, which checks our signature. Older boards
--     wait for their owner's tap, and so does a version nobody can compare;
--   * the release asks for no app version, since a board can't tell which app
--     its owner has.
-- `user_triggered` releases still wait for a tap on every board.
--
-- Until now `auto_apply` had no end: a board that went back to its old version
-- would have fetched the same release again every hour. Now each try is one row
-- in device_firmware_update_requests, and a board gets three tries, a day
-- apart, and none after the new version failed its own check there. A board that
-- only went back (`rolled_back`) may have lost power in the first minutes, so
-- that counts as a try. The owner can always tap Install.
--
-- The choice belongs to the board and its owner together: a new owner starts
-- with automatic updates on.
--
-- The body of check_device_firmware_release is otherwise unchanged from
-- 20261224120000; signature and grants stay.

create table public.automatic_update_opt_outs (
  device_id uuid not null references public.devices (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (device_id, user_id)
);

create index automatic_update_opt_outs_user_idx on public.automatic_update_opt_outs (user_id);

alter table public.automatic_update_opt_outs enable row level security;
revoke all on table public.automatic_update_opt_outs from public, anon, authenticated;
grant select on table public.automatic_update_opt_outs to service_role;

create function public.get_automatic_updates(p_device_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can see how this board updates.';
  end if;

  return not exists (
    select 1
    from public.automatic_update_opt_outs opt_outs
    where opt_outs.device_id = p_device_id
      and opt_outs.user_id = auth.uid()
  );
end;
$$;

create function public.set_automatic_updates(p_device_id uuid, p_enabled boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null or not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can change how this board updates.';
  end if;

  if p_enabled is null then
    raise exception 'Say whether automatic updates are on.';
  end if;

  -- The same lock as the board's own question, so the two can't cross.
  perform 1 from public.devices devices where devices.id = p_device_id for update;

  if p_enabled then
    delete from public.automatic_update_opt_outs opt_outs
    where opt_outs.device_id = p_device_id
      and opt_outs.user_id = auth.uid();
  else
    insert into public.automatic_update_opt_outs (device_id, user_id)
    values (p_device_id, auth.uid())
    on conflict do nothing;

    -- One the board has not begun. A running one is left to finish.
    update public.device_firmware_update_requests requests
    set
      status = 'cancelled',
      completed_at = now(),
      last_error = 'The owner turned automatic updates off.'
    where requests.device_id = p_device_id
      and requests.status = 'requested'
      and requests.request_source = 'auto_rollout'
      and not exists (
        select 1
        from public.device_firmware_ota_events events
        where events.device_id = requests.device_id
          and events.release_id = requests.release_id
          and events.reported_at >= requests.requested_at
      );
  end if;

  return p_enabled;
end;
$$;

revoke all on function public.get_automatic_updates(uuid) from public, anon;
revoke all on function public.set_automatic_updates(uuid, boolean) from public, anon;
grant execute on function public.get_automatic_updates(uuid) to authenticated;
grant execute on function public.set_automatic_updates(uuid, boolean) to authenticated;

-- Called only for a release the board may take now, with the board's row locked
-- and no request open. Returns the new request, or null to wait for a tap.
create function public.start_automatic_firmware_update(
  p_device_id uuid,
  p_release_id text,
  p_current_firmware_version text
)
returns public.device_firmware_update_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  first_signed_version constant text := '2.2.1';
  target_release public.firmware_releases;
  tries integer;
  last_try_at timestamptz;
  created_request public.device_firmware_update_requests;
begin
  select *
  into target_release
  from public.firmware_releases releases
  where releases.release_id = p_release_id
    and releases.status = 'active'
    and releases.install_policy = 'auto_apply'
    and releases.minimum_app_version is null;

  if not found
     or coalesce(public.compare_firmware_versions(p_current_firmware_version, first_signed_version), -1) < 0
     or coalesce(public.compare_firmware_versions(target_release.firmware_version, p_current_firmware_version), 0) <= 0
     or exists (
       select 1
       from public.automatic_update_opt_outs opt_outs
       join public.device_memberships memberships
         on memberships.device_id = opt_outs.device_id
        and memberships.user_id = opt_outs.user_id
       where opt_outs.device_id = p_device_id
         and memberships.role = 'owner'
         and memberships.status = 'approved'
     )
     or exists (
       select 1
       from public.device_firmware_ota_events events
       where events.device_id = p_device_id
         and events.release_id = p_release_id
         and events.state = 'failed_boot'
     ) then
    return null;
  end if;

  select count(*), max(requests.requested_at)
  into tries, last_try_at
  from public.device_firmware_update_requests requests
  where requests.device_id = p_device_id
    and requests.release_id = p_release_id
    and requests.request_source = 'auto_rollout'
    and requests.status <> 'cancelled';

  if tries >= 3 or last_try_at > now() - interval '1 day' then
    return null;
  end if;

  insert into public.device_firmware_update_requests (device_id, release_id, request_source, request_key)
  values (p_device_id, p_release_id, 'auto_rollout', format('automatic-update:%s:%s', p_device_id, gen_random_uuid()))
  returning * into created_request;

  return created_request;
end;
$$;

revoke all on function public.start_automatic_firmware_update(uuid, text, text) from public, anon, authenticated;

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
  automatic_request public.device_firmware_update_requests;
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
              else 'available'
            end;
            result_reason := case
              when recheck_existing_target then 'in_progress_recheck'
              else 'user_confirmation_required'
            end;
            result_install_authorized := recheck_existing_target;
          end if;
        else
          result_release := public.build_firmware_release_envelope(candidate_release.release_id);
          result_target_release_id := candidate_release.release_id;
          result_decision := case
            when recheck_existing_target then 'install_ready'
            else 'available'
          end;
          result_reason := case
            when recheck_existing_target then 'in_progress_recheck'
            else 'user_confirmation_required'
          end;
          result_install_authorized := recheck_existing_target;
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

  if result_decision = 'available' then
    automatic_request := public.start_automatic_firmware_update(
      authenticated_device.id,
      result_target_release_id,
      normalized_current_firmware_version
    );

    if automatic_request.id is not null then
      result_decision := 'install_ready';
      result_reason := 'auto_apply';
      result_install_authorized := true;
      result_request_id := automatic_request.id;
      result_requested_at := automatic_request.requested_at;
    end if;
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

commit;
