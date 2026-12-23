-- Board modes, follow-ups part 5: community reads can draw a Simple board.
--
-- community_public_board_rows (service role), list_community_boards
-- (authenticated) and get_community_person (authenticated), on top of their
-- C1 definitions, add three things per board: recipe_id (the board's
-- confirmed recipe, weekly_goal for old firmware), day_log (from the same
-- snapshot as board_days, null for old firmware) and anchor_date (the
-- board's own, from that snapshot's settings). Nothing else of the snapshot
-- settings, no device id, time zone or other setting. Filters, rate limits,
-- paging and grants unchanged. list_following and search_community return no
-- grids and are unchanged.
--
-- The two table functions change their row type, so they are dropped and
-- recreated (no overloads), with the grants they had.
--
-- Community second review, N2: a community follower reads a followed board
-- only here, through list_following_boards() (below), never through the
-- direct path (see 20261215103000, via_community). The board card rows come
-- from community_board_card_rows (any visibility, the caller decides who may
-- see which board); community_public_board_rows is that, public boards only.
-- last_activity_at is the UTC hour, rounded down, of the board's newest
-- snapshot by server time (20261215102000).

begin;

drop function if exists public.list_community_boards(timestamptz, uuid);
drop function if exists public.community_public_board_rows(uuid[]);
drop function if exists public.community_board_card_rows(uuid[]);

create function public.community_board_card_rows(p_board_ids uuid[])
 RETURNS TABLE(board_id uuid, owner_user_id uuid, habit_name text, weekly_target integer, palette_preset text, palette_custom jsonb, board_days jsonb, current_week_start date, today_row integer, last_activity_at timestamp with time zone, recipe_id text, day_log jsonb, anchor_date date)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select
    boards.id,
    boards.owner_user_id,
    coalesce(eras.habit_name, carrier.name),
    coalesce(eras.weekly_target, carrier.weekly_target)::integer,
    carrier.palette_preset,
    coalesce(carrier.palette_custom, '{}'::jsonb),
    snapshot.board_days,
    snapshot.current_week_start,
    snapshot.today_row,
    boards.last_activity_at,
    -- Board modes: what the board draws (its confirmed recipe, its day log
    -- and its anchor), nothing else of its settings.
    coalesce(carrier.recipe_id, 'weekly_goal'),
    snapshot.day_log,
    case
      when (snapshot.settings ->> 'anchor_date') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then (snapshot.settings ->> 'anchor_date')::date
    end
  from public.boards boards
  join lateral (
    select devices.*
    from public.devices devices
    where devices.board_id = boards.id
    order by coalesce(devices.last_snapshot_at, devices.last_seen_at) desc nulls last, devices.id
    limit 1
  ) carrier on true
  left join public.board_habit_eras eras
    on eras.board_id = boards.id
   and eras.history_era = coalesce(boards.active_history_era, 1)
  left join lateral (
    select snapshots.board_days, snapshots.current_week_start, snapshots.today_row, snapshots.day_log, snapshots.settings
    from public.device_runtime_snapshots snapshots
    where snapshots.device_id = carrier.id
      and greatest(snapshots.created_at, coalesce(snapshots.generated_at, snapshots.created_at))
          >= coalesce(greatest(carrier.last_factory_reset_at, boards.history_era_started_at), '-infinity'::timestamptz)
    order by snapshots.revision desc, snapshots.created_at desc
    limit 1
  ) snapshot on true
  where boards.id = any(coalesce(p_board_ids, '{}'::uuid[]))
    and boards.archived_at is null;
$function$;

create function public.community_public_board_rows(p_board_ids uuid[])
 RETURNS TABLE(board_id uuid, owner_user_id uuid, habit_name text, weekly_target integer, palette_preset text, palette_custom jsonb, board_days jsonb, current_week_start date, today_row integer, last_activity_at timestamp with time zone, recipe_id text, day_log jsonb, anchor_date date)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select rows.*
  from public.community_board_card_rows(p_board_ids) rows
  join public.boards boards
    on boards.id = rows.board_id
  where boards.visibility = 'public';
$function$;

create function public.list_community_boards(p_before_activity timestamp with time zone DEFAULT NULL::timestamp with time zone, p_before_board_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(board_id uuid, owner_user_id uuid, handle text, display_name text, avatar_url text, habit_name text, weekly_target integer, palette_preset text, palette_custom jsonb, board_days jsonb, current_week_start date, today_row integer, last_activity_at timestamp with time zone, is_following boolean, recipe_id text, day_log jsonb, anchor_date date)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  settings public.community_settings := public.community_current_settings();
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  -- Second review, original 4: an expired automatic hide lifts here too.
  perform public.lift_expired_community_hides();

  if not public.community_take_action(me, 'everyone_page', settings.everyone_pages_per_hour, interval '1 hour') then
    raise exception 'rate_limited' using errcode = '54000';
  end if;

  return query
  with page as (
    select boards.id, boards.owner_user_id, boards.last_activity_at
    from public.boards boards
    join public.profiles owners_profiles
      on owners_profiles.user_id = boards.owner_user_id
    where boards.visibility = 'public'
      and boards.archived_at is null
      -- Keyset on the index; a null cursor starts at the newest.
      and (boards.last_activity_at, boards.id) < (
        coalesce(p_before_activity, 'infinity'::timestamptz),
        coalesce(p_before_board_id, '00000000-0000-0000-0000-000000000000'::uuid)
      )
      and owners_profiles.community_joined_at is not null
      and owners_profiles.community_status = 'active'
      and owners_profiles.username is not null
      and not public.community_blocked_between(me, boards.owner_user_id)
      and exists (
        select 1
        from public.devices devices
        join public.device_memberships owners
          on owners.device_id = devices.id
         and owners.role = 'owner'
         and owners.status = 'approved'
         and owners.user_id = boards.owner_user_id
        where devices.board_id = boards.id
      )
    order by boards.last_activity_at desc, boards.id desc
    limit settings.everyone_page_size
  )
  select
    rows.board_id,
    rows.owner_user_id,
    profiles.username,
    profiles.display_name,
    public.community_avatar_url(profiles.user_id, profiles.avatar_url, true),
    rows.habit_name,
    rows.weekly_target,
    rows.palette_preset,
    rows.palette_custom,
    rows.board_days,
    rows.current_week_start,
    rows.today_row,
    rows.last_activity_at,
    exists (
      select 1 from public.board_follows follows
      where follows.follower_user_id = me and follows.board_id = rows.board_id
    ),
    rows.recipe_id,
    rows.day_log,
    rows.anchor_date
  from public.community_public_board_rows(array(select page.id from page)) rows
  join public.profiles profiles
    on profiles.user_id = rows.owner_user_id
  order by rows.last_activity_at desc, rows.board_id desc;
end;
$function$;

create or replace function public.get_community_person(p_handle text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  settings public.community_settings := public.community_current_settings();
  me uuid := auth.uid();
  normalized text := public.community_normalize_handle(p_handle);
  person public.profiles;
  boards_json jsonb;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  -- Second review, original 4: an expired automatic hide lifts here too.
  perform public.lift_expired_community_hides();

  if not public.community_take_action(me, 'search', settings.search_per_hour, interval '1 hour') then
    raise exception 'rate_limited' using errcode = '54000';
  end if;

  select * into person
  from public.profiles profiles
  where normalized is not null
    and lower(profiles.username) = normalized;

  if person.user_id is null or not public.community_person_listable(me, person.user_id, true) then
    return null;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'board_id', rows.board_id,
    'habit_name', rows.habit_name,
    'weekly_target', rows.weekly_target,
    'palette_preset', rows.palette_preset,
    'palette_custom', rows.palette_custom,
    'board_days', rows.board_days,
    'current_week_start', rows.current_week_start,
    'today_row', rows.today_row,
    'last_activity_at', rows.last_activity_at,
    'recipe_id', rows.recipe_id,
    'day_log', rows.day_log,
    'anchor_date', rows.anchor_date,
    'is_following', exists (
      select 1 from public.board_follows follows
      where follows.follower_user_id = me and follows.board_id = rows.board_id
    )
  ) order by rows.last_activity_at desc), '[]'::jsonb)
  into boards_json
  from public.community_public_board_rows(
    array(select owned.id from public.community_owner_boards(person.user_id, array['public']::public.board_visibility[]) as owned(id))
  ) rows;

  return jsonb_build_object(
    'user_id', person.user_id,
    'handle', person.username,
    'display_name', person.display_name,
    'avatar_url', public.community_avatar_url(person.user_id, person.avatar_url, true),
    'public_boards', boards_json,
    'has_request_boards', exists (
      select 1 from public.community_owner_boards(person.user_id, array['by_request']::public.board_visibility[])
    ),
    'relation', case
      when person.user_id = me then 'self'
      when exists (
        select 1 from public.board_follows follows
        join public.boards boards on boards.id = follows.board_id
        where follows.follower_user_id = me and boards.owner_user_id = person.user_id
      ) then 'following'
      when exists (
        select 1 from public.follow_requests requests
        where requests.requester_user_id = me and requests.owner_user_id = person.user_id
      ) then 'requested'
      else 'none'
    end
  );
end;
$function$;

revoke all on function public.community_board_card_rows(uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.community_public_board_rows(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.community_public_board_rows(uuid[]) to service_role;

-- N2: the boards the caller follows through the community, as cards. Only
-- follows whose grant is in effect (the projection wrote the approved
-- community viewer row: not blocked either way, not suspended, the board's
-- device has an approved owner), any visibility (a by-request board the
-- owner approved, a board made private that kept its followers). Per board:
-- the lights by date (board_days of the newest snapshot after the board's
-- last reset or new habit, its current_week_start and today_row, and
-- day_log), habit name, palette, recipe_id and anchor_date, the weekly goal
-- number, the hour of last activity, the owner's handle, display name and
-- filtered avatar, and the caller's own flash settings and follow time.
-- No device id, time zone, firmware, presence time, setting or check-in
-- time. Share-code (legacy) follows are not here: they keep the shared-board
-- read of app v1.0.2. Counted against following_board_reads_per_hour (360);
-- past it raises rate_limited (54000) and records nothing.
create or replace function public.list_following_boards()
returns table (
  board_id uuid,
  owner_user_id uuid,
  handle text,
  display_name text,
  avatar_url text,
  habit_name text,
  weekly_target integer,
  palette_preset text,
  palette_custom jsonb,
  board_days jsonb,
  current_week_start date,
  today_row integer,
  last_activity_at timestamptz,
  recipe_id text,
  day_log jsonb,
  anchor_date date,
  flash_enabled boolean,
  flash_transition text,
  flash_transition_speed text,
  flash_dwell_seconds integer,
  since timestamptz
)
language plpgsql
security definer
set search_path = public
as $function$
declare
  settings public.community_settings := public.community_current_settings();
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  if not public.community_take_action(me, 'following_boards', settings.following_board_reads_per_hour, interval '1 hour') then
    raise exception 'rate_limited' using errcode = '54000';
  end if;

  return query
  with granted as (
    select
      follows.board_id,
      follows.flash_enabled,
      follows.flash_transition,
      follows.flash_transition_speed,
      follows.flash_dwell_seconds,
      follows.created_at
    from public.board_follows follows
    where follows.follower_user_id = me
      and follows.source = 'community'
      and exists (
        select 1
        from public.devices devices
        join public.device_memberships viewers
          on viewers.device_id = devices.id
         and viewers.user_id = me
         and viewers.role = 'viewer'
         and viewers.status = 'approved'
         and viewers.via_community
        where devices.board_id = follows.board_id
      )
  )
  select
    rows.board_id,
    rows.owner_user_id,
    profiles.username,
    coalesce(profiles.display_name, 'AddOne User'),
    public.community_avatar_url(profiles.user_id, profiles.avatar_url),
    rows.habit_name,
    rows.weekly_target,
    rows.palette_preset,
    rows.palette_custom,
    rows.board_days,
    rows.current_week_start,
    rows.today_row,
    rows.last_activity_at,
    rows.recipe_id,
    rows.day_log,
    rows.anchor_date,
    granted.flash_enabled,
    granted.flash_transition,
    granted.flash_transition_speed,
    granted.flash_dwell_seconds,
    granted.created_at
  from public.community_board_card_rows(array(select granted.board_id from granted)) rows
  join granted
    on granted.board_id = rows.board_id
  left join public.profiles profiles
    on profiles.user_id = rows.owner_user_id
  order by granted.created_at desc, rows.board_id;
end;
$function$;

revoke all on function public.list_following_boards() from public, anon, authenticated, service_role;
grant execute on function public.list_following_boards() to authenticated, service_role;
revoke all on function public.list_community_boards(timestamptz, uuid) from public, anon, authenticated, service_role;
grant execute on function public.list_community_boards(timestamptz, uuid) to authenticated, service_role;

commit;
