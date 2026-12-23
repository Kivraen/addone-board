create or replace function public.redeem_device_onboarding_claim(
  p_claim_token text,
  p_hardware_uid text,
  p_hardware_profile text default null,
  p_firmware_version text default null,
  p_name text default null,
  p_device_auth_token text default null,
  p_reset_epoch bigint default 0
)
returns public.device_onboarding_sessions
language plpgsql
security definer
set search_path = public
as $$
declare
  current_session public.device_onboarding_sessions;
  claimed_device public.devices;
  expected_device public.devices;
  normalized_hardware_uid text := nullif(trim(coalesce(p_hardware_uid, '')), '');
  normalized_token text := nullif(trim(coalesce(p_claim_token, '')), '');
  normalized_device_auth_token text := nullif(trim(coalesce(p_device_auth_token, '')), '');
begin
  if normalized_token is null then
    raise exception 'Claim token is required.';
  end if;

  select *
  into current_session
  from public.device_onboarding_sessions sessions
  where sessions.claim_token_hash = public.hash_claim_token(normalized_token)
    and sessions.status in ('awaiting_ap', 'awaiting_cloud')
  for update;

  if not found then
    raise exception 'Onboarding session is invalid or already used.';
  end if;

  if current_session.expires_at <= now() then
    update public.device_onboarding_sessions sessions
    set
      status = 'expired',
      last_error = coalesce(sessions.last_error, 'Session expired before the claim was redeemed.')
    where sessions.id = current_session.id
    returning * into current_session;

    return current_session;
  end if;

  if current_session.flow_kind = 'recovery' and current_session.expected_device_id is not null then
    if normalized_hardware_uid is null then
      update public.device_onboarding_sessions sessions
      set
        status = 'failed',
        last_error = 'Recovery only works on the current device. Use onboarding for replacement hardware.'
      where sessions.id = current_session.id
      returning * into current_session;

      return current_session;
    end if;

    select *
    into expected_device
    from public.devices devices
    where devices.hardware_uid = normalized_hardware_uid
    for update;

    if not found or expected_device.id <> current_session.expected_device_id then
      update public.device_onboarding_sessions sessions
      set
        status = 'failed',
        last_error = 'Recovery only works on the current device. Use onboarding for replacement hardware.'
      where sessions.id = current_session.id
      returning * into current_session;

      return current_session;
    end if;
  end if;

  claimed_device := public.claim_device_for_user(
    p_owner_user_id => current_session.user_id,
    p_hardware_uid => p_hardware_uid,
    p_name => p_name,
    p_hardware_profile => coalesce(nullif(trim(coalesce(p_hardware_profile, '')), ''), current_session.hardware_profile_hint),
    p_firmware_version => p_firmware_version,
    p_reset_epoch => p_reset_epoch
  );

  update public.devices devices
  set
    timezone = coalesce(current_session.bootstrap_timezone, devices.timezone),
    day_reset_time = coalesce(current_session.bootstrap_day_reset_time, devices.day_reset_time)
  where devices.id = claimed_device.id
  returning * into claimed_device;

  if normalized_device_auth_token is not null then
    update public.devices devices
    set device_auth_token_hash = public.hash_claim_token(normalized_device_auth_token)
    where devices.id = claimed_device.id
    returning * into claimed_device;
  end if;

  update public.device_onboarding_sessions sessions
  set
    device_id = claimed_device.id,
    status = 'claimed',
    waiting_for_device_at = coalesce(sessions.waiting_for_device_at, now()),
    claimed_at = now(),
    last_error = null
  where sessions.id = current_session.id
  returning * into current_session;

  return current_session;
end;
$$;
