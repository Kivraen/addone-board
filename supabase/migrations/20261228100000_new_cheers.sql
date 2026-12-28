begin;

-- The new cheer. The rules are in Docs/AddOne_V1_Canonical_Spec.md, "Cheers".
--
-- A cheer is for one day of somebody I follow: today's check-in, or the week
-- they completed. Their board plays it for under three seconds, in the color
-- their friend has: a comet flies into the light of that day; for a week four
-- lights build the AddOne plus; from more than four friends at once sparks fly
-- in from everywhere. A board plays at most once an hour, by day, for everybody
-- who cheered since: more friends bring more colors, not more time.
--
-- The board needs nothing new: from firmware 2.2.0 on it plays a cheer as a
-- try-out of a piece of art (apply_board_art with "try"), which stops art that
-- is on, keeps nothing and lets the art go on. The piece holds the board as it
-- is, so it is drawn from what the board reported last.
--
-- Off until notification_settings.cheers is set. App 2.3.0 calls send_cheers,
-- which goes away here together with light_cheer: nobody may call it since
-- 20261227130000.

alter table public.notification_settings add column cheers boolean not null default false;

-- The color a friend has for one person: 0 to 3. It stays theirs.
create table public.cheer_colors (
  user_id uuid not null references auth.users (id) on delete cascade,
  friend_id uuid not null references auth.users (id) on delete cascade,
  color smallint not null check (color between 0 and 3),
  primary key (user_id, friend_id)
);
create index cheer_colors_friend_idx on public.cheer_colors (friend_id);
alter table public.cheer_colors enable row level security;
revoke all on table public.cheer_colors from public, anon, authenticated, service_role;

alter table public.cheers
  -- The week this cheer is for, when they completed one. Empty: only the day.
  add column week_start date,
  add column color smallint not null default 0 check (color between 0 and 3),
  add column seen boolean not null default false,
  alter column picture set default 'cheer',
  -- Whether a board played it is in cheer_plays.
  drop column lit;
-- Until now every cheer was for a week. Those are no news any more.
update public.cheers set week_start = date_trunc('week', for_day)::date, seen = true, told = true;

-- The boards that a cheer was sent to: somebody can have two.
create table public.cheer_plays (
  cheer_id uuid not null references public.cheers (id) on delete cascade,
  device_id uuid not null references public.devices (id) on delete cascade,
  -- No reference: old commands are deleted.
  command_id uuid not null,
  primary key (cheer_id, device_id)
);
create index cheer_plays_device_idx on public.cheer_plays (device_id);
alter table public.cheer_plays enable row level security;
revoke all on table public.cheer_plays from public, anon, authenticated, service_role;

create index cheers_recent_idx on public.cheers (created_at);
create index cheers_received_idx on public.cheers (to_user_id, created_at desc);

drop function public.send_cheers(uuid[]);
drop function public.light_cheer(uuid, uuid);

alter table public.community_actions drop constraint if exists community_actions_action_check;
alter table public.community_actions add constraint community_actions_action_check
  check (action in ('search', 'everyone_page', 'follow', 'report', 'handle', 'flash_setting', 'following_boards', 'follower_boards', 'app_habit_start', 'cheer'));

-- ---------------------------------------------------------------------------
-- The picture
-- ---------------------------------------------------------------------------

-- Where a day is on a board: row * 21 + column, or null. As firmware/src/board_layout.cpp.
create function public.board_light_of_day(p_recipe text, p_anchor date, p_today date, p_day date)
returns integer
language sql
immutable
set search_path = public
as $$
  select case when place.col between 0 and 20 then place.row * 21 + place.col end
  from (
    select
      case when p_recipe = 'simple' then
        case when p_day >= p_anchor then (p_today - p_anchor) / 8 - (p_day - p_anchor) / 8 end
      else (date_trunc('week', p_today)::date - date_trunc('week', p_day)::date) / 7 end as col,
      case when p_recipe = 'simple' then (p_day - p_anchor) % 8 else extract(isodow from p_day)::integer - 1 end as row
  ) place;
$$;

-- The lights of a board, 168 digits row by row: 0 dark, 1 a day, 2 a completed
-- week, 3 a missed one. tests/fixtures/board-layout/pictures.json holds the
-- same pictures for the board, the app and this.
create function public.board_lights(p_recipe text, p_anchor date, p_day_log jsonb, p_week_targets jsonb)
returns text
language sql
immutable
set search_path = public
as $$
  with log as (
    select (p_day_log ->> 'end')::date as today, decode(p_day_log ->> 'bits', 'hex') as bits
  ), days as (
    select log.today, log.today - back as day
    from log cross join generate_series(0, 167) back
    where get_byte(log.bits, back / 8) & (1 << (back % 8)) <> 0
  ), lit as (
    select public.board_light_of_day(p_recipe, p_anchor, days.today, days.day) as light, 1 as kind from days
    union all
    select 147 + weeks.col, case when weeks.count >= weeks.target then 2 else 3 end
    from (
      select col, (p_week_targets ->> col)::integer as target,
        (select count(*) from days where days.day between dates.monday and dates.monday + 6 and (p_anchor is null or days.day >= p_anchor)) as count,
        7 - least(7, greatest(0, coalesce(p_anchor - dates.monday, 0))) as judged
      from generate_series(0, 20) col
      cross join lateral (select date_trunc('week', log.today)::date - 7 * col as monday from log) dates
    ) weeks
    where p_recipe <> 'simple' and weeks.target > 0 and weeks.judged > 0
      and case when weeks.col = 0 then weeks.count >= weeks.target else weeks.judged >= weeks.target end
  )
  select string_agg(coalesce(lit.kind, 0)::text, '' order by light)
  from generate_series(0, 167) light
  left join lit using (light);
$$;

-- The colors of a board as firmware/src/board_renderer.cpp reads them: day, completed week, missed week.
create function public.board_colors(p_preset text, p_custom jsonb)
returns text[]
language sql
immutable
set search_path = public
as $$
  select array_agg(case when p_custom ->> names.name ~ '^#[0-9A-Fa-f]{6}$' then lower(substr(p_custom ->> names.name, 2)) else names.color end order by names.place)
  from (
    select place, name, color from unnest(
      array['dayOn', 'weekSuccess', 'weekFail'],
      case p_preset
        when 'amber' then array['3fbcff', 'ffffff', '000000']
        when 'ice' then array['eaf9ff', '38d6ff', '8201d1']
        when 'rose' then array['7dff00', '7dff00', 'ff0000']
        else array['ffffff', '4dff00', 'ff2d00']
      end
    ) with ordinality as entries (name, color, place)
  ) names;
$$;

-- One picture of a cheer: the number of the color of each of the 168 lights.
-- lib/cheer-picture.ts explains what is drawn and draws the same;
-- tests/fixtures/cheers/pieces.json holds both to it.
-- p_lights: where each cheer lands; p_friends: the color of each, 0 to 3. One to four.
create function public.cheer_picture(p_kind text, p_board text, p_lights integer[], p_friends integer[], p_picture integer)
returns integer[]
language plpgsql
immutable
set search_path = public
as $$
declare
  drawn integer[];
  -- The points to draw, in order: row, column, color.
  points double precision[] := '{}';
  home_row integer := p_lights[1] / 21;
  home_col integer := p_lights[1] % 21;
  friend_count integer := cardinality(p_friends);
  friend integer;
  fly integer;
  at integer;
  since integer;
  hit_row integer;
  hit_col integer;
  side integer;
  from_row double precision;
  from_col double precision;
  to_row double precision;
  to_col double precision;
  way double precision;
  near double precision;
  back double precision;
  away double precision;
  moved double precision;
  mid_row double precision;
  mid_col double precision;
  size integer;
  spark_row integer;
  spark_col integer;
  landed integer := -1;
  arms constant integer[] := array[[-2, 0, -5, 9], [0, 2, 3, 24], [2, 0, 10, 9], [0, -2, 3, -4]];
  beside constant integer[] := array[[1, 0], [-1, 0], [0, 1], [0, -1]];
begin
  if p_picture < 1 or p_picture > 29 then
    return array(select substr(p_board, light, 1)::integer from generate_series(1, 168) light order by light);
  end if;
  drawn := array(select case substr(p_board, light, 1) when '0' then 0 else substr(p_board, light, 1)::integer + 3 end from generate_series(1, 168) light order by light);

  if p_kind = 'comet' then
    fly := case when friend_count = 1 then 11 else 9 end;
    for number in 1..friend_count loop
      points := points || array[p_lights[number] / 21, p_lights[number] % 21, 1]::double precision[];
    end loop;
    for number in 0..friend_count - 1 loop
      at := p_picture - 1 - number * 4;
      exit when at < 0;
      friend := p_friends[number + 1];
      hit_row := p_lights[number + 1] / 21;
      hit_col := p_lights[number + 1] % 21;
      side := case when hit_col <= 10 then 1 else -1 end;
      from_row := case when number % 2 = 0 then 0 else 7 end;
      from_col := case when number >= 2 then hit_col + side * 14 when side > 0 then 21 else -1 end;
      since := at - fly;
      if since between 1 and 4 then
        points := points || array[hit_row - since, hit_col, 11 + friend, hit_row + since, hit_col, 11 + friend]::double precision[];
      end if;
      if since between 0 and 1 then
        for place in 1..4 loop
          points := points || array[hit_row + beside[place][1], hit_col + beside[place][2], 7 + friend]::double precision[];
        end loop;
      end if;
      for tail in reverse 12..0 loop
        way := (at - tail * 0.165::double precision) / fly;
        continue when way < 0 or way >= 1;
        near := way * (0.65::double precision + 0.35::double precision * way);
        points := points || array[from_row + (hit_row - from_row) * near ^ 1.7::double precision, from_col + (hit_col - from_col) * near,
          case when tail < 2 then 7 else 11 end + friend]::double precision[];
      end loop;
      if since >= 0 then
        points := points || array[hit_row, hit_col, 7 + friend]::double precision[];
      end if;
    end loop;

  elsif p_kind = 'plus' then
    back := least(1, greatest(0, (p_picture - 19) / 6::double precision));
    if back < 1 then
      away := back ^ 1.8::double precision;
      moved := (1 - (1 - least(1, (p_picture - 1) / 5::double precision)) * (1 - least(1, (p_picture - 1) / 5::double precision))) * (1 - away);
      mid_row := home_row + (3 - home_row) * moved;
      mid_col := home_col + (9 - home_col) * moved;
      for arm in 0..3 loop
        way := least(1, greatest(0, (p_picture - 3 - arm * 1.6::double precision) / 5));
        near := 1 - (1 - way) * (1 - way);
        continue when near <= 0;
        friend := p_friends[arm % friend_count + 1];
        to_row := mid_row + arms[arm + 1][1] * (1 - away);
        to_col := mid_col + arms[arm + 1][2] * (1 - away);
        from_row := arms[arm + 1][3];
        from_col := arms[arm + 1][4];
        if near < 1 then
          way := least(1, greatest(0, (p_picture - 4.2::double precision - arm * 1.6::double precision) / 5));
          way := 1 - (1 - way) * (1 - way);
          for part in 0..3 loop
            points := points || array[from_row + (to_row - from_row) * way + part / 2, from_col + (to_col - from_col) * way + part % 2, 11 + friend]::double precision[];
          end loop;
        end if;
        size := case when back > 0.7 then 1 else 2 end;
        for part in 0..size * size - 1 loop
          points := points || array[from_row + (to_row - from_row) * near + part / size, from_col + (to_col - from_col) * near + part % size, 7 + friend]::double precision[];
        end loop;
      end loop;
      size := case when p_picture > 2 and back < 0.7 then 2 else 1 end;
      for part in 0..size * size - 1 loop
        points := points || array[mid_row + part / size, mid_col + part % size, 15]::double precision[];
      end loop;
    else
      friend := p_friends[(p_picture - 25) % friend_count + 1];
      if p_picture < 28 then
        for place in 1..4 loop
          points := points || array[home_row + beside[place][1], home_col + beside[place][2], case when p_picture < 27 then 7 else 11 end + friend]::double precision[];
        end loop;
      end if;
      points := points || array[home_row, home_col, 7 + friend]::double precision[];
    end if;

  else
    for spark in 0..39 loop
      continue when p_picture < 1 + spark / 40::double precision * 9;
      spark_row := ((spark * 73 + 168) * (spark * 31 + 138)) % 1009 * 8 / 1009;
      spark_col := ((spark * 73 + 319) * (spark * 31 + 235)) % 1009 * 21 / 1009;
      if abs(spark_col - home_col) < 3 then
        spark_col := (spark_col + 10) % 21;
      end if;
      way := (p_picture - 10 - abs(spark_col - home_col) / 21::double precision * 5
        - ((spark * 73 + 470) * (spark * 31 + 332)) % 1009 / 1009::double precision * 1.5::double precision) / 7;
      if way >= 1 then
        landed := spark;
      elsif way <= 0 then
        points := points || array[spark_row, spark_col, case when p_picture < 2.2::double precision + spark / 40::double precision * 9 then 15 else 7 + spark % 4 end]::double precision[];
      else
        for tail in reverse 2..0 loop
          near := greatest(0, way - tail * 0.15::double precision) ^ 1.8::double precision;
          points := points || array[spark_row + (home_row - spark_row) * near ^ 0.8::double precision, spark_col + (home_col - spark_col) * near,
            case when tail > 0 then 11 else 7 end + spark % 4]::double precision[];
        end loop;
      end if;
    end loop;
    if p_picture between 23 and 26 then
      for place in 1..4 loop
        points := points || array[home_row + beside[place][1], home_col + beside[place][2], case when p_picture < 25 then 7 else 11 end + (p_picture + place - 1) % 4]::double precision[];
      end loop;
    end if;
    points := points || array[home_row, home_col, case when landed < 0 then 1 else 7 + landed % 4 end]::double precision[];
  end if;

  for number in 0..cardinality(points) / 3 - 1 loop
    hit_row := floor(points[number * 3 + 1] + 0.5);
    hit_col := floor(points[number * 3 + 2] + 0.5);
    if hit_row between 0 and 7 and hit_col between 0 and 20 then
      drawn[hit_row * 21 + hit_col + 1] := points[number * 3 + 3]::integer;
    end if;
  end loop;
  return drawn;
end;
$$;

-- A cheer as a piece of art: 32 pictures of 85 ms.
create function public.cheer_piece(p_kind text, p_board text, p_colors text[], p_lights integer[], p_friends integer[])
returns text
language sql
immutable
set search_path = public
as $$
  with colors as (
    -- 1 to 3 the board's own, 4 to 6 the same further back, 7 to 10 the friends', 11 to 14 their trails, 15 white.
    select string_agg(lpad(to_hex(get_byte(decode(entries.color, 'hex'), part) * entries.share / 256), 2, '0'), '' order by entries.place, part) as hex
    from (
      select 0 as place, '000000' as color, 256 as share
      union all select place, p_colors[place], 256 from generate_series(1, 3) place
      union all select place + 3, p_colors[place], 64 from generate_series(1, 3) place
      union all select place + 6, (array['ff3296', 'ff9632', 'c8ff32', '32ffc8'])[place], 256 from generate_series(1, 4) place
      union all select place + 10, (array['ff3296', 'ff9632', 'c8ff32', '32ffc8'])[place], 110 from generate_series(1, 4) place
      union all select 15, 'ffffff', 256
    ) entries
    cross join generate_series(0, 2) part
  ), lights as (
    select string_agg(to_hex(drawn.color), '' order by picture, drawn.light) as hex
    from generate_series(0, 31) picture
    cross join lateral unnest(public.cheer_picture(p_kind, p_board, p_lights, p_friends, picture)) with ordinality as drawn (color, light)
  )
  -- Format 1, 32 pictures, 85 ms, fading, eight seconds of rest: the board ends a try-out before they are over.
  select translate(encode(decode('0120550009' || colors.hex || lights.hex, 'hex'), 'base64'), E'+/=\n', '-_')
  from colors, lights;
$$;

-- ---------------------------------------------------------------------------
-- On the board
-- ---------------------------------------------------------------------------

-- Plays what waits for one board, when it may play now. The caller holds the
-- lock of the board's commands. Answers whether a cheer was sent.
create function public.play_cheers(p_device_id uuid)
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
create function public.play_waiting_cheers()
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

-- ---------------------------------------------------------------------------
-- The app
-- ---------------------------------------------------------------------------

-- What there is to cheer: this week, once a person completed it, else their
-- check-in of today. Null: nothing, or I did. "Now" is on their board's clock.
create function public.open_cheer(p_from uuid, p_to uuid, p_at timestamptz, out for_day date, out week_start date)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  week date := public.followed_week_completed(p_from, p_to, p_at);
begin
  -- The week before isn't cheered any more.
  if not exists (
    select 1
    from public.device_memberships viewers
    join public.device_memberships owners
      on owners.device_id = viewers.device_id and owners.role = 'owner' and owners.status = 'approved' and owners.user_id = p_to
    join public.devices devices on devices.id = viewers.device_id
    where viewers.user_id = p_from and viewers.role = 'viewer' and viewers.status = 'approved'
      and date_trunc('week', public.logical_local_date_for_timestamp(p_at, devices.timezone, devices.day_reset_time))::date = week
  ) then
    week := null;
  end if;
  for_day := public.followed_checked_in(p_from, p_to, p_at);
  if not exists (
    select 1 from public.cheers cheers
    where cheers.from_user_id = p_from and cheers.to_user_id = p_to and cheers.week_start = week
  ) then
    week_start := week;
  end if;
  if week_start is not null and (for_day is null or for_day < week or for_day > week + 6) then
    for_day := public.followed_goal_day(p_from, p_to, week);
  end if;
  -- One light is cheered once.
  if exists (
    select 1 from public.cheers cheers
    where cheers.from_user_id = p_from and cheers.to_user_id = p_to and cheers.for_day = open_cheer.for_day
  ) then
    for_day := null;
  end if;
end;
$$;

-- Cheers people I follow. Answers who got one now. p_days, from a
-- notification: what it told of each of them, their day or the Monday of their
-- week. Something else that they did since isn't cheered by it.
create function public.cheer_people(p_user_ids uuid[], p_days date[] default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  person uuid;
  told_of date;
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

  for person, told_of in
    select ids.id, min(ids.day) from unnest(p_user_ids, coalesce(p_days, '{}')) as ids(id, day) where ids.id <> me group by ids.id order by ids.id
  loop
    select open.for_day, open.week_start into day, week from public.open_cheer(me, person, now()) open;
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
    insert into public.cheers (from_user_id, to_user_id, for_day, week_start, color) values (me, person, day, week, friend_color)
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
create function public.get_cheers()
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
        'day', mine.for_day, 'week', mine.week_start is not null, 'color', mine.color, 'seen', mine.seen, 'at', mine.created_at,
        'can_cheer', coalesce(latest.open, false)
      ) order by mine.created_at desc)
      from mine
      left join public.profiles profiles on profiles.user_id = mine.from_user_id
      left join latest on latest.from_user_id = mine.from_user_id
    ), '[]'::jsonb),
    'sent', coalesce((
      select jsonb_agg(jsonb_build_object('user_id', cheers.to_user_id, 'day', cheers.for_day, 'week', cheers.week_start is not null))
      from public.cheers cheers
      where cheers.from_user_id = auth.uid() and cheers.created_at > now() - interval '8 days'
    ), '[]'::jsonb)
  );
$$;

-- I have seen them in the app: no notification for these any more.
create function public.see_cheers(p_ids uuid[])
returns void
language sql
security definer
set search_path = public
as $$
  update public.cheers set seen = true, told = true where to_user_id = auth.uid() and id = any (p_ids) and not (seen and told);
$$;

revoke all on function
  public.board_light_of_day(text, date, date, date),
  public.board_lights(text, date, jsonb, jsonb),
  public.board_colors(text, jsonb),
  public.cheer_picture(text, text, integer[], integer[], integer),
  public.cheer_piece(text, text, text[], integer[], integer[]),
  public.play_cheers(uuid),
  public.play_waiting_cheers(),
  public.open_cheer(uuid, uuid, timestamptz),
  public.cheer_people(uuid[], date[]),
  public.get_cheers(),
  public.see_cheers(uuid[])
from public, anon, authenticated;
grant execute on function public.play_waiting_cheers() to service_role;

-- ---------------------------------------------------------------------------
-- What was there
-- ---------------------------------------------------------------------------

-- Sunday's message still names somebody whose day I cheered: only a cheer for the week makes it old news.
-- "Cheered you" goes out only while cheers are on, and not for what was seen in the app; off, they become old news.
do $$
declare
  body text := pg_get_functiondef('public.claim_notifications(timestamptz)'::regprocedure);
  change text[];
begin
  foreach change slice 1 in array array[
    ['cheers.for_day between done.week and done.week + 6', 'cheers.week_start = done.week'],
    ['if person.cheer then', 'if person.cheer and (select settings.cheers from public.notification_settings settings) then'],
    ['and not untold.told and', 'and not untold.told and not untold.seen and'],
    [', ''lit'', cheers.lit)', ')'],
    [', bool_or(untold.lit) as lit,', ',']
  ] loop
    if (length(body) - length(replace(body, change[1], ''))) / length(change[1]) <> 1 then
      raise exception 'claim_notifications is not the version this migration changes: %', change[1];
    end if;
    body := replace(body, change[1], change[2]);
  end loop;
  execute body;
end;
$$;

-- A deletion request takes the colors along.
do $$
declare
  body text := pg_get_functiondef('public.forget_notifications_of_deleted_account()'::regprocedure);
  entry constant text := 'delete from public.cheers where from_user_id = new.user_id or to_user_id = new.user_id;';
begin
  if (length(body) - length(replace(body, entry, ''))) / length(entry) <> 1 then
    raise exception 'forget_notifications_of_deleted_account is not the version this migration changes.';
  end if;
  execute replace(body, entry, entry || E'\n    delete from public.cheer_colors where user_id = new.user_id or friend_id = new.user_id;');
end;
$$;

-- Cheers are part of People, and go with it.
do $$
declare
  body text := pg_get_functiondef('public.community_switch_functions()'::regprocedure);
  last_name constant text := $name$'search_community_boards'$name$;
begin
  if (length(body) - length(replace(body, last_name, ''))) / length(last_name) <> 1 then
    raise exception 'community_switch_functions is not the version this migration changes.';
  end if;
  execute replace(body, last_name, last_name || $name$, 'cheer_people', 'get_cheers', 'see_cheers'$name$);
end;
$$;
select public.apply_community_switch();

commit;
