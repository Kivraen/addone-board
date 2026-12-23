begin;

-- R1 (rebuild plan): viewers of a shared board must not read its claim state.
--
-- Before: devices_select_for_members let every approved member, viewers
-- included, read the whole devices row (hardware_uid, reset_epoch,
-- recovery_state, last_factory_reset_at, account removal state) and receive
-- it over Realtime. A viewer used that to time and target a takeover after
-- the owner's factory reset.
--
-- Constraint: the shipped app loads both owned devices and shared boards with
--   device_memberships?select=...,device:devices(*, board:boards(...))
-- so column-level privileges are not an option (select * fails with 42501 as
-- soon as one column is not granted), and an owner-only policy alone would
-- empty the Friends list.
--
-- Mechanism:
--   1. Direct SELECT on public.devices (and Realtime, which applies the same
--      policy) is owner-only.
--   2. public.devices(public.device_memberships) is a PostgREST computed
--      relationship. A computed relationship takes precedence over the
--      foreign-key relationship of the same name, so the app's existing
--      "device:devices(*)" embed is served by this function without an app
--      change. It returns the full row to the owner and a row with the claim
--      columns blanked to an approved viewer.
--
-- Viewers still get live updates through device_runtime_snapshots, which the
-- app already subscribes to for shared boards.

create or replace function public.devices(membership public.device_memberships)
returns setof public.devices
language plpgsql
stable
security definer
set search_path = public
rows 1
as $$
declare
  device_row public.devices;
begin
  select *
  into device_row
  from public.devices devices
  where devices.id = membership.device_id;

  if not found then
    return;
  end if;

  if public.is_device_owner(device_row.id) then
    return next device_row;
    return;
  end if;

  -- Approved members only (the default arguments of is_device_member).
  if not public.is_device_member(device_row.id) then
    return;
  end if;

  -- Viewer: display fields only. Identity, claim, reset and removal state are
  -- blanked to the values a healthy, never-reset board would show.
  device_row.hardware_uid := null;
  device_row.device_auth_token_hash := null;
  device_row.reset_epoch := 0;
  device_row.recovery_state := 'ready';
  device_row.last_factory_reset_at := null;
  device_row.account_removal_state := 'active';
  device_row.account_removal_mode := null;
  device_row.account_removal_requested_at := null;
  device_row.account_removal_deadline_at := null;
  device_row.account_removal_completed_at := null;
  device_row.account_removal_completion := null;

  return next device_row;
end;
$$;

comment on function public.devices(public.device_memberships) is
  'PostgREST computed relationship that overrides device_memberships -> devices. Owners get the full row; approved viewers get it with identity, claim, reset and removal columns blanked. Direct SELECT on public.devices is owner-only.';

revoke all on function public.devices(public.device_memberships) from public, anon;
grant execute on function public.devices(public.device_memberships) to authenticated, service_role;

drop policy if exists "devices_select_for_members" on public.devices;
drop policy if exists "devices_select_for_owner" on public.devices;

create policy "devices_select_for_owner"
on public.devices
for select
to authenticated
using (public.is_device_owner(id));

-- device_current_truth_boundary returns greatest(last_factory_reset_at,
-- history_era_started_at). For a caller with no user id it skipped the
-- membership check, so anon could read the reset time of any board by id.
-- The device_runtime_snapshots SELECT policy calls it as the querying user,
-- so authenticated keeps EXECUTE; the function itself answers null to a
-- signed-in user who is not a member of the board. An approved viewer can
-- therefore still learn when the board they were invited to last started a
-- new history (which they also see as the shared history emptying).
revoke execute on function public.device_current_truth_boundary(uuid) from public, anon;
grant execute on function public.device_current_truth_boundary(uuid) to authenticated, service_role;

commit;
