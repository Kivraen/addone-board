begin;

-- C1, data model 3 (tables) and the grant projection.
--
-- Core idea (design): the approved viewer row of device_memberships stays the
-- one thing every read checks (is_device_member, the devices() computed
-- relationship, the metrics RPCs, the snapshot and day-state policies,
-- Realtime, the flash). It becomes a derived grant that the database keeps in
-- step with board_follows. Nothing at board level exists for a requester
-- until approval, so a by-request board leaks nothing.
--
-- Tables (no client privileges at all; RLS on, no policies; not in the
-- Realtime publication):
--   follow_requests  one row per (requester, owner) person pair. No board id
--                    for community requests; legacy_board_id only for a
--                    request made with a share code.
--   board_follows    one row per (follower, board). The row is the grant.
--                    Carries the follower's flash preferences.
--   follow_declines  (requester, owner, declined_at): the re-request cooldown.
--   user_blocks      (blocker, blocked). Created here because the projection
--                    reads it; the RPCs are in 20261215105000.
--
-- sync_board_grants(device_id) makes the device's approved viewer rows equal
-- to: board_follows of the device's board, minus the owner, minus suspended
-- people, minus anyone blocked by or blocking the owner. No approved owner
-- means no viewers. A device with no board (never seen since boards exist)
-- has share-code viewers that no follow stands behind: the projection never
-- grants there and revokes only suspended and blocked people (security
-- review finding 8), so its legacy viewers keep their access. A device whose
-- board leaves it (replacement restore, removal) loses its viewers in the
-- board-change trigger. Rows are revoked (status 'revoked'), as the legacy
-- RPCs did, never deleted; a row is written only when something changes, so
-- Realtime sees no churn.
--
-- What the viewer row gives (security review finding 1; second review N2). A
-- follow, legacy or community, projects to an approved viewer row, which the
-- flash reads. A community follow's row is marked via_community: every
-- direct read leaves it out (is_device_member, so the devices() embed, the
-- snapshot, day-state, day-event and reward-artwork policies and Realtime;
-- the device_memberships policies themselves; the shared-board metrics RPC),
-- and a community follower reads the board only through the community RPCs
-- (list_following_boards and the reads in 20261216109000). A share-code
-- (legacy) follow keeps exactly the reads a share-code friend always had.
-- The person data
-- is narrower: can_access_profile (the profiles SELECT policy) grants the
-- whole profiles row only to the person themself and to the owner and
-- approved viewer of one board when that relationship came from a share
-- code (board_follows.source = 'legacy', or a device with no board). Two
-- people linked by a community follow read each other only through the
-- community RPCs (handle, display name, filtered avatar). See
-- Docs/plans/community-v1-design.md, finding 1, for the exact list of what
-- an approved follower reads.
--
-- When it runs (triggers):
--   * board_follows insert, update, delete (statement level, once per board
--     touched, devices in id order);
--   * devices.board_id change (hardware replacement, owner change, removal);
--   * an approved owner row of device_memberships appearing or going away;
--   * profiles.community_status change (suspension).
--   * A device leaving its account (account_removal_state becomes 'removed',
--     the end of every removal, account deletion and operator release) also
--     deletes the follows of the board it carried if no other device carries
--     it, matching the legacy rule that a removal ends all viewer access. A
--     replacement restore does not pass through 'removed', so follows stay
--     with the board and move to the new hardware.
--
-- Recursion: the projection writes only viewer rows of device_memberships.
-- None of the triggers above fires on a viewer-row change (the membership
-- trigger fires only when an APPROVED OWNER row appears or goes away, and
-- the projection never writes an approved owner row), and the projection
-- never writes board_follows, devices or profiles. The graph has no cycle.
-- The preference mirror in 20261215106000 (viewer row -> board_follows) stops
-- after one step because both sides then hold equal values and the
-- projection writes only differences.
--
-- Concurrency and deadlocks: sync_board_grants first takes the device row
-- with FOR NO KEY UPDATE. Every sync of one device is therefore serialised,
-- and it also waits for any transaction that holds the device row (claim,
-- restore, removal lock it FOR UPDATE first), so the projection always reads
-- committed follows and owner rows (READ COMMITTED: the next statement after
-- the wait sees the other transaction's commit). Concurrent follows and
-- unfollows of one board therefore converge on the last committed state.
-- A statement that touches several boards syncs their devices in ascending id
-- order, and functions that change several people's follows at once
-- (block_user, account deletion) lock all affected devices in ascending id
-- order before they change anything (community_lock_devices), so two such
-- transactions take their locks in the same order. Taking the device row
-- before writing viewer rows also avoids the classic cycle with a claim
-- (claim holds the device row and writes the owner row; the projection waits
-- for the device row before it writes anything that needs a key-share lock on
-- it).

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create or replace function public.community_flash_transition_is_valid(p_transition text)
returns boolean
language sql
immutable
set search_path = public
as $$
  -- Same list as device_memberships_celebration_transition_check
  -- (20260325214500).
  select p_transition in (
    'column_wipe', 'reverse_wipe', 'center_split', 'top_drop', 'diagonal_wave',
    'constellation', 'bottom_rise', 'edge_close', 'reverse_diagonal', 'matrix_rain',
    'venetian', 'pulse_ring', 'laser_scan', 'spiral_collapse', 'glitch_overwrite',
    'comet_overwrite'
  );
$$;

create or replace function public.community_flash_speed_is_valid(p_speed text)
returns boolean
language sql
immutable
set search_path = public
as $$
  -- Same list as device_memberships_celebration_transition_speed_check
  -- (20260325200500).
  select p_speed in ('very_fast', 'fast', 'balanced', 'slow', 'even_slower');
$$;

revoke all on function public.community_flash_transition_is_valid(text) from public, anon, authenticated;
revoke all on function public.community_flash_speed_is_valid(text) from public, anon, authenticated;

create table if not exists public.follow_requests (
  requester_user_id uuid not null references auth.users (id) on delete cascade,
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  legacy_board_id uuid references public.boards (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (requester_user_id, owner_user_id),
  check (requester_user_id <> owner_user_id)
);

create index if not exists follow_requests_owner_idx
  on public.follow_requests (owner_user_id, created_at);

create table if not exists public.board_follows (
  follower_user_id uuid not null references auth.users (id) on delete cascade,
  board_id uuid not null references public.boards (id) on delete cascade,
  source text not null default 'community' check (source in ('community', 'legacy')),
  -- Security review finding 3: a community follow does not flash until the
  -- follower turns it on (set_follow_flash). Share-code follows are written
  -- with flash_enabled = true, as share-code viewers always had it.
  flash_enabled boolean not null default false,
  flash_transition text not null default 'column_wipe'
    check (public.community_flash_transition_is_valid(flash_transition)),
  flash_transition_speed text not null default 'balanced'
    check (public.community_flash_speed_is_valid(flash_transition_speed)),
  flash_dwell_seconds integer not null default 15 check (flash_dwell_seconds between 1 and 60),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (follower_user_id, board_id)
);

create index if not exists board_follows_board_idx
  on public.board_follows (board_id, created_at);

create table if not exists public.follow_declines (
  requester_user_id uuid not null references auth.users (id) on delete cascade,
  owner_user_id uuid not null references auth.users (id) on delete cascade,
  declined_at timestamptz not null default now(),
  primary key (requester_user_id, owner_user_id)
);

create table if not exists public.user_blocks (
  blocker_user_id uuid not null references auth.users (id) on delete cascade,
  blocked_user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_user_id, blocked_user_id),
  check (blocker_user_id <> blocked_user_id)
);

create index if not exists user_blocks_blocked_idx
  on public.user_blocks (blocked_user_id);

comment on table public.follow_requests is 'C1. A pending request to follow a person (not a board). No client access; see list_incoming_follow_requests and list_following.';
comment on table public.board_follows is 'C1. One row per follower and board: the grant that sync_board_grants projects onto approved viewer rows. No client access.';
comment on table public.follow_declines is 'C1. Declined requests, for the re-request cooldown (community_settings.decline_cooldown). No client access.';
comment on table public.user_blocks is 'C1. Blocks. A block removes follows and requests both ways and stops new ones both ways. No client access; see block_user.';

drop trigger if exists set_board_follows_updated_at on public.board_follows;
create trigger set_board_follows_updated_at
before update on public.board_follows
for each row
execute function public.set_updated_at();

alter table public.follow_requests enable row level security;
alter table public.board_follows enable row level security;
alter table public.follow_declines enable row level security;
alter table public.user_blocks enable row level security;

revoke all on table public.follow_requests from public, anon, authenticated;
revoke all on table public.board_follows from public, anon, authenticated;
revoke all on table public.follow_declines from public, anon, authenticated;
revoke all on table public.user_blocks from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create or replace function public.community_blocked_between(p_a uuid, p_b uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.user_blocks blocks
    where (blocks.blocker_user_id = p_a and blocks.blocked_user_id = p_b)
       or (blocks.blocker_user_id = p_b and blocks.blocked_user_id = p_a)
  );
$$;

revoke all on function public.community_blocked_between(uuid, uuid) from public, anon, authenticated;

-- Locks devices in ascending id order (see the header).
create or replace function public.community_lock_devices(p_device_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform 1
  from public.devices devices
  where devices.id = any(coalesce(p_device_ids, '{}'::uuid[]))
  order by devices.id
  for no key update;
end;
$$;

revoke all on function public.community_lock_devices(uuid[]) from public, anon, authenticated;

-- Every device that carries a board owned by any of these people, or that
-- any of them owns through an approved owner row (also a device with no
-- board).
create or replace function public.community_devices_of_owners(p_user_ids uuid[])
returns uuid[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(owned.id order by owned.id), '{}'::uuid[])
  from (
    select devices.id
    from public.devices devices
    join public.boards boards
      on boards.id = devices.board_id
    where boards.owner_user_id = any(coalesce(p_user_ids, '{}'::uuid[]))
    union
    select owners.device_id
    from public.device_memberships owners
    where owners.user_id = any(coalesce(p_user_ids, '{}'::uuid[]))
      and owners.role = 'owner'
      and owners.status = 'approved'
  ) owned;
$$;

revoke all on function public.community_devices_of_owners(uuid[]) from public, anon, authenticated;

-- The grant set of a device: see the header.
create or replace function public.board_grant_set(p_board_id uuid, p_owner_user_id uuid)
returns setof public.board_follows
language sql
stable
security definer
set search_path = public
as $$
  select follows.*
  from public.board_follows follows
  left join public.profiles profiles
    on profiles.user_id = follows.follower_user_id
  where p_board_id is not null
    and p_owner_user_id is not null
    and follows.board_id = p_board_id
    and follows.follower_user_id <> p_owner_user_id
    and coalesce(profiles.community_status, 'active') <> 'suspended'
    and not exists (
      select 1
      from public.user_blocks blocks
      where (blocks.blocker_user_id = p_owner_user_id and blocks.blocked_user_id = follows.follower_user_id)
         or (blocks.blocker_user_id = follows.follower_user_id and blocks.blocked_user_id = p_owner_user_id)
    );
$$;

revoke all on function public.board_grant_set(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The projection
-- ---------------------------------------------------------------------------

create or replace function public.sync_board_grants(p_device_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  target_device public.devices;
  owner_user_id uuid;
  revoked_count integer := 0;
  granted_count integer := 0;
begin
  if p_device_id is null then
    return 0;
  end if;

  -- N4: nothing changes before the legacy bridge has copied the share-code
  -- links (a viewer row with no follow behind it would be revoked).
  if not public.community_bridge_done() then
    return 0;
  end if;

  select *
  into target_device
  from public.devices devices
  where devices.id = p_device_id
  for no key update;

  if not found then
    return 0;
  end if;

  select memberships.user_id
  into owner_user_id
  from public.device_memberships memberships
  where memberships.device_id = target_device.id
    and memberships.role = 'owner'
    and memberships.status = 'approved'
  limit 1;

  -- A device with no board: share-code viewers with no follow behind them.
  -- Never grant; revoke only when there is no owner, or the viewer is
  -- suspended or blocked either way with the owner.
  if target_device.board_id is null then
    update public.device_memberships memberships
    set status = 'revoked'
    where memberships.device_id = target_device.id
      and memberships.role = 'viewer'
      and memberships.status = 'approved'
      and (
        owner_user_id is null
        or exists (
          select 1 from public.profiles profiles
          where profiles.user_id = memberships.user_id
            and profiles.community_status = 'suspended'
        )
        or public.community_blocked_between(owner_user_id, memberships.user_id)
      );
    get diagnostics revoked_count = row_count;
    return revoked_count;
  end if;

  update public.device_memberships memberships
  set status = 'revoked'
  where memberships.device_id = target_device.id
    and memberships.role = 'viewer'
    and memberships.status = 'approved'
    and not exists (
      select 1
      from public.board_grant_set(target_device.board_id, owner_user_id) grants
      where grants.follower_user_id = memberships.user_id
    );
  get diagnostics revoked_count = row_count;

  insert into public.device_memberships as memberships (
    device_id,
    user_id,
    role,
    status,
    approved_by_user_id,
    approved_at,
    celebration_enabled,
    celebration_transition,
    celebration_transition_speed,
    celebration_dwell_seconds,
    via_community
  )
  select
    target_device.id,
    grants.follower_user_id,
    'viewer',
    'approved',
    owner_user_id,
    now(),
    grants.flash_enabled,
    grants.flash_transition,
    grants.flash_transition_speed,
    grants.flash_dwell_seconds,
    grants.source = 'community'
  from public.board_grant_set(target_device.board_id, owner_user_id) grants
  on conflict (device_id, user_id) do update
  set
    role = 'viewer',
    status = 'approved',
    approved_by_user_id = case
      when memberships.status = 'approved' then memberships.approved_by_user_id
      else excluded.approved_by_user_id
    end,
    approved_at = case
      when memberships.status = 'approved' then memberships.approved_at
      else excluded.approved_at
    end,
    celebration_enabled = excluded.celebration_enabled,
    celebration_transition = excluded.celebration_transition,
    celebration_transition_speed = excluded.celebration_transition_speed,
    celebration_dwell_seconds = excluded.celebration_dwell_seconds,
    via_community = excluded.via_community
  where
    -- Never touch the approved owner row (the grant set excludes the owner,
    -- this is the second fence).
    not (memberships.role = 'owner' and memberships.status = 'approved')
    and (
      memberships.role is distinct from 'viewer'
      or memberships.status is distinct from 'approved'
      or memberships.celebration_enabled is distinct from excluded.celebration_enabled
      or memberships.celebration_transition is distinct from excluded.celebration_transition
      or memberships.celebration_transition_speed is distinct from excluded.celebration_transition_speed
      or memberships.celebration_dwell_seconds is distinct from excluded.celebration_dwell_seconds
      or memberships.via_community is distinct from excluded.via_community
    );
  get diagnostics granted_count = row_count;

  return revoked_count + granted_count;
end;
$$;

comment on function public.sync_board_grants(uuid) is
  'C1. Makes the device''s approved viewer rows equal to the follows of its board (minus owner, suspended people and blocks). Idempotent. Called by triggers; service role may call it to repair.';

revoke all on function public.sync_board_grants(uuid) from public, anon, authenticated;
grant execute on function public.sync_board_grants(uuid) to service_role;

create or replace function public.sync_board_grants_for_boards(p_board_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  target_device_id uuid;
  changed integer := 0;
begin
  for target_device_id in
    select devices.id
    from public.devices devices
    where devices.board_id = any(coalesce(p_board_ids, '{}'::uuid[]))
    order by devices.id
  loop
    changed := changed + public.sync_board_grants(target_device_id);
  end loop;

  return changed;
end;
$$;

revoke all on function public.sync_board_grants_for_boards(uuid[]) from public, anon, authenticated;
grant execute on function public.sync_board_grants_for_boards(uuid[]) to service_role;

-- ---------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------

create or replace function public.community_follows_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  touched_board_ids uuid[];
begin
  -- Each trigger names its transition table changed_rows.
  select coalesce(array_agg(distinct changed_rows.board_id), '{}'::uuid[])
  into touched_board_ids
  from changed_rows;

  perform public.sync_board_grants_for_boards(touched_board_ids);
  return null;
end;
$$;

revoke all on function public.community_follows_changed() from public, anon, authenticated;

drop trigger if exists community_follows_inserted on public.board_follows;
create trigger community_follows_inserted
after insert on public.board_follows
referencing new table as changed_rows
for each statement
execute function public.community_follows_changed();

drop trigger if exists community_follows_updated on public.board_follows;
create trigger community_follows_updated
after update on public.board_follows
referencing new table as changed_rows
for each statement
execute function public.community_follows_changed();

drop trigger if exists community_follows_deleted on public.board_follows;
create trigger community_follows_deleted
after delete on public.board_follows
referencing old table as changed_rows
for each statement
execute function public.community_follows_changed();

create or replace function public.community_device_board_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- N4: inert until the legacy bridge has run.
  if not public.community_bridge_done() then
    return null;
  end if;

  -- The device left its account: the follows of the board it carried end,
  -- unless another device still carries that board.
  if new.account_removal_state = 'removed'
     and old.account_removal_state is distinct from 'removed'
     and old.board_id is not null
     and not exists (
       select 1
       from public.devices others
       where others.board_id = old.board_id
         and others.id <> new.id
     ) then
    delete from public.board_follows follows
    where follows.board_id = old.board_id;

    update public.follow_requests requests
    set legacy_board_id = null
    where requests.legacy_board_id = old.board_id;
  end if;

  -- The board left this device (replacement restore, removal): the people
  -- who followed it see nothing here any more. The board's new device is
  -- synced by its own trigger.
  if new.board_id is null and old.board_id is not null then
    update public.device_memberships memberships
    set status = 'revoked'
    where memberships.device_id = new.id
      and memberships.role = 'viewer'
      and memberships.status = 'approved';
  end if;

  if new.board_id is distinct from old.board_id then
    perform public.sync_board_grants(new.id);
  end if;

  return null;
end;
$$;

revoke all on function public.community_device_board_changed() from public, anon, authenticated;

drop trigger if exists community_device_board_changed on public.devices;
create trigger community_device_board_changed
after update of board_id, account_removal_state on public.devices
for each row
when (
  old.board_id is distinct from new.board_id
  or old.account_removal_state is distinct from new.account_removal_state
)
execute function public.community_device_board_changed();

create or replace function public.community_owner_membership_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  was_owner boolean := false;
  is_owner boolean := false;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    was_owner := old.role = 'owner' and old.status = 'approved';
  end if;

  if tg_op in ('INSERT', 'UPDATE') then
    is_owner := new.role = 'owner' and new.status = 'approved';
  end if;

  if tg_op = 'UPDATE'
     and was_owner = is_owner
     and old.user_id is not distinct from new.user_id
     and old.device_id is not distinct from new.device_id then
    -- Reminder settings and the like: nothing to project.
    return null;
  end if;

  if was_owner then
    perform public.sync_board_grants(old.device_id);
  end if;

  if is_owner and (not was_owner or new.device_id is distinct from old.device_id) then
    perform public.sync_board_grants(new.device_id);
  end if;

  return null;
end;
$$;

revoke all on function public.community_owner_membership_changed() from public, anon, authenticated;

drop trigger if exists community_owner_membership_changed on public.device_memberships;
create trigger community_owner_membership_changed
after insert or update or delete on public.device_memberships
for each row
execute function public.community_owner_membership_changed();

create or replace function public.community_status_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  followed_board_ids uuid[];
begin
  select coalesce(array_agg(follows.board_id), '{}'::uuid[])
  into followed_board_ids
  from public.board_follows follows
  where follows.follower_user_id = new.user_id;

  perform public.sync_board_grants_for_boards(followed_board_ids);
  return null;
end;
$$;

revoke all on function public.community_status_changed() from public, anon, authenticated;

drop trigger if exists community_status_changed on public.profiles;
create trigger community_status_changed
after update of community_status on public.profiles
for each row
when (old.community_status is distinct from new.community_status)
execute function public.community_status_changed();

-- ---------------------------------------------------------------------------
-- Person data across a viewer row (security review finding 1)
-- ---------------------------------------------------------------------------

-- True when the approved viewer p_viewer_user_id of p_device_id is there
-- through a share code: the follow of the device's board has source
-- 'legacy', or the device has no board (only share codes put viewers there).
create or replace function public.community_viewer_is_legacy(p_device_id uuid, p_viewer_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.devices devices
    where devices.id = p_device_id
      and (
        devices.board_id is null
        or exists (
          select 1
          from public.board_follows follows
          where follows.board_id = devices.board_id
            and follows.follower_user_id = p_viewer_user_id
            and follows.source = 'legacy'
        )
      )
  );
$$;

revoke all on function public.community_viewer_is_legacy(uuid, uuid) from public, anon, authenticated;

-- The profiles SELECT policy. Self, or the owner and an approved viewer of
-- one board whose relationship came from a share code. Two viewers of one
-- board (co-followers) never see each other; a community follow gives no
-- profile row either way.
create or replace function public.can_access_profile(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    p_user_id = auth.uid()
    or exists (
      select 1
      from public.device_memberships mine
      join public.device_memberships theirs
        on theirs.device_id = mine.device_id
      where mine.user_id = auth.uid()
        and mine.status = 'approved'
        and theirs.user_id = p_user_id
        and theirs.status = 'approved'
        and (
          (mine.role = 'owner' and theirs.role = 'viewer'
            and public.community_viewer_is_legacy(mine.device_id, theirs.user_id))
          or (mine.role = 'viewer' and theirs.role = 'owner'
            and public.community_viewer_is_legacy(mine.device_id, mine.user_id))
        )
    );
$$;

revoke all on function public.can_access_profile(uuid) from public, anon;
grant execute on function public.can_access_profile(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Community follows off the direct read path (second review, N2)
-- ---------------------------------------------------------------------------

-- Realtime cannot leave columns out of a row it delivers, and the
-- devices(device_memberships) embed, the snapshot rows and the day events
-- carry presence, time zone, firmware, settings and check-in times. So a
-- community follower gets no direct read at all: the viewer row the
-- projection writes for a community follow is marked via_community, and
-- every RLS check of membership leaves such a row out. The flash, which runs
-- as the definer, still reads it. A community follower reads the board
-- through list_following_boards (20261216109000), the owner reads followers
-- through list_my_followers and list_device_viewers.
alter table public.device_memberships
  add column if not exists via_community boolean not null default false;

comment on column public.device_memberships.via_community is
  'C1. True on an approved viewer row that the projection wrote for a community follow (board_follows.source = community). Such a row gives no direct read (RLS, the devices() embed, Realtime); the community RPCs serve that follower. Written only by sync_board_grants.';

create or replace function public.community_guard_membership_via_community()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('anon', 'authenticated')
     and (
       (tg_op = 'INSERT' and new.via_community)
       or (tg_op = 'UPDATE' and new.via_community is distinct from old.via_community)
     ) then
    raise exception 'Protected device membership fields cannot be changed directly.' using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function public.community_guard_membership_via_community() from public, anon, authenticated;

drop trigger if exists community_guard_membership_via_community on public.device_memberships;
create trigger community_guard_membership_via_community
before insert or update on public.device_memberships
for each row
execute function public.community_guard_membership_via_community();

-- The membership check behind every direct read (body from 20260308113000;
-- signature, defaults and grants unchanged). A community viewer row does not
-- count; owner rows and share-code viewer rows count as before.
create or replace function public.is_device_member(
  p_device_id uuid,
  p_roles public.device_membership_role[] default array['owner', 'viewer']::public.device_membership_role[],
  p_statuses public.device_membership_status[] default array['approved']::public.device_membership_status[]
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.device_memberships memberships
    where memberships.device_id = p_device_id
      and memberships.user_id = auth.uid()
      and memberships.role = any (p_roles)
      and memberships.status = any (p_statuses)
      and not memberships.via_community
  );
$$;

-- The membership rows themselves: a community viewer row is readable and
-- writable by no client (its own follower, or the owner, who would read the
-- follower's reminder settings). Everything else as before.
drop policy if exists "device_memberships_select_self_or_owner" on public.device_memberships;
create policy "device_memberships_select_self_or_owner"
on public.device_memberships
for select
to authenticated
using (
  not via_community
  and (user_id = auth.uid() or public.is_device_owner(device_id))
);

drop policy if exists "device_memberships_update_for_self_or_owner" on public.device_memberships;
create policy "device_memberships_update_for_self_or_owner"
on public.device_memberships
for update
to authenticated
using (
  not via_community
  and (user_id = auth.uid() or public.is_device_owner(device_id))
)
with check (
  not via_community
  and (user_id = auth.uid() or public.is_device_owner(device_id))
);

commit;
