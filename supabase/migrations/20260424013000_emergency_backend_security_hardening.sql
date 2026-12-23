begin;

-- Emergency hardening for the post-launch security review.
--
-- finalize_device_account_removal(...) is an internal helper used by
-- owner/device-authenticated wrapper RPCs. It must not be directly callable
-- by normal signed-in users because it finalizes destructive device removal.
do $$
begin
  if to_regprocedure('public.finalize_device_account_removal(uuid, uuid, public.device_account_removal_completion)') is not null then
    execute 'revoke all on function public.finalize_device_account_removal(uuid, uuid, public.device_account_removal_completion) from public';
    execute 'revoke execute on function public.finalize_device_account_removal(uuid, uuid, public.device_account_removal_completion) from anon, authenticated';
    execute 'grant execute on function public.finalize_device_account_removal(uuid, uuid, public.device_account_removal_completion) to service_role';
    execute $comment$
      comment on function public.finalize_device_account_removal(uuid, uuid, public.device_account_removal_completion) is
        'Internal destructive device-removal finalizer. Normal clients must use remove_device_from_account_from_app, finalize_stale_device_account_removals_for_user, or device-authenticated reset reporting wrappers.'
    $comment$;
  end if;
end $$;

-- These SECURITY DEFINER helpers are intentionally internal. They are called
-- by other checked RPCs or cron/operator paths, not directly by mobile clients.
-- The guards keep this migration safe against hosted migration-history drift:
-- every helper is still locked when present, and missing later helpers do not
-- block the emergency patch from applying.
do $$
begin
  if to_regprocedure('public.persist_visible_week_targets_for_history_era(uuid, integer, date, jsonb, integer)') is not null then
    execute 'revoke all on function public.persist_visible_week_targets_for_history_era(uuid, integer, date, jsonb, integer) from public';
    execute 'revoke execute on function public.persist_visible_week_targets_for_history_era(uuid, integer, date, jsonb, integer) from anon, authenticated';
    execute 'grant execute on function public.persist_visible_week_targets_for_history_era(uuid, integer, date, jsonb, integer) to service_role';
    execute $comment$
      comment on function public.persist_visible_week_targets_for_history_era(uuid, integer, date, jsonb, integer) is
        'Internal helper for checked history/runtime synchronization paths. Not a client RPC.'
    $comment$;
  end if;

  if to_regprocedure('public.create_board_for_owner(uuid)') is not null then
    execute 'revoke all on function public.create_board_for_owner(uuid) from public';
    execute 'revoke execute on function public.create_board_for_owner(uuid) from anon, authenticated';
    execute 'grant execute on function public.create_board_for_owner(uuid) to service_role';
    execute $comment$
      comment on function public.create_board_for_owner(uuid) is
        'Internal helper for checked claim/restore/reset flows. Not a client RPC.'
    $comment$;
  end if;

  if to_regprocedure('public.process_pending_account_deletions()') is not null then
    execute 'revoke all on function public.process_pending_account_deletions() from public';
    execute 'revoke execute on function public.process_pending_account_deletions() from anon, authenticated';
    execute 'grant execute on function public.process_pending_account_deletions() to service_role';
    execute $comment$
      comment on function public.process_pending_account_deletions() is
        'Internal account-deletion cron/operator helper. Not a mobile-client RPC.'
    $comment$;
  end if;
end $$;

-- The broad device_memberships UPDATE policy is still needed for safe direct
-- preference updates in existing clients. This trigger closes the privilege
-- escalation gap by preventing normal client roles from changing relationship
-- identity or approval fields directly. Checked SECURITY DEFINER RPCs continue
-- to perform status changes such as leave/revoke.
create or replace function public.guard_device_membership_protected_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if new.id is distinct from old.id
      or new.device_id is distinct from old.device_id
      or new.user_id is distinct from old.user_id
      or new.role is distinct from old.role
      or new.status is distinct from old.status
      or new.approved_by_user_id is distinct from old.approved_by_user_id
      or new.approved_at is distinct from old.approved_at
      or new.created_at is distinct from old.created_at then
      raise exception 'Protected device membership fields cannot be changed directly.'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists guard_device_membership_protected_update on public.device_memberships;

create trigger guard_device_membership_protected_update
before update on public.device_memberships
for each row
execute function public.guard_device_membership_protected_update();

revoke all on function public.guard_device_membership_protected_update() from public;

comment on function public.guard_device_membership_protected_update() is
  'Blocks direct client tampering with device_memberships relationship fields while preserving safe preference updates and checked RPC status changes.';

commit;
