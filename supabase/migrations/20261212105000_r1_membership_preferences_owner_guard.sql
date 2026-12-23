begin;

-- R1 (rebuild plan): a board owner must not rewrite a viewer's own
-- preferences.
--
-- device_memberships_update_for_self_or_owner lets an owner update any
-- membership row on their board, and the guard trigger only protected the
-- relationship columns. An owner could therefore switch a viewer's
-- celebrations back on (and set the longest dwell) with a direct update,
-- which the dedicated RPC refuses.
--
-- The policy is left alone: the app's own direct updates are an owner
-- writing reminder settings on their own row, and that keeps working. The
-- guard now also refuses a client role changing the preference columns on a
-- row that belongs to someone else. SECURITY DEFINER RPCs run as the function
-- owner and are not affected.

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

    if old.user_id is distinct from auth.uid()
      and (
        new.celebration_enabled is distinct from old.celebration_enabled
        or new.celebration_transition is distinct from old.celebration_transition
        or new.celebration_transition_speed is distinct from old.celebration_transition_speed
        or new.celebration_dwell_seconds is distinct from old.celebration_dwell_seconds
        or new.reminder_enabled is distinct from old.reminder_enabled
        or new.reminder_time is distinct from old.reminder_time
      ) then
      raise exception 'You can only change your own membership preferences.'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

commit;
