begin;

-- T-069 grant-classification tightening.
--
-- These functions are not app/mobile or device-authenticated RPC entrypoints.
-- Existing migration source classifies them as trigger-only, cron-only,
-- service-role/operator-only, or internal helpers called by checked
-- SECURITY DEFINER wrappers. Explicitly revoke anon/authenticated EXECUTE so
-- hosted grants match the intended caller classes instead of relying only on
-- REVOKE FROM public.
do $$
declare
  target_signature text;
begin
  foreach target_signature in array array[
    -- Trigger-only helpers.
    'public.apply_day_event()',
    'public.guard_device_membership_protected_update()',
    'public.handle_new_user()',
    'public.set_updated_at()',
    'public.sync_active_board_habit_era_from_device()',
    'public.touch_board_habit_eras_updated_at()',
    'public.touch_board_weekly_target_changes_updated_at()',

    -- pg_cron/operator retention helpers.
    'public.purge_aged_device_commands()',
    'public.purge_aged_runtime_snapshots()',

    -- Service-role/operator-only RPCs.
    'public.list_active_device_mqtt_credentials()',
    'public.operator_activate_firmware_release(text)',
    'public.operator_rollback_firmware_release(text)',
    'public.operator_set_firmware_release_rollout(text, public.firmware_release_rollout_mode, integer, text[])',
    'public.preregister_factory_device_identity(text, text, text, text)',

    -- Internal helpers called by checked wrapper RPCs.
    'public.archive_board_if_orphaned(uuid)',
    'public.claim_device_for_user(uuid, text, text, text, text, bigint)',
    'public.queue_factory_reset_for_user_devices(uuid)',
    'public.reconcile_device_firmware_ota_status_from_device_state(uuid)',
    'public.revoke_device_mqtt_credentials(uuid)',
    'public.scrub_user_for_pending_deletion(uuid)'
  ] loop
    if to_regprocedure(target_signature) is not null then
      execute 'revoke all on function ' || target_signature || ' from public';
      execute 'revoke execute on function ' || target_signature || ' from anon, authenticated';
      execute 'grant execute on function ' || target_signature || ' to service_role';
    end if;
  end loop;
end $$;

comment on function public.guard_device_membership_protected_update() is
  'Trigger-only helper. Blocks direct client tampering with device_memberships relationship fields while preserving safe preference updates and checked RPC status changes.';

comment on function public.claim_device_for_user(uuid, text, text, text, text, bigint) is
  'Internal helper for checked claim/redeem/recovery wrappers. Normal clients must use claim_device or redeem_device_onboarding_claim.';

commit;
