begin;

-- C1, data model 5: the legacy bridge.
--
-- 1. community_bridge_legacy_relationships() copies today's relationships
--    into the new tables:
--      * every approved viewer row on a device that has a board and an
--        approved owner becomes a board_follows row (source 'legacy', the
--        viewer's celebration settings as flash settings, created_at = when
--        the viewer was approved);
--      * every pending share request on such a device becomes a
--        follow_requests row for the (requester, owner) pair, with
--        legacy_board_id = that device's board (newest request per pair).
--    All boards stay private (the column default) and nobody is joined, so
--    nobody becomes findable. The projection then runs only for boards that
--    got follows and finds nothing to change, because the follows are exactly
--    the approved viewers. The function refuses to run (and the migration
--    fails) if that would not be so: two devices carrying one board with
--    different viewers, which the projection would merge. It is idempotent;
--    the service role can run it again.
--    Devices with approved viewers but no board or no approved owner are
--    left alone and counted in a NOTICE. The projection never grants on a
--    device with no board and leaves its share-code viewers in place (it
--    revokes only suspended and blocked people there); on a device with no
--    approved owner it revokes them (an ownerless board shares nothing).
--    Count both kinds in production before deploying (design doc, finding
--    8).
--
-- 2. The share-code RPCs of app v1.0.2 keep their signatures, answers and
--    errors and also write the new tables:
--      request_device_view_access  + follow_requests row (only when the
--                                    pair has none: an open community
--                                    request stays one, second review N6);
--                                    refused like an
--                                    invalid code when the pair is blocked or
--                                    share codes are switched off
--                                    (community_settings.share_codes_enabled,
--                                    provisional answer 6); counted against
--                                    follows and requests per day
--      approve_device_view_request   writes board_follows; the projection
--                                    creates the viewer row exactly as before.
--                                    A requester who already follows the
--                                    board through the community gets that
--                                    follow turned into a share-code one
--                                    (legacy, their flash choice kept), so
--                                    app v1.0.2 shows it (third review;
--                                    approve_follow_request does the same)
--      reject_device_view_request    drops the follow_requests row
--      revoke_device_viewer_membership, leave_shared_board
--                                    delete the board_follows row; the
--                                    projection revokes the viewer row
--    set_shared_board_celebration_preferences and
--    set_shared_board_celebration_enabled keep their bodies, signatures and
--    answers, and refuse a community follow's viewer row
--    (via_community) like a missing one: community follows change flashes
--    with set_follow_flash and end with unfollow_person; leave_shared_board
--    refuses those rows the same way (third review). A trigger copies a
--    viewer row's celebration settings to its board_follows row whoever
--    writes them (those RPCs, or a viewer's own direct update), so the
--    projection never overwrites a choice with an older one. That trigger
--    stops after one step: once both sides are equal the projection writes
--    nothing.
--    rotate_device_share_code and list_device_share_requests are unchanged.
--    list_device_viewers and list_shared_board_owners keep their signatures
--    and columns; across a community follow (not a share code) the avatar is
--    the filtered one (community_avatar_url), as in the community RPCs
--    (security review finding 1).
--
-- Nothing is dropped. Share codes retire in C8.

-- ---------------------------------------------------------------------------
-- 1. The copy
-- ---------------------------------------------------------------------------

create or replace function public.community_bridge_legacy_relationships()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  conflicting_boards integer;
  ownerless_devices integer;
  follows_added integer;
  requests_added integer;
begin
  -- Boards whose devices disagree about who may see them.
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
  select count(*) into conflicting_boards
  from (
    select per_device.board_id
    from per_device
    group by per_device.board_id
    having count(distinct per_device.viewer_ids) > 1
  ) conflicts;

  if conflicting_boards > 0 then
    raise exception 'Legacy bridge refused: % board(s) are carried by several devices with different viewers. Resolve them first.', conflicting_boards;
  end if;

  select count(distinct devices.id) into ownerless_devices
  from public.devices devices
  join public.device_memberships viewers
    on viewers.device_id = devices.id
   and viewers.role = 'viewer'
   and viewers.status = 'approved'
  where devices.board_id is null
     or not exists (
       select 1 from public.device_memberships owners
       where owners.device_id = devices.id and owners.role = 'owner' and owners.status = 'approved'
     );

  if ownerless_devices > 0 then
    raise notice 'Legacy bridge: % device(s) have approved viewers but no board or no approved owner; left as they are.', ownerless_devices;
  end if;

  -- N4: from here on the projection and the C1 triggers run. In the same
  -- transaction as the copy below, so they see the copied follows (the
  -- follows insert syncs once per board, after the whole statement).
  update public.community_settings settings
  set legacy_bridge_completed_at = coalesce(settings.legacy_bridge_completed_at, now())
  where settings.id = true;

  insert into public.board_follows (
    follower_user_id,
    board_id,
    source,
    flash_enabled,
    flash_transition,
    flash_transition_speed,
    flash_dwell_seconds,
    created_at
  )
  select distinct on (viewers.user_id, devices.board_id)
    viewers.user_id,
    devices.board_id,
    'legacy',
    viewers.celebration_enabled,
    viewers.celebration_transition,
    viewers.celebration_transition_speed,
    viewers.celebration_dwell_seconds,
    coalesce(viewers.approved_at, viewers.created_at)
  from public.device_memberships viewers
  join public.devices devices
    on devices.id = viewers.device_id
  join public.device_memberships owners
    on owners.device_id = devices.id
   and owners.role = 'owner'
   and owners.status = 'approved'
  where viewers.role = 'viewer'
    and viewers.status = 'approved'
    and devices.board_id is not null
    and viewers.user_id <> owners.user_id
  order by viewers.user_id, devices.board_id, viewers.updated_at desc
  on conflict (follower_user_id, board_id) do nothing;
  get diagnostics follows_added = row_count;

  insert into public.follow_requests (requester_user_id, owner_user_id, legacy_board_id, created_at)
  select distinct on (requests.requester_user_id, owners.user_id)
    requests.requester_user_id,
    owners.user_id,
    devices.board_id,
    requests.created_at
  from public.device_share_requests requests
  join public.devices devices
    on devices.id = requests.device_id
  join public.device_memberships owners
    on owners.device_id = devices.id
   and owners.role = 'owner'
   and owners.status = 'approved'
  where requests.status = 'pending'
    and devices.board_id is not null
    and requests.requester_user_id <> owners.user_id
    and not exists (
      select 1 from public.board_follows follows
      where follows.follower_user_id = requests.requester_user_id
        and follows.board_id = devices.board_id
    )
  order by requests.requester_user_id, owners.user_id, requests.created_at desc
  on conflict (requester_user_id, owner_user_id) do nothing;
  get diagnostics requests_added = row_count;

  return jsonb_build_object(
    'follows_added', follows_added,
    'requests_added', requests_added,
    'devices_left_alone', ownerless_devices
  );
end;
$$;

revoke all on function public.community_bridge_legacy_relationships() from public, anon, authenticated;
grant execute on function public.community_bridge_legacy_relationships() to service_role;

-- ---------------------------------------------------------------------------
-- 2. Celebration settings follow the viewer row
-- ---------------------------------------------------------------------------

create or replace function public.community_mirror_viewer_preferences()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.board_follows follows
  set
    flash_enabled = new.celebration_enabled,
    flash_transition = new.celebration_transition,
    flash_transition_speed = new.celebration_transition_speed,
    flash_dwell_seconds = new.celebration_dwell_seconds
  from public.devices devices
  where devices.id = new.device_id
    and follows.board_id = devices.board_id
    and follows.follower_user_id = new.user_id
    and (
      follows.flash_enabled is distinct from new.celebration_enabled
      or follows.flash_transition is distinct from new.celebration_transition
      or follows.flash_transition_speed is distinct from new.celebration_transition_speed
      or follows.flash_dwell_seconds is distinct from new.celebration_dwell_seconds
    );

  return null;
end;
$$;

revoke all on function public.community_mirror_viewer_preferences() from public, anon, authenticated;

drop trigger if exists community_mirror_viewer_preferences on public.device_memberships;
create trigger community_mirror_viewer_preferences
after update of celebration_enabled, celebration_transition, celebration_transition_speed, celebration_dwell_seconds
on public.device_memberships
for each row
when (
  new.role = 'viewer'
  and new.status = 'approved'
  and (
    old.celebration_enabled is distinct from new.celebration_enabled
    or old.celebration_transition is distinct from new.celebration_transition
    or old.celebration_transition_speed is distinct from new.celebration_transition_speed
    or old.celebration_dwell_seconds is distinct from new.celebration_dwell_seconds
  )
)
execute function public.community_mirror_viewer_preferences();

-- ---------------------------------------------------------------------------
-- 3. Share-code RPCs (bodies from 20260308113000, 20260324200532,
--    20260324223500; signatures, answers and errors unchanged)
-- ---------------------------------------------------------------------------

create or replace function public.request_device_view_access(p_code text)
returns public.device_share_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  normalized_code text := upper(nullif(trim(p_code), ''));
  share_code public.device_share_codes;
  pending_request public.device_share_requests;
  board_owner_user_id uuid;
  target_board_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if normalized_code is null then
    raise exception 'Share code is required.';
  end if;

  select *
  into share_code
  from public.device_share_codes share_codes
  where share_codes.code = normalized_code
    and share_codes.is_active = true
    and (share_codes.expires_at is null or share_codes.expires_at > now());

  if not found or not settings.share_codes_enabled then
    raise exception 'Share code is invalid or expired.';
  end if;

  select owners.user_id, devices.board_id
  into board_owner_user_id, target_board_id
  from public.devices devices
  left join public.device_memberships owners
    on owners.device_id = devices.id
   and owners.role = 'owner'
   and owners.status = 'approved'
  where devices.id = share_code.device_id;

  -- C1: a block either way looks like a dead code.
  if board_owner_user_id is not null and public.community_blocked_between(auth.uid(), board_owner_user_id) then
    raise exception 'Share code is invalid or expired.';
  end if;

  if exists (
    select 1
    from public.device_memberships memberships
    where memberships.device_id = share_code.device_id
      and memberships.user_id = auth.uid()
      and memberships.status = 'approved'
      -- Third review: a community follower may still ask with the share
      -- code; the owner's approval turns the follow into a share-code one.
      and not memberships.via_community
  ) then
    raise exception 'This device is already linked to your account.';
  end if;

  select *
  into pending_request
  from public.device_share_requests requests
  where requests.device_id = share_code.device_id
    and requests.requester_user_id = auth.uid()
    and requests.status = 'pending';

  if found then
    return pending_request;
  end if;

  -- C1: follows and requests per day. A refusal writes nothing.
  if not public.community_take_action(auth.uid(), 'follow', settings.follow_actions_per_day, interval '1 day') then
    raise exception 'Too many requests today. Try again tomorrow.';
  end if;

  insert into public.device_share_requests (device_id, share_code_id, requester_user_id)
  values (share_code.device_id, share_code.id, auth.uid())
  returning * into pending_request;

  if board_owner_user_id is not null and target_board_id is not null and board_owner_user_id <> auth.uid() then
    -- N6: a community request already open for this pair stays a community
    -- request (approving it grants no share-code follow); the share-code
    -- request is approved on the share-code path
    -- (approve_device_view_request) on its own.
    insert into public.follow_requests (requester_user_id, owner_user_id, legacy_board_id)
    values (auth.uid(), board_owner_user_id, target_board_id)
    on conflict (requester_user_id, owner_user_id) do nothing;
  end if;

  return pending_request;
end;
$$;

create or replace function public.approve_device_view_request(p_request_id uuid)
returns public.device_share_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  requested_access public.device_share_requests;
  target_board_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  select *
  into requested_access
  from public.device_share_requests requests
  where requests.id = p_request_id
  for update;

  if not found then
    raise exception 'Share request not found.';
  end if;

  if not public.is_device_owner(requested_access.device_id) then
    raise exception 'Only the owner can approve this request.';
  end if;

  if requested_access.status <> 'pending' then
    raise exception 'Only pending share requests can be approved.';
  end if;

  if public.community_blocked_between(auth.uid(), requested_access.requester_user_id) then
    raise exception 'Share request not found.';
  end if;

  select devices.board_id
  into target_board_id
  from public.devices devices
  where devices.id = requested_access.device_id;

  update public.device_share_requests requests
  set
    status = 'approved',
    approved_by_user_id = auth.uid(),
    responded_at = now()
  where requests.id = requested_access.id
  returning * into requested_access;

  if target_board_id is not null then
    -- The follow is the grant; the projection writes the viewer row
    -- (approved, approved_by = owner, approved_at = now()), as before.
    perform public.community_lock_devices(
      array(select devices.id from public.devices devices where devices.board_id = target_board_id)
    );

    -- Third review: a requester who already follows this board through the
    -- community becomes a share-code follower, as the owner just approved
    -- through the share code. Confirmation review: their own flash choice
    -- is kept (a new share-code follow still starts with flashes on).
    insert into public.board_follows (follower_user_id, board_id, source, flash_enabled)
    values (requested_access.requester_user_id, target_board_id, 'legacy', true)
    on conflict (follower_user_id, board_id) do update
    set source = 'legacy'
    where board_follows.source = 'community';

    -- Already following (a stale viewer row was revoked by hand): project
    -- again so the viewer row comes back.
    perform public.sync_board_grants(requested_access.device_id);

    delete from public.follow_requests requests
    where requests.requester_user_id = requested_access.requester_user_id
      and requests.owner_user_id = auth.uid()
      and requests.legacy_board_id = target_board_id;
  else
    -- A device without a board (never seen since boards exist): the old
    -- behaviour.
    insert into public.device_memberships (
      device_id, user_id, role, status, approved_by_user_id, approved_at
    )
    values (
      requested_access.device_id, requested_access.requester_user_id, 'viewer', 'approved', auth.uid(), now()
    )
    on conflict (device_id, user_id) do update
    set role = 'viewer', status = 'approved', approved_by_user_id = auth.uid(), approved_at = now();
  end if;

  return requested_access;
end;
$$;

create or replace function public.reject_device_view_request(p_request_id uuid)
returns public.device_share_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  requested_access public.device_share_requests;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  select *
  into requested_access
  from public.device_share_requests requests
  where requests.id = p_request_id
  for update;

  if not found then
    raise exception 'Share request not found.';
  end if;

  if not public.is_device_owner(requested_access.device_id) then
    raise exception 'Only the owner can reject this request.';
  end if;

  if requested_access.status <> 'pending' then
    raise exception 'Only pending share requests can be rejected.';
  end if;

  update public.device_share_requests requests
  set
    status = 'rejected',
    approved_by_user_id = auth.uid(),
    responded_at = now()
  where requests.id = requested_access.id
  returning * into requested_access;

  delete from public.follow_requests requests
  using public.devices devices
  where devices.id = requested_access.device_id
    and requests.requester_user_id = requested_access.requester_user_id
    and requests.owner_user_id = auth.uid()
    and requests.legacy_board_id = devices.board_id;

  return requested_access;
end;
$$;

create or replace function public.revoke_device_viewer_membership(
  p_device_id uuid,
  p_membership_id uuid
)
returns public.device_memberships
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer_membership public.device_memberships;
  target_board_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  select *
  into viewer_membership
  from public.device_memberships memberships
  where memberships.id = p_membership_id
    and memberships.device_id = p_device_id
  for update;

  if not found then
    raise exception 'Viewer membership not found.';
  end if;

  if not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can remove viewer access.';
  end if;

  if viewer_membership.role <> 'viewer' then
    raise exception 'Only viewer memberships can be revoked.';
  end if;

  if viewer_membership.status <> 'approved' then
    raise exception 'Only approved viewers can be revoked.';
  end if;

  select devices.board_id into target_board_id
  from public.devices devices
  where devices.id = p_device_id;

  if target_board_id is not null then
    delete from public.board_follows follows
    where follows.follower_user_id = viewer_membership.user_id
      and follows.board_id = target_board_id;
  end if;

  -- The projection has revoked the row; a row with no follow behind it is
  -- revoked here, as before.
  update public.device_memberships memberships
  set status = 'revoked'
  where memberships.id = viewer_membership.id
    and memberships.status = 'approved';

  select * into viewer_membership
  from public.device_memberships memberships
  where memberships.id = p_membership_id;

  return viewer_membership;
end;
$$;

create or replace function public.leave_shared_board(
  p_device_id uuid,
  p_membership_id uuid
)
returns public.device_memberships
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer_membership public.device_memberships;
  target_board_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  select *
  into viewer_membership
  from public.device_memberships memberships
  where memberships.id = p_membership_id
    and memberships.device_id = p_device_id
  for update;

  -- Third review: a community follow ends with unfollow_person.
  if not found or viewer_membership.via_community then
    raise exception 'Shared board membership not found.';
  end if;

  if viewer_membership.user_id <> auth.uid() then
    raise exception 'You can only remove shared boards from your own account.';
  end if;

  if viewer_membership.role <> 'viewer' then
    raise exception 'Only viewer memberships can leave shared boards.';
  end if;

  if viewer_membership.status <> 'approved' then
    raise exception 'Only approved shared boards can be removed.';
  end if;

  select devices.board_id into target_board_id
  from public.devices devices
  where devices.id = p_device_id;

  if target_board_id is not null then
    delete from public.board_follows follows
    where follows.follower_user_id = auth.uid()
      and follows.board_id = target_board_id;
  end if;

  update public.device_memberships memberships
  set status = 'revoked'
  where memberships.id = viewer_membership.id
    and memberships.status = 'approved';

  select * into viewer_membership
  from public.device_memberships memberships
  where memberships.id = p_membership_id;

  return viewer_membership;
end;
$$;

-- Bodies from 20260308131500 and 20260412112000; columns unchanged.
create or replace function public.list_device_viewers(p_device_id uuid)
returns table (
  membership_id uuid,
  user_id uuid,
  display_name text,
  avatar_url text,
  approved_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    memberships.id as membership_id,
    memberships.user_id,
    profiles.display_name,
    case
      when public.community_viewer_is_legacy(memberships.device_id, memberships.user_id) then profiles.avatar_url
      else public.community_avatar_url(profiles.user_id, profiles.avatar_url)
    end as avatar_url,
    memberships.approved_at
  from public.device_memberships memberships
  join public.profiles profiles
    on profiles.user_id = memberships.user_id
  where memberships.device_id = p_device_id
    and memberships.role = 'viewer'
    and memberships.status = 'approved'
    and public.is_device_owner(p_device_id)
  order by profiles.display_name asc;
$$;

create or replace function public.list_shared_board_owners(p_device_ids uuid[])
returns table (
  device_id uuid,
  owner_user_id uuid,
  owner_display_name text,
  owner_avatar_url text
)
language sql
stable
security definer
set search_path = public
as $$
  select
    memberships.device_id,
    memberships.user_id as owner_user_id,
    coalesce(profiles.display_name, 'AddOne User') as owner_display_name,
    case
      when memberships.user_id = auth.uid()
        or public.community_viewer_is_legacy(memberships.device_id, auth.uid()) then profiles.avatar_url
      else public.community_avatar_url(profiles.user_id, profiles.avatar_url)
    end as owner_avatar_url
  from public.device_memberships memberships
  left join public.profiles profiles
    on profiles.user_id = memberships.user_id
  where memberships.device_id = any (coalesce(p_device_ids, array[]::uuid[]))
    and memberships.role = 'owner'
    and memberships.status = 'approved'
    and public.is_device_member(
      memberships.device_id,
      array['viewer', 'owner']::public.device_membership_role[],
      array['approved']::public.device_membership_status[]
    );
$$;

revoke all on function public.list_device_viewers(uuid) from public, anon;
revoke all on function public.list_shared_board_owners(uuid[]) from public, anon;
grant execute on function public.list_device_viewers(uuid) to authenticated;
grant execute on function public.list_shared_board_owners(uuid[]) to authenticated;

revoke all on function public.request_device_view_access(text) from public, anon;
revoke all on function public.approve_device_view_request(uuid) from public, anon;
revoke all on function public.reject_device_view_request(uuid) from public, anon;
revoke all on function public.revoke_device_viewer_membership(uuid, uuid) from public, anon;
revoke all on function public.leave_shared_board(uuid, uuid) from public, anon;
grant execute on function public.request_device_view_access(text) to authenticated;
grant execute on function public.approve_device_view_request(uuid) to authenticated;
grant execute on function public.reject_device_view_request(uuid) to authenticated;
grant execute on function public.revoke_device_viewer_membership(uuid, uuid) to authenticated;
grant execute on function public.leave_shared_board(uuid, uuid) to authenticated;

-- Bodies from 20260325232000 and 20260325003000 (signatures, answers and
-- errors unchanged). Third review: a community follow's viewer row
-- (via_community) is refused like a missing one; community follows change
-- flashes with set_follow_flash.
create or replace function public.set_shared_board_celebration_preferences(
  p_device_id uuid,
  p_membership_id uuid,
  p_enabled boolean default null,
  p_transition text default null,
  p_transition_speed text default null,
  p_dwell_seconds integer default null
)
returns public.device_memberships
language plpgsql
security definer
set search_path = public
as $$
declare
  next_transition text := nullif(trim(coalesce(p_transition, '')), '');
  next_transition_speed text := nullif(trim(coalesce(p_transition_speed, '')), '');
  next_dwell_seconds integer := p_dwell_seconds;
  viewer_membership public.device_memberships;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if next_transition is not null and next_transition not in (
    'column_wipe',
    'reverse_wipe',
    'center_split',
    'top_drop',
    'diagonal_wave',
    'constellation',
    'bottom_rise',
    'edge_close',
    'reverse_diagonal',
    'matrix_rain',
    'venetian',
    'pulse_ring',
    'laser_scan',
    'spiral_collapse',
    'glitch_overwrite',
    'comet_overwrite'
  ) then
    raise exception 'Unsupported celebration transition.';
  end if;

  if next_transition_speed is not null and next_transition_speed not in ('very_fast', 'fast', 'balanced', 'slow', 'even_slower') then
    raise exception 'Unsupported celebration speed.';
  end if;

  if next_dwell_seconds is not null and (next_dwell_seconds < 1 or next_dwell_seconds > 60) then
    raise exception 'Celebration dwell seconds must be between 1 and 60.';
  end if;

  select *
  into viewer_membership
  from public.device_memberships memberships
  where memberships.id = p_membership_id
    and memberships.device_id = p_device_id
  for update;

  if not found or viewer_membership.via_community then
    raise exception 'Shared board membership not found.';
  end if;

  if viewer_membership.user_id <> auth.uid() then
    raise exception 'You can only update your own shared-board preferences.';
  end if;

  if viewer_membership.role <> 'viewer' then
    raise exception 'Only viewer memberships can change celebration preferences.';
  end if;

  if viewer_membership.status <> 'approved' then
    raise exception 'Only approved shared boards can change celebration preferences.';
  end if;

  update public.device_memberships memberships
  set
    celebration_enabled = coalesce(p_enabled, memberships.celebration_enabled),
    celebration_transition = coalesce(next_transition, memberships.celebration_transition),
    celebration_transition_speed = coalesce(next_transition_speed, memberships.celebration_transition_speed),
    celebration_dwell_seconds = coalesce(next_dwell_seconds, memberships.celebration_dwell_seconds)
  where memberships.id = viewer_membership.id
  returning * into viewer_membership;

  return viewer_membership;
end;
$$;

create or replace function public.set_shared_board_celebration_enabled(
  p_device_id uuid,
  p_membership_id uuid,
  p_enabled boolean
)
returns public.device_memberships
language plpgsql
security definer
set search_path = public
as $$
declare
  viewer_membership public.device_memberships;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  select *
  into viewer_membership
  from public.device_memberships memberships
  where memberships.id = p_membership_id
    and memberships.device_id = p_device_id
  for update;

  if not found or viewer_membership.via_community then
    raise exception 'Shared board membership not found.';
  end if;

  if viewer_membership.user_id <> auth.uid() then
    raise exception 'You can only update your own shared-board preferences.';
  end if;

  if viewer_membership.role <> 'viewer' then
    raise exception 'Only viewer memberships can change celebration preferences.';
  end if;

  if viewer_membership.status <> 'approved' then
    raise exception 'Only approved shared boards can change celebration preferences.';
  end if;

  update public.device_memberships memberships
  set celebration_enabled = coalesce(p_enabled, true)
  where memberships.id = viewer_membership.id
  returning * into viewer_membership;

  return viewer_membership;
end;
$$;

revoke all on function public.set_shared_board_celebration_preferences(uuid, uuid, boolean, text, text, integer) from public;
grant execute on function public.set_shared_board_celebration_preferences(uuid, uuid, boolean, text, text, integer) to authenticated;
revoke all on function public.set_shared_board_celebration_enabled(uuid, uuid, boolean) from public;
grant execute on function public.set_shared_board_celebration_enabled(uuid, uuid, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Run the copy
-- ---------------------------------------------------------------------------

do $$
declare
  result jsonb;
begin
  result := public.community_bridge_legacy_relationships();
  raise notice 'Legacy bridge: %', result;
end;
$$;

commit;
