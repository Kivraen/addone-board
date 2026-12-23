-- Fix the stale-auth-hash bug surfaced during 2026-04-19 Lane 3
-- post-mortem: after a factory_reset, the device wipes its NVS and
-- generates a fresh device_auth_token on next boot. But the server-
-- side `device_auth_token_hash` column on devices wasn't being
-- cleared — so the next time a new owner claimed the device, the
-- token-rotate logic in redeem_device_onboarding_claim did:
--
--   set device_auth_token_hash = coalesce(
--     devices.device_auth_token_hash,  -- NOT NULL, still holds old hash
--     public.hash_claim_token(new_token)
--   )
--
-- coalesce preserves the old hash → device's fresh token never matches
-- → every subsequent RPC from the device fails with "Device auth token
-- is not registered".
--
-- Fix: on report_device_factory_reset (called by the device BEFORE it
-- wipes NVS), clear the hash column so the next claim's coalesce
-- correctly falls through to the new hash.

create or replace function public.report_device_factory_reset(
  p_hardware_uid text,
  p_device_auth_token text,
  p_reset_epoch bigint default 0
)
returns public.devices
language plpgsql
security definer
set search_path = public
as $$
declare
  authenticated_device public.devices;
  next_reset_epoch bigint := greatest(coalesce(p_reset_epoch, 0), 0);
begin
  authenticated_device := public.authenticate_device(p_hardware_uid, p_device_auth_token);

  update public.devices devices
  set
    reset_epoch = greatest(devices.reset_epoch, next_reset_epoch),
    last_factory_reset_at = now(),
    last_seen_at = now(),
    last_sync_at = now(),
    recovery_state = 'needs_recovery',
    -- Clear the old token hash so the next owner's redeem_device_onboarding_claim
    -- can set a fresh hash via coalesce. Without this, the device's post-wipe
    -- NVS regeneration produces a new token that the server still measures
    -- against the pre-wipe hash, breaking all authentication.
    device_auth_token_hash = null
  where devices.id = authenticated_device.id
  returning * into authenticated_device;

  return authenticated_device;
end;
$$;

comment on function public.report_device_factory_reset is
  'Called by the device itself immediately before it wipes its NVS during a factory reset. Bumps reset_epoch, sets recovery_state, and — critically — clears device_auth_token_hash so the device can re-claim cleanly with a fresh NVS-generated token. See migration 20260420010000 for the bug this closes.';
