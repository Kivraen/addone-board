begin;

-- C1, data model 6: what a signed-in person can find.
--
--   list_community_boards(before_activity, before_board_id)
--       Everyone: public boards only (provisional answer 7), of joined people
--       whose status is active, never across a block, newest activity first,
--       keyset paging on (boards.last_activity_at, boards.id) from the
--       partial index boards_public_activity_idx, so a page reads about one
--       page of index entries whatever the number of public boards
--       (security review finding 9); community_settings.everyone_page_size
--       (30) a page, everyone_pages_per_hour (200). Pass the last row's
--       last_activity_at and board_id to get the next page.
--   search_community(query)
--       Joined, active people by handle prefix or by name; never across a
--       block. Answers person fields and whether they have public and
--       by-request boards; never a habit, grid or activity. search_per_hour
--       (120).
--   get_community_person(handle)
--       For a link: the person, their public boards with the grid, whether
--       they have a by-request board. A by-request board shows nothing else.
--       A hidden person is still reachable by link (hiding is for Everyone and
--       search); a suspended, not joined or blocked one answers no row.
--       Counted with search.
--
-- Board data for a public board comes from the newest runtime snapshot of
-- the device carrying it, taken after the board's last reset or new habit
-- (the same truth boundary the snapshot policy uses). Device ids, hardware
-- ids, time zones and device settings are never returned (security review
-- finding 1); the palette is the board's look, as on the board itself.
-- A rate-limited call raises 'rate_limited' (SQLSTATE 54000) and records
-- nothing.

create or replace function public.community_public_board_rows(p_board_ids uuid[])
returns table (
  board_id uuid,
  owner_user_id uuid,
  habit_name text,
  weekly_target integer,
  palette_preset text,
  palette_custom jsonb,
  board_days jsonb,
  current_week_start date,
  today_row integer,
  last_activity_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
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
    boards.last_activity_at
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
    select snapshots.board_days, snapshots.current_week_start, snapshots.today_row
    from public.device_runtime_snapshots snapshots
    where snapshots.device_id = carrier.id
      and greatest(snapshots.created_at, coalesce(snapshots.generated_at, snapshots.created_at))
          >= coalesce(greatest(carrier.last_factory_reset_at, boards.history_era_started_at), '-infinity'::timestamptz)
    order by snapshots.revision desc, snapshots.created_at desc
    limit 1
  ) snapshot on true
  where boards.id = any(coalesce(p_board_ids, '{}'::uuid[]))
    and boards.visibility = 'public'
    and boards.archived_at is null;
$$;

revoke all on function public.community_public_board_rows(uuid[]) from public, anon, authenticated;

-- Who may appear in a listing for p_viewer.
create or replace function public.community_person_listable(p_viewer uuid, p_person uuid, p_allow_hidden boolean)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles profiles
    where profiles.user_id = p_person
      and profiles.community_joined_at is not null
      and profiles.username is not null
      and (
        profiles.community_status = 'active'
        or (p_allow_hidden and profiles.community_status = 'hidden')
      )
  )
  and not public.community_blocked_between(p_viewer, p_person);
$$;

revoke all on function public.community_person_listable(uuid, uuid, boolean) from public, anon, authenticated;

create or replace function public.list_community_boards(
  p_before_activity timestamptz default null,
  p_before_board_id uuid default null
)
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
  is_following boolean
)
language plpgsql
security definer
set search_path = public
as $$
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
    )
  from public.community_public_board_rows(array(select page.id from page)) rows
  join public.profiles profiles
    on profiles.user_id = rows.owner_user_id
  order by rows.last_activity_at desc, rows.board_id desc;
end;
$$;

revoke all on function public.list_community_boards(timestamptz, uuid) from public, anon;
grant execute on function public.list_community_boards(timestamptz, uuid) to authenticated;

create or replace function public.search_community(p_query text)
returns table (
  user_id uuid,
  handle text,
  display_name text,
  avatar_url text,
  has_public_boards boolean,
  has_request_boards boolean,
  relation text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  me uuid := auth.uid();
  cleaned text := lower(btrim(regexp_replace(coalesce(p_query, ''), '^\s*@', '')));
  pattern text;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  -- Second review, original 4: an expired automatic hide lifts here too.
  perform public.lift_expired_community_hides();

  if char_length(cleaned) < 2 or char_length(cleaned) > 40 then
    return;
  end if;

  if not public.community_take_action(me, 'search', settings.search_per_hour, interval '1 hour') then
    raise exception 'rate_limited' using errcode = '54000';
  end if;

  -- The query is data: LIKE wildcards in it are escaped, never interpreted.
  pattern := replace(replace(replace(cleaned, '\', '\\'), '%', '\%'), '_', '\_');

  return query
  select
    profiles.user_id,
    profiles.username,
    profiles.display_name,
    public.community_avatar_url(profiles.user_id, profiles.avatar_url, true),
    exists (select 1 from public.community_owner_boards(profiles.user_id, array['public']::public.board_visibility[])),
    exists (select 1 from public.community_owner_boards(profiles.user_id, array['by_request']::public.board_visibility[])),
    case
      when exists (
        select 1 from public.board_follows follows
        join public.boards boards on boards.id = follows.board_id
        where follows.follower_user_id = me and boards.owner_user_id = profiles.user_id
      ) then 'following'
      when exists (
        select 1 from public.follow_requests requests
        where requests.requester_user_id = me and requests.owner_user_id = profiles.user_id
      ) then 'requested'
      else 'none'
    end
  from public.profiles profiles
  where profiles.community_joined_at is not null
    and profiles.community_status = 'active'
    and profiles.username is not null
    and (
      lower(profiles.username) like pattern || '%'
      or lower(profiles.display_name) like '%' || pattern || '%'
    )
    and not public.community_blocked_between(me, profiles.user_id)
  order by
    (lower(profiles.username) = cleaned) desc,
    (lower(profiles.username) like pattern || '%') desc,
    profiles.username
  limit settings.search_page_size;
end;
$$;

revoke all on function public.search_community(text) from public, anon;
grant execute on function public.search_community(text) to authenticated;

create or replace function public.get_community_person(p_handle text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
$$;

revoke all on function public.get_community_person(text) from public, anon;
grant execute on function public.get_community_person(text) to authenticated;

commit;
