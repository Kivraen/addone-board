begin;

-- A cheer is for one board.
--
-- Somebody can have two boards: a cheer for one of them closed the button of
-- both, and played on both. Now the app says which board it is about. Without
-- one (app 2.5.0, a notification, "Cheer back") it is for the person, as before:
-- it plays on each of their boards that shows the day, and counts for all.
--
-- Way back: none needed, every app works with it. cheers = false stops cheers.

alter table public.cheers
  -- Empty: for the person.
  add column board_id uuid references public.boards (id) on delete cascade;
create index cheers_board_idx on public.cheers (board_id) where board_id is not null;
alter table public.cheers drop constraint cheers_from_user_id_to_user_id_for_day_key;
create unique index cheers_once_idx on public.cheers (from_user_id, to_user_id, for_day, board_id) nulls not distinct;

-- The same as before, for one board where p_board names it. The notifications
-- call the first three without it.
drop function public.followed_checked_in(uuid, uuid, timestamptz);
drop function public.followed_week_completed(uuid, uuid, timestamptz);
drop function public.followed_goal_day(uuid, uuid, date);
drop function public.open_cheer(uuid, uuid, timestamptz);
drop function public.cheer_people(uuid[], date[]);

create function public.followed_checked_in(p_follower uuid, p_person uuid, p_at timestamptz, p_board uuid default null)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select max(states.local_date)
  from public.device_memberships viewers
  join public.device_memberships owners
    on owners.device_id = viewers.device_id and owners.role = 'owner' and owners.status = 'approved' and owners.user_id = p_person
  join public.devices devices on devices.id = viewers.device_id
  join public.boards boards on boards.id = devices.board_id
  join public.device_day_states states
    on states.device_id = devices.id
    and states.history_era = boards.active_history_era
    and states.is_done
    and states.local_date = public.logical_local_date_for_timestamp(p_at, devices.timezone, devices.day_reset_time)
  where viewers.user_id = p_follower
    and viewers.role = 'viewer'
    and viewers.status = 'approved'
    and (p_board is null or devices.board_id = p_board)
    and not public.community_blocked_between(p_follower, p_person);
$$;

create function public.followed_week_completed(p_follower uuid, p_person uuid, p_at timestamptz, p_board uuid default null)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select max(weeks.start)
  from public.device_memberships viewers
  join public.device_memberships owners
    on owners.device_id = viewers.device_id and owners.role = 'owner' and owners.status = 'approved' and owners.user_id = p_person
  join public.devices devices on devices.id = viewers.device_id
  cross join lateral (
    select date_trunc('week', public.logical_local_date_for_timestamp(p_at, devices.timezone, devices.day_reset_time))::date - back as start
    from unnest(array[0, 7]) back
  ) weeks
  cross join lateral public.board_week(devices.id, weeks.start) week
  where viewers.user_id = p_follower
    and viewers.role = 'viewer'
    and viewers.status = 'approved'
    and (p_board is null or devices.board_id = p_board)
    and not public.community_blocked_between(p_follower, p_person)
    and week.goal > 0
    and week.days >= week.goal;
$$;

create function public.followed_goal_day(p_follower uuid, p_person uuid, p_week_start date, p_board uuid default null)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select min(reached.local_date)
  from public.device_memberships viewers
  join public.device_memberships owners
    on owners.device_id = viewers.device_id and owners.role = 'owner' and owners.status = 'approved' and owners.user_id = p_person
  join public.devices devices on devices.id = viewers.device_id
  join public.boards boards on boards.id = devices.board_id
  cross join lateral public.board_week(devices.id, p_week_start) week
  cross join lateral (
    select states.local_date, row_number() over (order by states.local_date) as nth
    from public.device_day_states states
    where states.device_id = devices.id
      and states.history_era = boards.active_history_era
      and states.is_done
      and states.local_date between p_week_start and p_week_start + 6
  ) reached
  where viewers.user_id = p_follower
    and viewers.role = 'viewer'
    and viewers.status = 'approved'
    and (p_board is null or devices.board_id = p_board)
    and not public.community_blocked_between(p_follower, p_person)
    and reached.nth = week.goal;
$$;

-- What there is to cheer: this week, once a person completed it, else their
-- check-in of today. Null: nothing, or I did. "Now" is on their board's clock.
-- For the person it is done once I cheered any of their boards.
create function public.open_cheer(p_from uuid, p_to uuid, p_at timestamptz, p_board uuid default null, out for_day date, out week_start date)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  week date := public.followed_week_completed(p_from, p_to, p_at, p_board);
begin
  -- The week before isn't cheered any more.
  if not exists (
    select 1
    from public.device_memberships viewers
    join public.device_memberships owners
      on owners.device_id = viewers.device_id and owners.role = 'owner' and owners.status = 'approved' and owners.user_id = p_to
    join public.devices devices on devices.id = viewers.device_id
    where viewers.user_id = p_from and viewers.role = 'viewer' and viewers.status = 'approved'
      and (p_board is null or devices.board_id = p_board)
      and date_trunc('week', public.logical_local_date_for_timestamp(p_at, devices.timezone, devices.day_reset_time))::date = week
  ) then
    week := null;
  end if;
  for_day := public.followed_checked_in(p_from, p_to, p_at, p_board);
  if not exists (
    select 1 from public.cheers cheers
    where cheers.from_user_id = p_from and cheers.to_user_id = p_to and cheers.week_start = week
      and (p_board is null or cheers.board_id is null or cheers.board_id = p_board)
  ) then
    week_start := week;
  end if;
  if week_start is not null and (for_day is null or for_day < week or for_day > week + 6) then
    for_day := public.followed_goal_day(p_from, p_to, week, p_board);
  end if;
  -- One light is cheered once.
  if exists (
    select 1 from public.cheers cheers
    where cheers.from_user_id = p_from and cheers.to_user_id = p_to and cheers.for_day = open_cheer.for_day
      and (p_board is null or cheers.board_id is null or cheers.board_id = p_board)
  ) then
    for_day := null;
  end if;
end;
$$;

-- Plays what waits for one board, when it may play now. The caller holds the
-- lock of the board's commands. Answers whether a cheer was sent.
create or replace function public.play_cheers(p_device_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  board public.devices;
  owner uuid;
  seen record;
  recipe text;
  anchor date;
  lights text;
  waiting uuid[];
  places integer[];
  friends integer[];
  kind text;
  sent uuid;
begin
  select devices.* into board from public.devices devices
  where devices.id = p_device_id
    and not devices.in_app
    and devices.flash_for_following
    and devices.last_seen_at >= now() - interval '2 minutes';
  if not found then
    return false;
  end if;
  select owners.user_id into owner from public.device_memberships owners
  where owners.device_id = board.id and owners.role = 'owner' and owners.status = 'approved';

  -- The board may take it a minute later, and it moves for some seconds: all of that before the night, too.
  if settings.flash_quiet_hours_enforced and board.flash_quiet_hours and exists (
    select 1
    from unnest(array[now(), now() + interval '75 seconds']) moment
    cross join lateral (select public.wall_clock(moment, board.timezone)::time as clock) wall
    where case
      when settings.flash_quiet_start <= settings.flash_quiet_end then wall.clock >= settings.flash_quiet_start and wall.clock < settings.flash_quiet_end
      else wall.clock >= settings.flash_quiet_start or wall.clock < settings.flash_quiet_end
    end
  ) then
    return false;
  end if;
  if exists (
    select 1 from public.device_commands commands
    where commands.device_id = board.id and commands.kind = 'apply_board_art'
      and commands.request_key like 'cheer:%' and commands.requested_at > now() - interval '1 hour'
  ) then
    return false;
  end if;

  -- What the board draws now, and whether it can play pictures. After a reset it counts its revisions from the start
  -- again, and rows from before it stay a while: only its own days count, as in community_board_card_rows.
  select snapshots.day_log, snapshots.week_targets, snapshots.settings into seen
  from public.device_runtime_snapshots snapshots
  left join public.boards boards on boards.id = board.board_id
  where snapshots.device_id = board.id
    and greatest(snapshots.created_at, coalesce(snapshots.generated_at, snapshots.created_at))
        >= coalesce(greatest(board.last_factory_reset_at, boards.history_era_started_at, board.carries_board_since), '-infinity'::timestamptz)
    and board.recovery_state is distinct from 'recovering'
    and snapshots.revision > coalesce(board.took_over_at_revision, -1)
  order by snapshots.revision desc, snapshots.created_at desc
  limit 1;
  if not found or seen.day_log is null or coalesce(seen.settings ->> 'art_caps', '') !~ '^[1-9][0-9]{0,2}$' then
    return false;
  end if;
  recipe := coalesce(seen.settings -> 'recipe' ->> 'id', board.recipe_id, 'weekly_goal');
  anchor := case when seen.settings ->> 'anchor_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then (seen.settings ->> 'anchor_date')::date end;
  lights := public.board_lights(recipe, anchor, seen.day_log, seen.week_targets);

  -- A week first: the plus lands in its light. Each friend is drawn once.
  select array_agg(landing.id),
    array_agg(landing.light order by landing.for_week desc, landing.created_at, landing.id) filter (where landing.nth = 1),
    array_agg(landing.color::integer order by landing.for_week desc, landing.created_at, landing.id) filter (where landing.nth = 1),
    case when count(distinct landing.from_user_id) > 4 then 'sparks' when bool_or(landing.for_week) then 'plus' else 'comet' end
  into waiting, places, friends, kind
  from (
    select cheers.*, row_number() over (partition by cheers.from_user_id order by cheers.for_week desc, cheers.created_at, cheers.id) as nth
    from (
      select cheers.id, cheers.from_user_id, cheers.created_at, cheers.color, cheers.week_start is not null as for_week,
        public.board_light_of_day(recipe, anchor, (seen.day_log ->> 'end')::date, cheers.for_day) as light
      from public.cheers cheers
      where cheers.to_user_id = owner and cheers.created_at > now() - interval '1 day'
        and (cheers.board_id is null or cheers.board_id = board.board_id)
        and not exists (select 1 from public.cheer_plays plays where plays.cheer_id = cheers.id and plays.device_id = board.id)
        -- Only the boards that this person follows.
        and exists (
          select 1 from public.device_memberships viewers
          where viewers.device_id = board.id and viewers.user_id = cheers.from_user_id and viewers.role = 'viewer' and viewers.status = 'approved'
        )
        and not public.community_blocked_between(cheers.from_user_id, owner)
        -- "Flash my board" turned off for this person.
        and not exists (
          select 1
          from public.device_memberships viewers
          join public.device_memberships senders
            on senders.device_id = viewers.device_id and senders.role = 'owner' and senders.status = 'approved' and senders.user_id = cheers.from_user_id
          where viewers.user_id = owner and viewers.role = 'viewer' and viewers.status = 'approved' and not viewers.celebration_enabled
        )
    ) cheers
    -- Only a light that is on: a day can be taken back, or be on their other board.
    where cheers.light is not null
      and substr(lights, cheers.light + 1, 1) = '1'
  ) landing;
  if waiting is null then
    return false;
  end if;

  begin
    insert into public.device_commands (device_id, kind, payload, requested_by_user_id, request_key)
    values (
      board.id,
      'apply_board_art',
      jsonb_build_object(
        'try', true,
        'show', 'piece',
        'piece', 'cheer',
        'data', public.cheer_piece(
          kind,
          lights,
          public.board_colors(board.palette_preset, board.palette_custom),
          places[1:4], friends[1:4]),
        'expires_at', to_char(timezone('UTC', now()) + interval '60 seconds', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
      ),
      null,
      'cheer:' || gen_random_uuid()::text
    )
    returning id into sent;
  exception when raise_exception then
    -- The board's queue is full: later.
    return false;
  end;
  insert into public.cheer_plays (cheer_id, device_id, command_id) select ids.id, board.id, sent from unnest(waiting) as ids(id);
  return true;
end;
$$;

-- Every few minutes: what a board couldn't play waits again, and boards whose
-- hour or night is over play. Null: cheers are off, and no message offers one.
create or replace function public.play_waiting_cheers()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  board uuid;
  played integer := 0;
begin
  if not (select settings.enabled and settings.cheers from public.notification_settings settings) then
    return null;
  end if;
  -- One run at a time.
  if not pg_try_advisory_xact_lock(hashtextextended('addone.waiting-cheers', 0)) then
    return 0;
  end if;

  delete from public.cheer_plays plays
  using public.cheers cheers, public.device_commands commands
  where cheers.id = plays.cheer_id and cheers.created_at > now() - interval '1 day'
    and commands.id = plays.command_id
    and (commands.status in ('failed', 'cancelled') or (commands.status <> 'applied' and commands.requested_at < now() - interval '2 minutes'));

  -- Only boards that could play now, and fifty at most: their commands wait until the end of this. A board that is
  -- busy, or one of too many, has its turn at the next run.
  for board in
    select devices.id
    from public.cheers cheers
    join public.device_memberships owners
      on owners.user_id = cheers.to_user_id and owners.role = 'owner' and owners.status = 'approved'
    join public.devices devices on devices.id = owners.device_id
    where cheers.created_at > now() - interval '1 day' and not devices.in_app
      and (cheers.board_id is null or cheers.board_id = devices.board_id)
      and devices.flash_for_following and devices.last_seen_at >= now() - interval '2 minutes'
      and not exists (
        select 1 from public.device_commands commands
        where commands.device_id = devices.id and commands.kind = 'apply_board_art'
          and commands.request_key like 'cheer:%' and commands.requested_at > now() - interval '1 hour'
      )
      and not exists (select 1 from public.cheer_plays plays where plays.cheer_id = cheers.id and plays.device_id = devices.id)
    group by devices.id
    order by random()
    limit 50
  loop
    if pg_try_advisory_xact_lock(hashtextextended('addone.device-commands.' || board::text, 0)) and public.play_cheers(board) then
      played := played + 1;
    end if;
  end loop;
  return played;
end;
$$;

-- Cheers people I follow. Answers who got one now. p_days, from a
-- notification: what it told of each of them, their day or the Monday of their
-- week. Something else that they did since isn't cheered by it. p_boards: which
-- board of each it is for, empty for the person.
create function public.cheer_people(p_user_ids uuid[], p_days date[] default null, p_boards uuid[] default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  person uuid;
  told_of date;
  only_board uuid;
  day date;
  week date;
  friend_color smallint;
  board uuid;
  sent uuid[] := '{}';
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;
  if coalesce(cardinality(p_user_ids), 0) > 20 then
    raise exception 'Too many people at once.';
  end if;
  if not (select settings.enabled and settings.cheers from public.notification_settings settings)
    or exists (select 1 from public.profiles profiles where profiles.user_id = me and profiles.community_status = 'suspended') then
    return jsonb_build_object('cheered', '[]'::jsonb);
  end if;
  if not public.community_take_action(me, 'cheer', 120, interval '1 hour') then
    raise exception 'rate_limited' using errcode = '54000';
  end if;

  for person, only_board, told_of in
    select ids.id, ids.board, min(ids.day)
    from unnest(p_user_ids, coalesce(p_days, '{}'), coalesce(p_boards, '{}')) as ids(id, day, board)
    where ids.id <> me
    group by ids.id, ids.board
    -- For the whole person last: then a board cheered in the same call closes it.
    order by ids.id, ids.board nulls last
  loop
    select open.for_day, open.week_start into day, week from public.open_cheer(me, person, now(), only_board) open;
    continue when day is null or (told_of is not null and told_of is distinct from day and told_of is distinct from week);
    -- One friend after the other, or two at once choose the same color. In the order of the people, so that nobody
    -- waits for each other.
    perform pg_advisory_xact_lock(hashtextextended('addone.cheers.' || person::text, 0));
    -- The first four friends each get a color of their own; after that the one with the fewest friends.
    insert into public.cheer_colors (user_id, friend_id, color)
    select person, me, colors.color
    from generate_series(0, 3) as colors(color)
    left join public.cheer_colors taken on taken.user_id = person and taken.color = colors.color
    group by colors.color
    order by count(taken.friend_id), colors.color
    limit 1
    on conflict do nothing;
    select colors.color into friend_color from public.cheer_colors colors where colors.user_id = person and colors.friend_id = me;
    insert into public.cheers (from_user_id, to_user_id, board_id, for_day, week_start, color) values (me, person, only_board, day, week, friend_color)
    on conflict do nothing;
    if found then
      sent := sent || person;
    end if;
  end loop;

  -- A board that is busy plays it at the next run of play_waiting_cheers.
  for board in
    select owners.device_id from public.device_memberships owners
    join public.devices devices on devices.id = owners.device_id and not devices.in_app
    where owners.user_id = any (sent) and owners.role = 'owner' and owners.status = 'approved'
  loop
    if pg_try_advisory_xact_lock(hashtextextended('addone.device-commands.' || board::text, 0)) then
      perform public.play_cheers(board);
    end if;
  end loop;
  return jsonb_build_object('cheered', to_jsonb(sent));
end;
$$;

-- Who cheered me in the last 30 days, and whom I cheered in the last eight:
-- that is what the Cheer buttons need. Only the two people of a cheer see it.
create or replace function public.get_cheers()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with mine as (
    select cheers.* from public.cheers cheers
    where cheers.to_user_id = auth.uid() and cheers.created_at > now() - interval '30 days'
      and not public.community_blocked_between(cheers.from_user_id, cheers.to_user_id)
    order by cheers.created_at desc
    limit 100
  ), latest as (
    -- For "Cheer back": the last twenty people.
    select people.from_user_id, (public.open_cheer(auth.uid(), people.from_user_id, now())).for_day is not null as open
    from (select mine.from_user_id from mine group by 1 order by max(mine.created_at) desc limit 20) people
  )
  select jsonb_build_object(
    'available', (select settings.enabled and settings.cheers from public.notification_settings settings),
    'received', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', mine.id, 'user_id', mine.from_user_id,
        'name', coalesce(nullif(btrim(profiles.display_name), ''), 'Someone'),
        'handle', profiles.username,
        'avatar_url', public.community_avatar_url(profiles.user_id, profiles.avatar_url, true),
        'day', mine.for_day, 'week', mine.week_start is not null, 'color', mine.color, 'board_id', mine.board_id, 'seen', mine.seen, 'at', mine.created_at,
        'can_cheer', coalesce(latest.open, false)
      ) order by mine.created_at desc)
      from mine
      left join public.profiles profiles on profiles.user_id = mine.from_user_id
      left join latest on latest.from_user_id = mine.from_user_id
    ), '[]'::jsonb),
    'sent', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', cheers.to_user_id, 'board_id', cheers.board_id, 'day', cheers.for_day, 'week', cheers.week_start is not null))
      from public.cheers cheers
      where cheers.from_user_id = auth.uid() and cheers.created_at > now() - interval '8 days'
    ), '[]'::jsonb)
  );
$$;

revoke all on function
  public.followed_checked_in(uuid, uuid, timestamptz, uuid),
  public.followed_week_completed(uuid, uuid, timestamptz, uuid),
  public.followed_goal_day(uuid, uuid, date, uuid),
  public.open_cheer(uuid, uuid, timestamptz, uuid),
  public.cheer_people(uuid[], date[], uuid[])
from public, anon, authenticated;
-- Open while People is.
select public.apply_community_switch();

commit;
