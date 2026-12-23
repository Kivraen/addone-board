-- C1 preflight: read-only counts to take on production BEFORE deploying the
-- community migrations (20261215100000 onwards). It changes nothing: the
-- whole script runs in a read-only transaction that is rolled back.
--
--   psql "$PRODUCTION_DB_URL" -X -f supabase/preflight/c1_production_counts.sql
--
-- (or paste it into the SQL editor). Run it against the schema as it is
-- today, before any C1 file. What each number means and what to do:
--
--   conflicting_boards       MUST be 0. Boards carried by two or more devices
--                            whose approved viewers differ. The first C1 file
--                            refuses to apply while this is not 0 (nothing of
--                            C1 is applied), and the legacy bridge refuses
--                            again later. Resolve each listed board first
--                            (decide which device keeps the board and its
--                            viewers).
--   boardless_viewer_devices Devices with approved viewers but no board. Their
--                            share-code viewers stay as they are; the
--                            projection never grants there and revokes only
--                            suspended or blocked people.
--   ownerless_viewer_devices Devices with approved viewers but no approved
--                            owner. The bridge copies no follows for them, and
--                            the first projection run on such a device (after
--                            the bridge) revokes those viewers, as an
--                            ownerless board shares nothing. Check they are
--                            expected (removed or released boards).
--   approved_viewer_rows     Share-code viewer rows on owned boards: about the
--                            number of legacy follows the bridge creates.
--   pending_share_requests   Pending share-code requests on owned boards: the
--                            follow_requests rows the bridge creates (newest
--                            per pair).
--   shared_boards            Boards carried by more than one device (any
--                            viewers), for information.
--   usernames_case_clash     Usernames equal to another account's apart from
--                            case. C1 compares handles in lower case, so only
--                            one of each group can join with it.
--   usernames_invalid        Usernames outside ^[a-z0-9_]{3,20}$ (in lower
--                            case). They keep working for app v1.0.2; joining
--                            needs a valid handle.
--   pg_cron_installed        Whether the hourly hide lift and the daily
--                            action purge get scheduled. Without pg_cron the
--                            community reads still lift expired hides, but
--                            community_actions is not purged.
--   accounts_at_or_over_5_boards
--                            Accounts that own 5 or more boards (approved
--                            owner rows). C1 lowers the board cap from 10 to
--                            5: they keep their boards but cannot claim
--                            another, including a replacement for a broken
--                            board, until they remove one (the steps are in
--                            Docs/plans/community-v1-design.md, "Board cap").

begin;
set transaction read only;

with owned_devices as (
  select devices.id as device_id, devices.board_id
  from public.devices devices
  where devices.board_id is not null
    and exists (
      select 1 from public.device_memberships owners
      where owners.device_id = devices.id and owners.role = 'owner' and owners.status = 'approved'
    )
),
per_device as (
  select owned_devices.board_id, owned_devices.device_id,
         coalesce(array_agg(viewers.user_id order by viewers.user_id) filter (where viewers.user_id is not null), '{}'::uuid[]) as viewer_ids
  from owned_devices
  left join public.device_memberships viewers
    on viewers.device_id = owned_devices.device_id
   and viewers.role = 'viewer'
   and viewers.status = 'approved'
  group by owned_devices.board_id, owned_devices.device_id
),
conflicts as (
  select per_device.board_id
  from per_device
  group by per_device.board_id
  having count(distinct per_device.viewer_ids) > 1
)
select
  (select count(*) from conflicts) as conflicting_boards,
  (select count(distinct devices.id)
     from public.devices devices
     join public.device_memberships viewers
       on viewers.device_id = devices.id and viewers.role = 'viewer' and viewers.status = 'approved'
    where devices.board_id is null) as boardless_viewer_devices,
  (select count(distinct devices.id)
     from public.devices devices
     join public.device_memberships viewers
       on viewers.device_id = devices.id and viewers.role = 'viewer' and viewers.status = 'approved'
    where not exists (
      select 1 from public.device_memberships owners
      where owners.device_id = devices.id and owners.role = 'owner' and owners.status = 'approved'
    )) as ownerless_viewer_devices,
  (select count(*)
     from public.device_memberships viewers
     join owned_devices on owned_devices.device_id = viewers.device_id
    where viewers.role = 'viewer' and viewers.status = 'approved') as approved_viewer_rows,
  (select count(*)
     from public.device_share_requests requests
     join owned_devices on owned_devices.device_id = requests.device_id
    where requests.status = 'pending') as pending_share_requests,
  (select count(*) from (
     select devices.board_id from public.devices devices
     where devices.board_id is not null
     group by devices.board_id having count(*) > 1
   ) shared) as shared_boards,
  (select count(*) from (
     select lower(profiles.username) from public.profiles profiles
     where profiles.username is not null
     group by lower(profiles.username) having count(*) > 1
   ) clashes) as usernames_case_clash,
  (select count(*) from public.profiles profiles
    where profiles.username is not null
      and lower(profiles.username) !~ '^[a-z0-9_]{3,20}$') as usernames_invalid,
  (to_regclass('cron.job') is not null) as pg_cron_installed,
  (select count(*) from (
     select owners.user_id from public.device_memberships owners
     where owners.role = 'owner' and owners.status = 'approved'
     group by owners.user_id having count(*) >= 5
   ) heavy) as accounts_at_or_over_5_boards;

-- The conflicting boards themselves (empty when conflicting_boards is 0):
-- each device carrying the board and its approved viewers.
with owned_devices as (
  select devices.id as device_id, devices.board_id
  from public.devices devices
  where devices.board_id is not null
    and exists (
      select 1 from public.device_memberships owners
      where owners.device_id = devices.id and owners.role = 'owner' and owners.status = 'approved'
    )
),
per_device as (
  select owned_devices.board_id, owned_devices.device_id,
         coalesce(array_agg(viewers.user_id order by viewers.user_id) filter (where viewers.user_id is not null), '{}'::uuid[]) as viewer_ids
  from owned_devices
  left join public.device_memberships viewers
    on viewers.device_id = owned_devices.device_id
   and viewers.role = 'viewer'
   and viewers.status = 'approved'
  group by owned_devices.board_id, owned_devices.device_id
)
select per_device.board_id, per_device.device_id, cardinality(per_device.viewer_ids) as approved_viewers
from per_device
where per_device.board_id in (
  select inner_rows.board_id from per_device inner_rows
  group by inner_rows.board_id
  having count(distinct inner_rows.viewer_ids) > 1
)
order by per_device.board_id, per_device.device_id;

rollback;
