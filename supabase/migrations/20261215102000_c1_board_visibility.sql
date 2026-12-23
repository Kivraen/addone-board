begin;

-- C1, data model 2: who can see a board.
--
--   * Enum board_visibility (private, by_request, public);
--     boards.visibility, default private. Visibility belongs to the logical
--     board, so it survives a hardware replacement; a new owner always gets a
--     new board (claim_device_for_user), so a new owner's board is private
--     with no code for it.
--   * devices.flash_for_following: the recipient-side switch per board (a
--     board flashes for people its owner follows). Default on, so nothing
--     changes for boards that flash for friends today.
--   * devices.flash_quiet_hours: per-board quiet hours (provisional answer 5,
--     on by default). Enforced only when
--     community_settings.flash_quiet_hours_enforced is on (off in C1).
--   * set_board_visibility(device_id, visibility): owner only; anything but
--     private needs a joined, not suspended owner; going public approves this
--     owner's pending requests for that board. Going private keeps the
--     followers unless community_settings.private_keeps_followers is off
--     (provisional answer 2); remove_all_board_followers is the "Remove all"
--     button.
--   * leave_community: not findable again; every board back to private;
--     pending requests both ways dropped; followers kept. The handle stays
--     the person's username, and handle_changed_at and any held handles are
--     kept, so leaving and joining again does not skip the handle rules
--     (security review finding 5).
--   * boards.last_activity_at: the hour (UTC, rounded down) in which a
--     board last uploaded a snapshot, by SERVER time, kept up to date by a
--     trigger on devices (every board, so a by-request board's followers
--     see it too; one write an hour at most), and set when a board goes
--     public. Second review N1/N5: never the board's own generated_at
--     (a board cannot pin itself to the top of Everyone), and written at
--     most once an hour per board (not on every snapshot). Community reads
--     show this rounded value ("updated X ago" to the hour), and Everyone
--     orders by it, newest hour first, then by board id, so the order
--     inside an hour tells nothing either. Everyone pages by
--     (last_activity_at, id) on a partial index of public boards, so a page
--     costs the same however many boards there are (security review
--     finding 9).
--
-- Lock order: set_board_visibility locks the devices carrying the board (in
-- id order) before the board row, the same order as a snapshot upload
-- (device row, then the board through the activity trigger) and the
-- projection (device rows).
--
-- boards stays owner-only for SELECT (boards_select_own) and has no client
-- write policy, so visibility changes only through these functions. The
-- tables and the helper they use (board_follows, follow_requests,
-- community_grant_board_to_pending_requesters) are created in
-- 20261215103000 and 20261215104000; PL/pgSQL resolves them when the
-- function runs.

do $$
begin
  if not exists (select 1 from pg_type where typname = 'board_visibility' and typnamespace = 'public'::regnamespace) then
    create type public.board_visibility as enum ('private', 'by_request', 'public');
  end if;
end;
$$;

alter table public.boards
  add column if not exists visibility public.board_visibility not null default 'private';

comment on column public.boards.visibility is
  'C1. private: not in the community. by_request: the owner can be found by name; habit and grid stay hidden until the owner approves a follower. public: anyone signed in can see it and follow at once. Changed only by set_board_visibility, leave_community and account deletion.';

create index if not exists boards_public_owner_idx
  on public.boards (owner_user_id)
  where visibility <> 'private' and archived_at is null;

alter table public.boards
  add column if not exists last_activity_at timestamptz not null default date_trunc('hour', now(), 'UTC');

comment on column public.boards.last_activity_at is
  'C1. The UTC hour (rounded down, server time) of the newest snapshot of a device carrying this board (written at most once an hour; set when the board goes public). Community reads show it as is. Everyone pages by (last_activity_at, id).';

create index if not exists boards_public_activity_idx
  on public.boards (last_activity_at, id)
  where visibility = 'public' and archived_at is null;

create or replace function public.community_board_activity_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- N1/N5: server time rounded down to the hour; a write only when the
  -- hour moved on.
  update public.boards boards
  set last_activity_at = date_trunc('hour', now(), 'UTC')
  where boards.id = new.board_id
    and boards.last_activity_at < date_trunc('hour', now(), 'UTC');

  return null;
end;
$$;

revoke all on function public.community_board_activity_changed() from public, anon, authenticated;

drop trigger if exists community_board_activity_changed on public.devices;
create trigger community_board_activity_changed
after update of last_snapshot_at on public.devices
for each row
when (new.board_id is not null and new.last_snapshot_at is distinct from old.last_snapshot_at)
execute function public.community_board_activity_changed();

alter table public.devices
  add column if not exists flash_for_following boolean not null default true,
  add column if not exists flash_quiet_hours boolean not null default true;

comment on column public.devices.flash_for_following is
  'C1. Recipient-side switch: this board plays flashes for the people its owner follows.';
comment on column public.devices.flash_quiet_hours is
  'C1. No flashes between community_settings.flash_quiet_start and flash_quiet_end at this board''s time zone, when community_settings.flash_quiet_hours_enforced is on.';

create or replace function public.set_board_visibility(
  p_device_id uuid,
  p_visibility public.board_visibility
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  target_board public.boards;
  owner_profile public.profiles;
  granted integer := 0;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if p_visibility is null then
    raise exception 'Visibility is required.';
  end if;

  if not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can change who sees this board.';
  end if;

  select boards.id
  into target_board.id
  from public.devices devices
  join public.boards boards
    on boards.id = devices.board_id
  where devices.id = p_device_id
    and boards.owner_user_id = auth.uid();

  if target_board.id is null then
    raise exception 'This device has no board.';
  end if;

  -- Devices first, then the board (see the header).
  perform public.community_lock_devices(
    array(select devices.id from public.devices devices where devices.board_id = target_board.id)
  );

  select boards.*
  into target_board
  from public.boards boards
  where boards.id = target_board.id
    and boards.owner_user_id = auth.uid()
  for no key update;

  if not found then
    raise exception 'This device has no board.';
  end if;

  if p_visibility <> 'private' then
    select * into owner_profile from public.profiles profiles where profiles.user_id = auth.uid();
    if owner_profile.community_joined_at is null or owner_profile.community_status = 'suspended' then
      raise exception 'join_required' using errcode = '42501', hint = 'Join the community before sharing a board.';
    end if;
  end if;

  update public.boards boards
  set visibility = p_visibility,
      last_activity_at = case
        when p_visibility = 'public' and target_board.visibility <> 'public' then date_trunc('hour', least(
          coalesce(
            (select max(devices.last_snapshot_at) from public.devices devices where devices.board_id = target_board.id),
            boards.last_activity_at
          ),
          now()
        ), 'UTC')
        else boards.last_activity_at
      end
  where boards.id = target_board.id;

  if p_visibility = 'private' and not settings.private_keeps_followers then
    delete from public.board_follows follows
    where follows.board_id = target_board.id;
  end if;

  if p_visibility = 'public' and target_board.visibility <> 'public' then
    granted := public.community_grant_board_to_pending_requesters(target_board.id, auth.uid());
  end if;

  return jsonb_build_object(
    'board_id', target_board.id,
    'visibility', p_visibility,
    'approved_requests', granted
  );
end;
$$;

revoke all on function public.set_board_visibility(uuid, public.board_visibility) from public, anon;
grant execute on function public.set_board_visibility(uuid, public.board_visibility) to authenticated;

create or replace function public.remove_all_board_followers(p_device_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  target_board_id uuid;
  removed integer;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can remove followers.';
  end if;

  select boards.id
  into target_board_id
  from public.devices devices
  join public.boards boards
    on boards.id = devices.board_id
  where devices.id = p_device_id
    and boards.owner_user_id = auth.uid();

  if target_board_id is null then
    return 0;
  end if;

  delete from public.board_follows follows
  where follows.board_id = target_board_id;
  get diagnostics removed = row_count;

  return removed;
end;
$$;

revoke all on function public.remove_all_board_followers(uuid) from public, anon;
grant execute on function public.remove_all_board_followers(uuid) to authenticated;

create or replace function public.leave_community()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  update public.profiles profiles
  set community_joined_at = null,
      updated_at = now()
  where profiles.user_id = auth.uid();

  update public.boards boards
  set visibility = 'private'
  where boards.owner_user_id = auth.uid()
    and boards.visibility <> 'private';

  -- Requests made with a share code (legacy_board_id set) belong to the
  -- share-code path, which does not need a joined account; they stay.
  delete from public.follow_requests requests
  where (requests.requester_user_id = auth.uid() or requests.owner_user_id = auth.uid())
    and requests.legacy_board_id is null;

  return jsonb_build_object('status', 'ok');
end;
$$;

revoke all on function public.leave_community() from public, anon;
grant execute on function public.leave_community() to authenticated;

commit;
