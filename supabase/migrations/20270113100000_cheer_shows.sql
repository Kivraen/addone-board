begin;
set local lock_timeout = '5s';

-- Many cheers at once (the maintainer, 2026-12-28).
--
-- One friend: five cheers for a board, the five squares of the plus at the
-- button. Each cheer uses one, and one comes back every minute. No limit for the
-- day. The app counts the same; fifteen seconds more generous here, because a
-- cheer takes a moment to arrive. What is sent on top, as by an older app, isn't
-- counted, and it gets no error.
--
-- Many friends: one show of at most fifteen lights for everybody who cheered
-- since the last one, each friend's first light before anybody's second. Who
-- didn't fit in is first in the next show. Every light starts on the edge of the
-- board, on the far side of the day, never inside it. From ten lights on it ends with a ring over the board.
--
-- A board that is cheered on and on slows down instead of falling silent: five
-- shows an hour as fast as it can, five more a minute apart, then one every five
-- minutes; from forty a day on, one every half hour. So its commands never run
-- out, and nobody waits for the others for long.
--
-- What waits is looked at every ten seconds instead of every five minutes.
--
-- Way back: select cron.unschedule('addone-play-cheers'); and the texts of the
-- five functions before this. The columns and cheers_left can stay.

-- When all five are there again: each cheer moves it a minute on.
alter table public.cheers add column if not exists full_at timestamptz;

create or replace function public.cheers_left(p_full_at timestamptz)
returns integer
language sql
stable
set search_path = public
as $$
  select greatest(0, 5 - ceil(greatest(0, coalesce(extract(epoch from p_full_at - now()), 0) - 15) / 60))::integer;
$$;
revoke all on function public.cheers_left(timestamptz) from public, anon, authenticated;

-- Who was in a show longest ago comes first in the next.
alter table public.cheer_plays add column if not exists played_at timestamptz not null default now();

create or replace function public.cheer_must_wait(p_device_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select count(*) filter (where shows.status in ('failed', 'cancelled') and shows.an_hour
      or shows.status <> 'applied' and shows.an_hour and shows.requested_at < now() - interval '2 minutes') > 0
    or count(shows.id) >= 100
    or coalesce(max(shows.requested_at) > now() - greatest(settings.cheer_pause, case
      when count(shows.id) >= 40 then interval '30 minutes'
      when count(*) filter (where shows.an_hour) >= 10 then interval '5 minutes'
      when count(*) filter (where shows.an_hour) >= 5 then interval '1 minute'
      else interval '0' end), false)
  from public.notification_settings settings
  left join lateral (
    select commands.id, commands.status, commands.requested_at, commands.requested_at > now() - interval '1 hour' as an_hour
    from public.device_commands commands
    where commands.device_id = p_device_id and commands.kind = 'apply_board_art' and commands.request_key like 'cheer:%'
      and commands.requested_at > now() - interval '1 day'
  ) shows on true
  group by settings.cheer_pause;
$$;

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
  tints text[];
  kind text;
  sent uuid;
  seed integer := floor(random() * 1000)::integer;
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
  if public.cheer_must_wait(board.id) then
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

  -- One show for everybody who cheered: at most five lights of one friend and fifteen in all. Each friend's first, then
  -- their second; who hasn't been shown yet comes first, then who was longest ago. A week comes first, the plus lands in its light.
  with landing as (
    select cheers.*, row_number() over (partition by cheers.from_user_id order by cheers.for_week desc, cheers.created_at, cheers.id) as nth,
      sum(cheers.news) over (partition by cheers.from_user_id) as all_news
    from (
      select cheers.id, cheers.from_user_id, cheers.created_at, cheers.color, cheers.tint, cheers.week_start is not null as for_week, cheers.times - coalesce(played.times, 0) as news, played.played_at,
        public.board_light_of_day(recipe, anchor, (seen.day_log ->> 'end')::date, cheers.for_day) as light
      from public.cheers cheers
      left join public.cheer_plays played on played.cheer_id = cheers.id and played.device_id = board.id
      where cheers.to_user_id = owner and cheers.created_at > now() - interval '1 day'
        and (cheers.board_id is null or cheers.board_id = board.board_id)
        and cheers.times > coalesce(played.times, 0)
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
  ), people as (
    select landing.*, row_number() over (order by landing.for_week desc, landing.played_at nulls first, landing.created_at, landing.id)::integer as place
    from landing where landing.nth = 1
  ), comets as (
    select people.*, turns.turn from people cross join lateral generate_series(1, least(people.all_news, 5)) as turns(turn)
    order by turns.turn, people.place limit 15
  )
  -- Who isn't in it waits for the next one. Of who is, nothing waits.
  select (select array_agg(landing.id) from landing where landing.from_user_id in (select comets.from_user_id from comets)),
    array_agg(comets.light order by comets.turn, comets.place),
    case when bool_or(comets.tint is not null) then array_agg((comets.place - 1) % 4 order by comets.turn, comets.place)
      else array_agg(comets.color::integer order by comets.turn, comets.place) end,
    -- Four colors in a picture: as soon as one friend chose, the first four have a place of their own.
    case when bool_or(comets.tint is not null) then
      (select array_agg(public.friend_tint(people.color, people.tint) order by people.place) from people where people.place <= 4)
      || (array['ff3296', 'ff9632', 'c8ff32', '32ffc8'])[least(max(comets.place), 4) + 1:4]
      else array['ff3296', 'ff9632', 'c8ff32', '32ffc8'] end,
    case when bool_or(comets.for_week) and max(comets.place) <= 4 then 'plus' else 'comet' end
  into waiting, places, friends, tints, kind
  from comets;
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
        'once', true,
        -- For who looks into it later: which way it flew.
        'seed', seed,
        'show', 'piece',
        'piece', 'cheer',
        'data', public.cheer_piece(
          kind,
          lights,
          public.board_colors(board.palette_preset, board.palette_custom),
          places, friends, tints, seed),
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
  insert into public.cheer_plays (cheer_id, device_id, command_id, times, played_at)
  select cheers.id, board.id, sent, cheers.times, clock_timestamp() from public.cheers cheers where cheers.id = any (waiting)
  on conflict (cheer_id, device_id) do update set command_id = excluded.command_id, times = excluded.times, played_at = excluded.played_at;
  return true;
end;
$$;

do $$
declare
  change text[];
  body text;
begin
  foreach change slice 1 in array array[
    -- Up to fifteen comets fit into the pictures: the more there are, the closer they follow each other.
    ['public.cheer_picture(text,text,integer[],integer[],integer,integer)', $a$  fly integer;$a$, $b$  fly integer;
  along integer;
  start integer;
  wide double precision;
  starts integer[] := array(
    select case when cardinality(p_friends) < 5 then number * 4 when cardinality(p_friends) = 5 then number * 3
      else least(number * 2, number * 14 / (cardinality(p_friends) - 1)) end
    from generate_series(0, cardinality(p_friends) - 1) number order by number);
  reach integer := case when cardinality(p_friends) >= 15 then 5 when cardinality(p_friends) >= 10 then 3 else 0 end;$b$],
    ['public.cheer_picture(text,text,integer[],integer[],integer,integer)', $a$p_picture > friend_count * 4 + fly + 1 then$a$, $b$p_picture > starts[friend_count] + fly + 5 then$b$],
    ['public.cheer_picture(text,text,integer[],integer[],integer,integer)', $a$    for number in 1..friend_count loop
      points := points || array[p_lights[number] / 21, p_lights[number] % 21, 1]::double precision[];
    end loop;$a$, $b$    for number in 1..friend_count loop
      points := points || array[p_lights[number] / 21, p_lights[number] % 21, 1]::double precision[];
    end loop;
    -- From ten on, a ring in all four colors runs over the board when the last one lands; from fifteen on, to its end.
    since := p_picture - 1 - starts[friend_count] - fly;
    if reach > 0 and since between 0 and 4 then
      points := points || coalesce((
        select array_agg(part order by light, place) from generate_series(0, 167) light
        cross join lateral (select (light / 21 - home_row) * (light / 21 - home_row) + (light % 21 - home_col) * (light % 21 - home_col) as far) away
        cross join lateral unnest(array[light / 21, light % 21, case when since < 4 then 7 else 11 end + (light / 21 + light % 21 + since) % 4]::double precision[]) with ordinality as parts(part, place)
        where away.far >= (1 + since * reach) * (1 + since * reach) and away.far < (3 + since * reach) * (3 + since * reach)
      ), '{}');
    end if;$b$],
    ['public.cheer_picture(text,text,integer[],integer[],integer,integer)', $a$p_picture - 1 - number * 4;$a$, $b$p_picture - 1 - starts[number + 1];$b$],
    -- Every one starts on the edge of the far side: the whole side, and the top and bottom rows next to it.
    ['public.cheer_picture(text,text,integer[],integer[],integer,integer)', $a$      from_row := 1 + (floor(rolls[4] * 6)::integer + number) % 6;
      from_col := case when side > 0 then 20 else 0 end;
      from_col := from_col - side * floor(rolls[5] * least(6, abs(from_col - hit_col) - 9));
$a$, $b$      along := least(9, 15 - least(hit_col, 20 - hit_col));
      start := (floor((((p_seed * 4)::bigint * 73 + 12 * 151 + 17) * ((p_seed * 4)::bigint * 31 + 12 * 97 + 41) % 1009) / 1009::double precision * (2 * along + 6))::integer + number * 7) % (2 * along + 6);
      from_row := case when start < along then 0 when start < along + 6 then start - along + 1 else 7 end;
      from_col := case when start < along then along - 1 - start when start < along + 6 then 0 else start - along - 6 end;
      if side > 0 then
        from_col := 20 - from_col;
      end if;
      wide := least(1, abs(hit_col - from_col) / 12);
$b$],
    ['public.cheer_picture(text,text,integer[],integer[],integer,integer)', $a$ * first + pull * case$a$, $b$ * first + wide * pull * case$b$],
    ['public.cheer_picture(text,text,integer[],integer[],integer,integer)', $a$ * second + pull * (3$a$, $b$ * second + wide * pull * (3$b$],
    ['public.cheer_picture(text,text,integer[],integer[],integer,integer)', $a$for tail in reverse 12..0 loop$a$, $b$for tail in reverse case when friend_count > 5 then 7 else 12 end..0 loop$b$],
    ['public.cheer_people(uuid[],date[],uuid[],integer)', $a$week_start, color, times, told)$a$, $b$week_start, color, times, full_at, told)$b$],
    ['public.cheer_people(uuid[],date[],uuid[],integer)', $a$friend_color, least(greatest(coalesce(p_times, 1), 1), 100, a_day),$a$,
      $b$friend_color, least(greatest(coalesce(p_times, 1), 1), 5, a_day), now() + least(greatest(coalesce(p_times, 1), 1), 5, a_day) * interval '1 minute',$b$],
    ['public.cheer_people(uuid[],date[],uuid[],integer)', $a$do update set times = least(cheers.times + excluded.times, coalesce(a_day, 1000)), seen = false,$a$, $b$do update set
        times = least(cheers.times + least(excluded.times, public.cheers_left(cheers.full_at)), coalesce(a_day, 1000)),
        full_at = greatest(cheers.full_at, now()) + least(excluded.times, public.cheers_left(cheers.full_at)) * interval '1 minute',
        seen = false,$b$],
    ['public.cheer_people(uuid[],date[],uuid[],integer)', $a$      where is_again;
    if found then$a$, $b$      where is_again and public.cheers_left(cheers.full_at) > 0;
    -- None left: it isn't counted, and that is no error.
    if found or is_again then$b$],
    -- The app learns it, too, as after a start.
    ['public.get_cheers()', $a$'times', cheers.times,$a$, $b$'times', cheers.times, 'back_in', ceil(greatest(0, coalesce(extract(epoch from cheers.full_at - now()), 0)))::integer,$b$],
    ['public.cheer_people(uuid[],date[],uuid[],integer)', $a$if not public.community_take_action(me, 'cheer', 120, interval '1 hour') then$a$,
      $b$-- With a number: one a minute for hours, or somebody who taps on in an older app. No error for that.
  if not public.community_take_action(me, 'cheer', case when p_times is null then 120 else 720 end, interval '1 hour') then$b$]
  ] loop
    body := pg_get_functiondef(change[1]::regprocedure);
    if length(body) - length(replace(body, change[2], '')) <> length(change[2]) then
      raise exception '% is not the version this migration changes: %', change[1], change[2];
    end if;
    execute replace(body, change[2], change[3]);
  end loop;
end;
$$;

-- Without pg_cron (a server of one's own) they play at the next run of send-notifications.
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('addone-play-cheers', '10 seconds', 'select public.play_waiting_cheers()');
  end if;
end $$;

commit;
