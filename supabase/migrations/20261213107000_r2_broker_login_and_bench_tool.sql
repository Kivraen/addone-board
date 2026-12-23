begin;

-- R2 (board identity), Phase A:
--   * issue_device_mqtt_credentials refuses a fingerprint (AK_) board with
--     the distinct error broker_login_unavailable while
--     broker_login_for_self_registered_enabled is false (design 3.1), and
--     any board whose identity was revoked. Body otherwise identical to
--     20260326123000:37-83.
--   * register_factory_device and preregister_factory_device_identity refuse
--     an AK_ ID (design 5, "Bench tool"). Bodies otherwise identical to
--     20261212100000:163-240 and 20260323111500:40-106.
-- Signatures and grants unchanged. list_active_device_mqtt_credentials is
-- not touched.

create or replace function public.issue_device_mqtt_credentials(
  p_hardware_uid text,
  p_device_auth_token text
)
returns table (
  mqtt_username text,
  mqtt_password text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  authenticated_device public.devices;
  issued_credential public.device_mqtt_credentials;
  board_identity public.device_identities;
begin
  authenticated_device := public.authenticate_device(p_hardware_uid, p_device_auth_token);

  -- R2: no broker login for a self-built board until the broker question is
  -- settled (R4). Such a board keeps working over HTTPS and fetches commands
  -- on the 5-second poll. A revoked identity never gets a login. Every other
  -- board (no identity, or an enrolled legacy_mac identity) is unaffected.
  -- Existing logins are not touched; this only stops new ones being issued.
  select *
  into board_identity
  from public.device_identities identities
  where identities.device_id = authenticated_device.id;

  if found and (
    board_identity.revoked_at is not null
    or (
      board_identity.uid_kind = 'fingerprint'
      and not (public.device_identity_current_settings()).broker_login_for_self_registered_enabled
    )
  ) then
    raise exception 'broker_login_unavailable'
      using detail = 'This board has no broker login yet. It keeps working over HTTPS and polls for commands.';
  end if;

  select *
  into issued_credential
  from public.device_mqtt_credentials credentials
  where credentials.device_id = authenticated_device.id
  for update;

  if not found then
    insert into public.device_mqtt_credentials (
      device_id,
      mqtt_username,
      mqtt_password
    )
    values (
      authenticated_device.id,
      authenticated_device.hardware_uid,
      encode(extensions.gen_random_bytes(24), 'hex')
    )
    returning * into issued_credential;
  elsif issued_credential.mqtt_username <> authenticated_device.hardware_uid then
    update public.device_mqtt_credentials credentials
    set mqtt_username = authenticated_device.hardware_uid
    where credentials.device_id = authenticated_device.id
    returning * into issued_credential;
  end if;

  return query
  select issued_credential.mqtt_username, issued_credential.mqtt_password;
end;
$$;

create or replace function public.register_factory_device(
  p_hardware_uid text,
  p_device_auth_token text,
  p_name text default null,
  p_hardware_profile text default null,
  p_firmware_version text default null
)
returns public.devices
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_hardware_uid text := nullif(trim(p_hardware_uid), '');
  normalized_device_auth_token text := nullif(trim(coalesce(p_device_auth_token, '')), '');
  normalized_name text := nullif(trim(coalesce(p_name, '')), '');
  normalized_profile text := nullif(trim(coalesce(p_hardware_profile, '')), '');
  normalized_firmware text := nullif(trim(coalesce(p_firmware_version, '')), '');
  registered_device public.devices;
begin
  if normalized_hardware_uid is null then
    raise exception 'Hardware UID is required.';
  end if;

  -- R2: a self-built (AK_) board registers itself during setup. The bench
  -- tool registers AO_ boards only.
  if normalized_hardware_uid like 'AK\_%' then
    raise exception 'Self-built (AK_) boards register themselves during setup.';
  end if;

  if normalized_device_auth_token is null then
    raise exception 'Device auth token is required.';
  end if;

  select *
  into registered_device
  from public.devices devices
  where devices.hardware_uid = normalized_hardware_uid
  for update;

  if found then
    if registered_device.account_removal_state = 'removed' then
      raise exception 'Removed devices must be onboarded again through setup.';
    end if;

    update public.devices devices
    set
      name = coalesce(normalized_name, devices.name),
      hardware_profile = coalesce(normalized_profile, devices.hardware_profile),
      firmware_version = coalesce(normalized_firmware, devices.firmware_version),
      account_removal_state = 'active',
      account_removal_mode = null,
      account_removal_requested_at = null,
      account_removal_deadline_at = null,
      account_removal_completed_at = null,
      account_removal_completion = null
    where devices.id = registered_device.id
    returning * into registered_device;
  else
    insert into public.devices (
      hardware_uid,
      hardware_profile,
      name,
      firmware_version,
      account_removal_state
    )
    values (
      normalized_hardware_uid,
      coalesce(normalized_profile, 'addone-v1'),
      coalesce(normalized_name, 'AddOne'),
      coalesce(normalized_firmware, 'unknown'),
      'active'
    )
    returning * into registered_device;
  end if;

  perform public.store_device_auth_token_hash(
    registered_device.id,
    public.hash_claim_token(normalized_device_auth_token)
  );

  return registered_device;
end;
$$;

create or replace function public.preregister_factory_device_identity(
  p_hardware_uid text,
  p_firmware_version text default null,
  p_hardware_profile text default null,
  p_name text default null
)
returns public.devices
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_hardware_uid text := nullif(trim(p_hardware_uid), '');
  normalized_name text := nullif(trim(coalesce(p_name, '')), '');
  normalized_profile text := nullif(trim(coalesce(p_hardware_profile, '')), '');
  normalized_firmware text := nullif(trim(coalesce(p_firmware_version, '')), '');
  preregistered_device public.devices;
begin
  if normalized_hardware_uid is null then
    raise exception 'Hardware UID is required.';
  end if;

  -- R2: a self-built (AK_) board registers itself during setup. The bench
  -- tool registers AO_ boards only.
  if normalized_hardware_uid like 'AK\_%' then
    raise exception 'Self-built (AK_) boards register themselves during setup.';
  end if;

  select *
  into preregistered_device
  from public.devices devices
  where devices.hardware_uid = normalized_hardware_uid
  for update;

  if found then
    if preregistered_device.account_removal_state = 'removed' then
      raise exception 'Removed devices must be onboarded again through setup.';
    end if;

    update public.devices devices
    set
      name = coalesce(normalized_name, devices.name),
      hardware_profile = coalesce(normalized_profile, devices.hardware_profile),
      firmware_version = coalesce(normalized_firmware, devices.firmware_version),
      account_removal_state = 'active',
      account_removal_mode = null,
      account_removal_requested_at = null,
      account_removal_deadline_at = null,
      account_removal_completed_at = null,
      account_removal_completion = null
    where devices.id = preregistered_device.id
    returning * into preregistered_device;
  else
    insert into public.devices (
      hardware_uid,
      hardware_profile,
      name,
      firmware_version,
      account_removal_state
    )
    values (
      normalized_hardware_uid,
      coalesce(normalized_profile, 'addone-v1'),
      coalesce(normalized_name, 'AddOne'),
      coalesce(normalized_firmware, ''),
      'active'
    )
    returning * into preregistered_device;
  end if;

  return preregistered_device;
end;
$$;

commit;
