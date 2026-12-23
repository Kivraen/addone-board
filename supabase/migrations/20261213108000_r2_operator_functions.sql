begin;

-- R2 (board identity), Phase A: operator (service role) functions.
--
--   * operator_revoke_device_identity: a known-bad identity can no longer
--     claim (identity_revoked) or get a broker login. The board's ownership
--     and operating token are left as they are.
--     Abuse handling is "revoke, then release": revoke stops new claims and
--     broker logins; operator_release_device then takes the board off the
--     account. Revoke alone does not remove an owner or a working token.
--   * operator_release_device: support releases a board for a confirmed
--     lost-account case. Runs the normal removal (memberships, share codes,
--     broker password, token, history) and then sets reclaim_user_id to the
--     account named, or null.
--
-- The reason is required and kept in the event row (at most 500 characters).

-- Abuse handling is "revoke, then release" (see operator_release_device).
create or replace function public.operator_revoke_device_identity(
  p_device_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_reason text := nullif(trim(coalesce(p_reason, '')), '');
  revoked_identity public.device_identities;
  target_device public.devices;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Operator identity revocation requires service role.';
  end if;

  if normalized_reason is null or length(normalized_reason) > 500 then
    raise exception 'A reason of at most 500 characters is required.';
  end if;

  select *
  into target_device
  from public.devices devices
  where devices.id = p_device_id
  for update;

  if not found then
    raise exception 'Device not found.';
  end if;

  update public.device_identities identities
  set
    revoked_at = coalesce(identities.revoked_at, now()),
    revoked_reason = normalized_reason
  where identities.device_id = target_device.id
  returning * into revoked_identity;

  if not found then
    raise exception 'Device has no identity.';
  end if;

  perform public.record_device_identity_event('revoked', target_device.id, target_device.hardware_uid, null, normalized_reason);

  return jsonb_build_object(
    'device_id', target_device.id,
    'revoked_at', revoked_identity.revoked_at
  );
end;
$$;

revoke all on function public.operator_revoke_device_identity(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.operator_revoke_device_identity(uuid, text) to service_role;

create or replace function public.operator_release_device(
  p_device_id uuid,
  p_reason text,
  p_reclaim_user_id uuid default null
)
returns public.devices
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_reason text := nullif(trim(coalesce(p_reason, '')), '');
  target_device public.devices;
begin
  if auth.role() <> 'service_role' then
    raise exception 'Operator release requires service role.';
  end if;

  if normalized_reason is null or length(normalized_reason) > 500 then
    raise exception 'A reason of at most 500 characters is required.';
  end if;

  if p_reclaim_user_id is not null
     and not exists (select 1 from auth.users users where users.id = p_reclaim_user_id) then
    raise exception 'The account to release the board to does not exist.';
  end if;

  select *
  into target_device
  from public.devices devices
  where devices.id = p_device_id
  for update;

  if not found then
    raise exception 'Device not found.';
  end if;

  if target_device.account_removal_state <> 'removed' then
    target_device := public.finalize_device_account_removal(
      p_device_id => target_device.id,
      p_actor_user_id => null,
      p_completion => 'account_only'
    );
  end if;

  update public.devices devices
  set reclaim_user_id = p_reclaim_user_id
  where devices.id = target_device.id
  returning * into target_device;

  perform public.record_device_identity_event('released', target_device.id, target_device.hardware_uid, p_reclaim_user_id, normalized_reason);

  return target_device;
end;
$$;

revoke all on function public.operator_release_device(uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.operator_release_device(uuid, text, uuid) to service_role;

commit;
