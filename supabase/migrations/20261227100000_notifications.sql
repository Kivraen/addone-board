begin;

-- Notifications on the phone. Few on purpose; the rules are in
-- Docs/AddOne_V1_Canonical_Spec.md, "Notifications".
--
--   week     Sunday evening: one press today still completes the week.
--   people   Sunday morning: people I follow completed their week.
--   cheer    somebody cheered my completed week.
--   restart  a Monday morning, once, after two weeks without a day.
--
-- The function send-notifications calls claim_notifications() every few
-- minutes and sends what it answers. Each is claimed once and never repeated:
-- a lost notification is better than the same one twice.
-- Off until notification_settings.enabled is set.

create table public.notification_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false
);
insert into public.notification_settings default values;

-- Apple's pass, signed with our key and good for an hour. Apple refuses senders that make a new one too often.
create table public.notification_pass (
  id boolean primary key default true check (id),
  key_id text not null,
  pass text not null,
  made_at timestamptz not null default now()
);

-- A phone that may be notified. The token is Apple's, and belongs to whoever signed in on it last.
create table public.notification_phones (
  token text primary key check (token ~ '^[0-9a-f]{32,200}$'),
  user_id uuid not null references auth.users (id) on delete cascade,
  app text not null check (app in ('studio.addone', 'studio.addone.beta', 'studio.addone.dev')),
  sandbox boolean not null default false,
  timezone text not null default 'UTC' check (char_length(timezone) <= 64),
  seen_at timestamptz not null default now()
);
create index notification_phones_user_idx on public.notification_phones (user_id);

-- No row: the first four. The others are for people who ask for more. The phone's own permission comes before these.
create table public.notification_choices (
  user_id uuid primary key references auth.users (id) on delete cascade,
  week boolean not null default true,
  people boolean not null default true,
  cheer boolean not null default true,
  restart boolean not null default true,
  followers boolean not null default false,
  checkins boolean not null default false
);

create table public.cheers (
  id uuid primary key default gen_random_uuid(),
  from_user_id uuid not null references auth.users (id) on delete cascade,
  to_user_id uuid not null references auth.users (id) on delete cascade,
  -- The day that is cheered. For a completed week: the day its goal was reached.
  for_day date not null,
  -- What the other board shows: 'lights' is the sender's own board.
  picture text not null default 'lights' check (picture ~ '^[a-z0-9_-]{1,32}$'),
  created_at timestamptz not null default now(),
  -- The board of the person cheered was sent the lights.
  lit boolean not null default false,
  told boolean not null default false,
  unique (from_user_id, to_user_id, for_day),
  check (from_user_id <> to_user_id)
);
create index cheers_untold_idx on public.cheers (to_user_id) where not told;

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('week', 'people', 'cheer', 'restart', 'followers', 'checkins')),
  -- The day on the person's calendar.
  local_date date not null,
  -- Who was named: with the week completed (people), the day (checkins), or alone (followers).
  about jsonb not null default '{}'::jsonb,
  claimed_at timestamptz not null default now()
);
-- Followers and check-ins can come more than once a day.
create unique index notifications_once_a_day_idx on public.notifications (user_id, kind, local_date) where kind not in ('followers', 'checkins');
create index notifications_user_idx on public.notifications (user_id, kind, claimed_at desc);

alter table public.notification_settings enable row level security;
alter table public.notification_pass enable row level security;
alter table public.notification_phones enable row level security;
alter table public.notification_choices enable row level security;
alter table public.cheers enable row level security;
alter table public.notifications enable row level security;
revoke all on table public.notification_settings, public.notification_pass, public.notification_phones, public.notification_choices, public.cheers, public.notifications
  from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The app
-- ---------------------------------------------------------------------------

create function public.register_notification_phone(p_token text, p_app text, p_sandbox boolean, p_timezone text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  insert into public.notification_phones (token, user_id, app, sandbox, timezone)
  values (lower(p_token), me, p_app, coalesce(p_sandbox, false), coalesce(nullif(btrim(p_timezone), ''), 'UTC'))
  on conflict (token) do update
    set user_id = excluded.user_id, app = excluded.app, sandbox = excluded.sandbox, timezone = excluded.timezone, seen_at = now();

  -- The latest five phones of a person.
  delete from public.notification_phones phones
  where phones.user_id = me
    and phones.token not in (
      select latest.token from public.notification_phones latest
      where latest.user_id = me
      order by (latest.token = lower(p_token)) desc, latest.seen_at desc
      limit 5
    );
end;
$$;

-- At a sign-out: the phone belongs to nobody.
create function public.forget_notification_phone(p_token text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.notification_phones phones where phones.token = lower(p_token) and phones.user_id = auth.uid();
$$;

create function public.get_notification_choices()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'available', (select settings.enabled from public.notification_settings settings),
    'week', coalesce(choices.week, true),
    'people', coalesce(choices.people, true),
    'cheer', coalesce(choices.cheer, true),
    'restart', coalesce(choices.restart, true),
    'followers', coalesce(choices.followers, false),
    'checkins', coalesce(choices.checkins, false)
  )
  from (select auth.uid() as user_id) me
  left join public.notification_choices choices on choices.user_id = me.user_id;
$$;

create function public.set_notification_choices(
  p_week boolean, p_people boolean, p_cheer boolean, p_restart boolean, p_followers boolean, p_checkins boolean
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;
  insert into public.notification_choices (user_id, week, people, cheer, restart, followers, checkins)
  values (auth.uid(), p_week, p_people, p_cheer, p_restart, p_followers, p_checkins)
  on conflict (user_id) do update
    set week = excluded.week, people = excluded.people, cheer = excluded.cheer, restart = excluded.restart,
        followers = excluded.followers, checkins = excluded.checkins;
end;
$$;

-- ---------------------------------------------------------------------------
-- What the boards say
-- ---------------------------------------------------------------------------

-- The wall clock in a time zone as devices store it, "UTC+05:45" included.
create function public.wall_clock(p_at timestamptz, p_timezone text)
returns timestamp
language plpgsql
stable
set search_path = public
as $$
begin
  if p_timezone ~ '^UTC[+-][0-9]{2}:[0-9]{2}$' then
    return timezone('UTC', p_at) + substring(p_timezone from 4)::interval;
  end if;
  return timezone(coalesce(nullif(btrim(p_timezone), ''), 'UTC'), p_at);
exception when others then
  return timezone('UTC', p_at);
end;
$$;

-- One week of one board. A week of Simple has no goal.
create function public.board_week(p_device_id uuid, p_week_start date)
returns table (goal integer, days integer)
language sql
stable
security definer
set search_path = public
as $$
  select
    public.resolve_board_goal_for_week(devices.board_id, boards.active_history_era, p_week_start, devices.weekly_target),
    (
      select count(*)::integer from public.device_day_states states
      where states.device_id = devices.id
        and states.history_era = boards.active_history_era
        and states.is_done
        and states.local_date between p_week_start and p_week_start + 6
    )
  from public.devices devices
  join public.boards boards on boards.id = devices.board_id
  where devices.id = p_device_id
    and devices.recipe_id is distinct from 'simple';
$$;

-- Everyone whose boards a person follows.
create function public.followed_people(p_follower uuid)
returns table (user_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  select distinct owners.user_id
  from public.device_memberships viewers
  join public.device_memberships owners
    on owners.device_id = viewers.device_id and owners.role = 'owner' and owners.status = 'approved'
  where viewers.user_id = p_follower and viewers.role = 'viewer' and viewers.status = 'approved'
    and owners.user_id <> p_follower
    and not public.community_blocked_between(p_follower, owners.user_id);
$$;

-- Somebody follows a person who checked in today: that person's day, on the first of the boards that show it.
create function public.followed_checked_in(p_follower uuid, p_person uuid, p_at timestamptz)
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
    and not public.community_blocked_between(p_follower, p_person);
$$;

-- The latest week a person completed on a board that the other person follows: this one or the one before.
create function public.followed_week_completed(p_follower uuid, p_person uuid, p_at timestamptz)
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
    and not public.community_blocked_between(p_follower, p_person)
    and week.goal > 0
    and week.days >= week.goal;
$$;

-- The day on which that week's goal was reached, on the first of the person's boards that reached it.
create function public.followed_goal_day(p_follower uuid, p_person uuid, p_week_start date)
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
    and not public.community_blocked_between(p_follower, p_person)
    and reached.nth = week.goal;
$$;

-- ---------------------------------------------------------------------------
-- A cheer
-- ---------------------------------------------------------------------------

-- Plays the board of one person on the boards of another, as a friend's flash
-- does, within the same limits: the board's own switch, no flashes at night,
-- the number of flashes in a day, and what the other person chose for this one.
-- The caller holds the locks of the boards. Answers whether a board was sent it.
create function public.light_cheer(p_from uuid, p_to uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  source public.devices;
  drawing record;
  week_targets jsonb;
  target public.devices;
  recipe jsonb;
  lit boolean := false;
  clock time;
begin
  -- A board the other person can see: shown to everyone, or shown to them by the follow.
  select devices.* into source
  from public.devices devices
  join public.device_memberships owners
    on owners.device_id = devices.id and owners.role = 'owner' and owners.status = 'approved' and owners.user_id = p_from
  join public.boards boards on boards.id = devices.board_id
  where boards.visibility = 'public'
     or (not devices.in_app and public.community_follows_person(p_from, p_to))
  order by devices.in_app, devices.last_snapshot_at desc nulls last
  limit 1;
  if not found then
    return false;
  end if;

  -- What People shows of this board: never days from before a new habit, a new owner or a move.
  select * into drawing from public.community_board_card_rows(array[source.board_id]);
  if not found or drawing.board_days is null then
    return false;
  end if;
  recipe := public.board_recipe_for_id(drawing.recipe_id);
  select snapshots.week_targets into week_targets
  from public.device_runtime_snapshots snapshots
  where snapshots.device_id = source.id and snapshots.board_days = drawing.board_days and snapshots.current_week_start = drawing.current_week_start
  order by snapshots.revision desc, snapshots.created_at desc
  limit 1;

  -- "Flash my board" turned off for this person.
  if exists (
    select 1
    from public.device_memberships viewers
    join public.device_memberships owners
      on owners.device_id = viewers.device_id and owners.role = 'owner' and owners.status = 'approved' and owners.user_id = p_from
    where viewers.user_id = p_to and viewers.role = 'viewer' and viewers.status = 'approved' and not viewers.celebration_enabled
  ) then
    return false;
  end if;

  for target in
    select devices.*
    from public.devices devices
    join public.device_memberships owners
      on owners.device_id = devices.id and owners.role = 'owner' and owners.status = 'approved' and owners.user_id = p_to
    where not devices.in_app
      and devices.flash_for_following
      and devices.last_seen_at >= now() - interval '2 minutes'
      and (drawing.recipe_id is distinct from 'simple' or coalesce(devices.recipe_engine, 0) >= 1)
    order by devices.id
  loop
    clock := public.wall_clock(now(), target.timezone)::time;
    if settings.flash_quiet_hours_enforced and target.flash_quiet_hours and (case
      when settings.flash_quiet_start <= settings.flash_quiet_end then clock >= settings.flash_quiet_start and clock < settings.flash_quiet_end
      else clock >= settings.flash_quiet_start or clock < settings.flash_quiet_end
    end) then
      continue;
    end if;

    -- At most five of one person, from whichever board they have or had, and the total for all.
    if (
      select count(*) from public.device_commands commands
      where commands.device_id = target.id
        and commands.kind = 'play_friend_celebration'
        and commands.request_key like 'friend-celebration:%'
        and commands.requested_at >= now() - interval '24 hours'
        and exists (
          select 1 from public.device_memberships senders
          where senders.user_id = p_from and senders.role = 'owner'
            and (
              commands.payload ->> 'source_device_id' = senders.device_id::text
              or commands.request_key like 'friend-celebration:c:'
                || encode(sha256(convert_to('addone.flash-pair:' || senders.device_id::text || ':' || target.id::text, 'UTF8')), 'hex') || ':%'
            )
        )
    ) >= 5 or (
      select count(*) from public.device_commands commands
      where commands.device_id = target.id
        and commands.kind = 'play_friend_celebration'
        and commands.request_key like 'friend-celebration:%'
        and commands.requested_at >= now() - interval '24 hours'
    ) >= settings.flash_max_per_recipient_per_day then
      continue;
    end if;

    begin
      insert into public.device_commands (device_id, kind, payload, requested_by_user_id, request_key)
      values (
        target.id,
        'play_friend_celebration',
        jsonb_strip_nulls(jsonb_build_object(
          'source_local_date', (drawing.current_week_start + drawing.today_row)::text,
          'expires_at', to_char(timezone('UTC', now() + interval '60 seconds'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
          'current_week_start', drawing.current_week_start::text,
          'today_row', drawing.today_row,
          'weekly_target', drawing.weekly_target,
          'week_targets', public.board_week_targets_for_engine(week_targets, target.recipe_engine, drawing.weekly_target),
          'habit_started_on_local', coalesce(drawing.anchor_date, drawing.current_week_start)::text,
          'board_days', drawing.board_days,
          'palette_preset', drawing.palette_preset,
          'palette_custom', drawing.palette_custom,
          'transition_style', 'column_wipe',
          'transition_speed', 'balanced',
          'dwell_seconds', 10
        )) || case
          when coalesce(target.recipe_engine, 0) >= 1 then
            jsonb_strip_nulls(jsonb_build_object('anchor_date', drawing.anchor_date, 'day_log', drawing.day_log))
            || case when recipe is not null then jsonb_build_object('recipe', recipe) else '{}'::jsonb end
          else '{}'::jsonb
        end,
        null,
        -- Without the sender's ids: the owner of the board can read the key.
        'friend-celebration:c:' || encode(sha256(convert_to('addone.flash-pair:' || source.id::text || ':' || target.id::text, 'UTF8')), 'hex')
          || ':' || encode(sha256(convert_to('addone.cheer:' || gen_random_uuid()::text, 'UTF8')), 'hex')
      );
      lit := true;
    exception when raise_exception then
      -- The board's queue is full: the cheer still counts.
      null;
    end;
  end loop;
  return lit;
end;
$$;

-- Cheers people I follow for the week they completed, once for each week. Answers who got one.
create function public.send_cheers(p_user_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  person uuid;
  week date;
  day date;
  board uuid;
  sent uuid[] := '{}';
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;
  if coalesce(cardinality(p_user_ids), 0) > 20 then
    raise exception 'Too many people at once.';
  end if;
  if not (select settings.enabled from public.notification_settings settings)
    or exists (select 1 from public.profiles profiles where profiles.user_id = me and profiles.community_status = 'suspended') then
    return jsonb_build_object('cheered', '[]'::jsonb);
  end if;

  for person in select distinct ids.id from unnest(p_user_ids) as ids(id) where ids.id <> me order by 1 loop
    -- The week my last message named, also when the person completed another since. All of it is checked again.
    day := null;
    select (entries ->> 'week')::date into week
    from (
      select sent.about from public.notifications sent
      where sent.user_id = me and sent.kind = 'people' and sent.local_date > current_date - 8
      order by sent.local_date desc
      limit 1
    ) latest
    cross join lateral jsonb_array_elements(latest.about -> 'people') entries
    where entries ->> 'user_id' = person::text;
    if week is not null and not exists (
      select 1 from public.cheers cheers
      where cheers.from_user_id = me and cheers.to_user_id = person and cheers.for_day between week and week + 6
    ) then
      day := public.followed_goal_day(me, person, week);
    end if;
    if day is null then
      week := public.followed_week_completed(me, person, now());
      continue when week is null;
      day := public.followed_goal_day(me, person, week);
    end if;
    -- The day can move when a day is taken back; the week still counts once.
    continue when day is null or exists (
      select 1 from public.cheers cheers
      where cheers.from_user_id = me and cheers.to_user_id = person and cheers.for_day between week and week + 6
    );
    insert into public.cheers (from_user_id, to_user_id, for_day) values (me, person, day)
    on conflict do nothing;
    if found then
      sent := sent || person;
    end if;
  end loop;

  -- All boards first and by their id, as the flashes of friends do it: two at once would wait for each other forever.
  for board in
    select owners.device_id from public.device_memberships owners
    where owners.user_id = any (sent) and owners.role = 'owner' and owners.status = 'approved'
    order by owners.device_id
  loop
    perform pg_advisory_xact_lock(hashtextextended('addone.device-commands.' || board::text, 0));
  end loop;
  foreach person in array sent loop
    if public.light_cheer(me, person) then
      -- This moment's cheer: made in this transaction.
      update public.cheers set lit = true where from_user_id = me and to_user_id = person and created_at = now();
    end if;
  end loop;
  return jsonb_build_object('cheered', to_jsonb(sent));
end;
$$;

-- ---------------------------------------------------------------------------
-- What is due
-- ---------------------------------------------------------------------------

-- What stays written down: who was named, never the name, so that a deleted account leaves none behind.
create function public.without_names(p_people jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_object('people', jsonb_agg(entries - 'name')) from jsonb_array_elements(p_people) entries;
$$;

-- p_at is for tests. The answer holds a phone's token and what to say, no words.
create function public.claim_notifications(p_at timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  person record;
  clock timestamp;
  today date;
  board record;
  people jsonb;
  cheered jsonb;
  waiting uuid[];
  claimed uuid;
  answer jsonb := '[]'::jsonb;
begin
  -- Also while they are switched off: what the privacy policy promises.
  delete from public.notifications where claimed_at < p_at - interval '120 days';
  delete from public.cheers where created_at < p_at - interval '120 days';
  delete from public.notification_phones where seen_at < p_at - interval '180 days';

  if not (select settings.enabled from public.notification_settings settings) then
    return answer;
  end if;
  -- One run at a time; the next comes in a few minutes.
  if not pg_try_advisory_xact_lock(hashtextextended('addone.notifications', 0)) then
    return answer;
  end if;

  for person in
    select
      phones.user_id,
      (array_agg(phones.timezone order by phones.seen_at desc))[1] as timezone,
      jsonb_agg(jsonb_build_object('token', phones.token, 'app', phones.app, 'sandbox', phones.sandbox)) as phones,
      coalesce(bool_and(choices.week), true) as week,
      coalesce(bool_and(choices.people), true) as people,
      coalesce(bool_and(choices.cheer), true) as cheer,
      coalesce(bool_and(choices.restart), true) as restart,
      coalesce(bool_and(choices.followers), false) as followers,
      coalesce(bool_and(choices.checkins), false) as checkins
    from public.notification_phones phones
    left join public.notification_choices choices on choices.user_id = phones.user_id
    group by phones.user_id
    order by phones.user_id
  loop
    clock := public.wall_clock(p_at, person.timezone);
    today := clock::date;

    -- Cheers: by day, gathered, at most one notification a day.
    if clock::time >= '08:00' and clock::time < '21:30' then
      if person.cheer then
        -- An old one is no news to somebody who allows notifications only now.
        select array_agg(untold.id) into waiting
        from public.cheers untold
        where untold.to_user_id = person.user_id and not untold.told and untold.created_at > p_at - interval '2 days'
          and not public.community_blocked_between(untold.from_user_id, person.user_id);
        select jsonb_agg(jsonb_build_object('name', coalesce(nullif(btrim(profiles.display_name), ''), 'Someone'), 'lit', cheers.lit) order by cheers.since)
        into cheered
        from (
          -- Each person once, however often they cheered.
          select untold.from_user_id, bool_or(untold.lit) as lit, min(untold.created_at) as since
          from public.cheers untold
          where untold.id = any (waiting)
          group by untold.from_user_id
        ) cheers
        left join public.profiles profiles on profiles.user_id = cheers.from_user_id;
        if cheered is not null then
          insert into public.notifications (user_id, kind, local_date) values (person.user_id, 'cheer', today)
          on conflict do nothing returning id into claimed;
          if found then
            -- Only those named: another can arrive meanwhile.
            update public.cheers set told = true where id = any (waiting);
            answer := answer || jsonb_build_object('id', claimed, 'kind', 'cheer', 'phones', person.phones, 'people', cheered);
          end if;
        end if;
      else
        update public.cheers set told = true where to_user_id = person.user_id and not told;
      end if;
    end if;

    -- For those who asked for more: by day, everyone in one, at most one an hour of each kind.
    if clock::time >= '08:00' and clock::time < '21:30' then
      if person.followers and not exists (
        select 1 from public.notifications sent
        where sent.user_id = person.user_id and sent.kind = 'followers' and sent.claimed_at > p_at - interval '1 hour'
      ) then
        select jsonb_agg(jsonb_build_object('user_id', fresh.user_id, 'name', coalesce(nullif(btrim(profiles.display_name), ''), 'Someone')) order by fresh.since)
        into people
        from (
          -- A new board brings the followers along: only the first follow is news.
          select follows.follower_user_id as user_id, min(follows.created_at) as since
          from public.board_follows follows
          join public.boards boards on boards.id = follows.board_id
          where boards.owner_user_id = person.user_id and follows.source = 'community'
          group by follows.follower_user_id
        ) fresh
        left join public.profiles profiles on profiles.user_id = fresh.user_id
        where fresh.since > p_at - interval '1 day'
          and not public.community_blocked_between(fresh.user_id, person.user_id)
          -- Following again and again is no news either.
          and not exists (
            select 1 from public.notifications sent
            where sent.user_id = person.user_id and sent.kind = 'followers'
              and sent.about -> 'people' @> jsonb_build_array(jsonb_build_object('user_id', fresh.user_id))
          );
        if people is not null then
          insert into public.notifications (user_id, kind, local_date, about, claimed_at)
          values (person.user_id, 'followers', today, public.without_names(people), p_at)
          returning id into claimed;
          answer := answer || jsonb_build_object('id', claimed, 'kind', 'followers', 'phones', person.phones, 'people', people);
        end if;
      end if;

      if person.checkins and not exists (
        select 1 from public.notifications sent
        where sent.user_id = person.user_id and sent.kind = 'checkins' and sent.claimed_at > p_at - interval '1 hour'
      ) then
        select jsonb_agg(jsonb_build_object('user_id', done.user_id, 'name', done.name, 'day', done.day) order by done.name)
        into people
        from (
          select followed.user_id, coalesce(nullif(btrim(profiles.display_name), ''), 'Someone') as name,
            public.followed_checked_in(person.user_id, followed.user_id, p_at) as day
          from public.followed_people(person.user_id) followed
          left join public.profiles profiles on profiles.user_id = followed.user_id
        ) done
        where done.day is not null
          and not exists (
            select 1 from public.notifications sent
            where sent.user_id = person.user_id and sent.kind = 'checkins'
              and sent.about -> 'people' @> jsonb_build_array(jsonb_build_object('user_id', done.user_id, 'day', done.day))
          );
        if people is not null then
          insert into public.notifications (user_id, kind, local_date, about, claimed_at)
          values (person.user_id, 'checkins', today, public.without_names(people), p_at)
          returning id into claimed;
          answer := answer || jsonb_build_object('id', claimed, 'kind', 'checkins', 'phones', person.phones, 'people', people);
        end if;
      end if;
    end if;

    -- People: Sunday from 10 to 12. The week before counts for those who weren't named for it.
    if person.people and extract(isodow from clock) = 7 and clock::time >= '10:00' and clock::time < '12:00'
      and not exists (select 1 from public.notifications sent where sent.user_id = person.user_id and sent.kind = 'people' and sent.local_date = today)
      -- Two a week at most: after a fresh start on Monday there is only room for the person's own week.
      and not exists (select 1 from public.notifications sent where sent.user_id = person.user_id and sent.kind = 'restart' and sent.local_date > today - 7)
    then
      select jsonb_agg(jsonb_build_object('user_id', done.user_id, 'name', done.name, 'week', done.week) order by done.week desc, done.name)
      into people
      from (
        select followed.user_id, coalesce(nullif(btrim(profiles.display_name), ''), 'Someone') as name,
          public.followed_week_completed(person.user_id, followed.user_id, p_at) as week
        from public.followed_people(person.user_id) followed
        left join public.profiles profiles on profiles.user_id = followed.user_id
      ) done
      where done.week is not null
        and not exists (
          select 1 from public.notifications sent
          where sent.user_id = person.user_id and sent.kind = 'people'
            and sent.about -> 'people' @> jsonb_build_array(jsonb_build_object('user_id', done.user_id, 'week', done.week))
        )
        and not exists (
          select 1 from public.cheers cheers
          where cheers.from_user_id = person.user_id and cheers.to_user_id = done.user_id and cheers.for_day between done.week and done.week + 6
        );
      if people is not null then
        insert into public.notifications (user_id, kind, local_date, about)
        values (person.user_id, 'people', today, public.without_names(people))
        returning id into claimed;
        answer := answer || jsonb_build_object('id', claimed, 'kind', 'people', 'phones', person.phones, 'people', people);
      end if;
    end if;

    -- The week: the board's own Sunday, from 19 to 21 on its clock.
    if person.week then
      select devices.id, devices.in_app, dates.today
      into board
      from public.device_memberships owners
      join public.devices devices on devices.id = owners.device_id
      left join public.boards boards on boards.id = devices.board_id
      cross join lateral (
        select public.logical_local_date_for_timestamp(p_at, devices.timezone, devices.day_reset_time) as today,
          public.wall_clock(p_at, devices.timezone)::time as clock
      ) dates
      cross join lateral public.board_week(devices.id, dates.today - 6) week
      where owners.user_id = person.user_id and owners.role = 'owner' and owners.status = 'approved'
        and extract(isodow from dates.today) = 7
        and dates.clock >= '19:00' and dates.clock < '21:00'
        and week.goal = week.days + 1
        -- A press that hasn't reached us would make this a false alarm.
        and (devices.in_app or devices.last_seen_at >= p_at - interval '10 minutes')
        and not exists (
          select 1 from public.device_day_states states
          where states.device_id = devices.id and states.local_date = dates.today and states.is_done
            and states.history_era = coalesce(boards.active_history_era, 1)
        )
        -- In use at all: with a goal of one day every empty week is one press away.
        and exists (
          select 1 from public.device_day_states states
          where states.device_id = devices.id and states.is_done and states.local_date >= dates.today - 14
            and states.history_era = coalesce(boards.active_history_era, 1)
        )
      order by devices.id
      limit 1;
      -- Two in a row that led to no press: it doesn't help this person. Quiet for eight weeks.
      -- A press counts here for whichever habit was on that day.
      if found and (
        select count(*) filter (where not exists (
          select 1 from public.device_day_states states
          join public.device_memberships owners on owners.device_id = states.device_id and owners.role = 'owner'
          where owners.user_id = person.user_id and states.is_done and states.local_date = latest.local_date
        ))
        from (
          select sent.local_date from public.notifications sent
          where sent.user_id = person.user_id and sent.kind = 'week' and sent.local_date >= board.today - 56
            and sent.local_date < board.today
          order by sent.local_date desc
          limit 2
        ) latest
      ) < 2 then
        insert into public.notifications (user_id, kind, local_date) values (person.user_id, 'week', board.today)
        on conflict do nothing returning id into claimed;
        if found then
          answer := answer || jsonb_build_object('id', claimed, 'kind', 'week', 'phones', person.phones, 'device_id', board.id, 'in_app', board.in_app);
        end if;
      end if;
    end if;

    -- A way back: Monday from 9 to 11, once for each pause of 14 to 60 days.
    if person.restart and extract(isodow from clock) = 1 and clock::time >= '09:00' and clock::time < '11:00' then
      select last.day, last.device_id, devices.in_app
      into board
      from (
        select states.local_date as day, states.device_id
        from public.device_day_states states
        join public.device_memberships owners
          on owners.device_id = states.device_id and owners.role = 'owner' and owners.status = 'approved'
        join public.devices habits on habits.id = states.device_id
        left join public.boards boards on boards.id = habits.board_id
        where owners.user_id = person.user_id and states.is_done
          -- Only the habit that is on now.
          and states.history_era = coalesce(boards.active_history_era, 1)
        order by states.local_date desc
        limit 1
      ) last
      join public.devices devices on devices.id = last.device_id;
      if found and board.day between today - 60 and today - 14
        and not exists (
          select 1 from public.notifications sent
          where sent.user_id = person.user_id and sent.kind = 'restart' and sent.local_date > board.day
        )
        -- A board that is away keeps its days to itself.
        and (board.in_app or exists (
          select 1 from public.devices devices where devices.id = board.device_id and devices.last_seen_at >= p_at - interval '10 minutes'
        ))
      then
        insert into public.notifications (user_id, kind, local_date) values (person.user_id, 'restart', today)
        returning id into claimed;
        answer := answer || jsonb_build_object('id', claimed, 'kind', 'restart', 'phones', person.phones, 'device_id', board.device_id, 'in_app', board.in_app);
      end if;
    end if;
  end loop;

  return answer;
end;
$$;

-- The pass in use, while it is good for long enough.
create function public.get_notification_pass(p_key_id text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select kept.pass from public.notification_pass kept where kept.key_id = p_key_id and kept.made_at > now() - interval '40 minutes';
$$;

create function public.keep_notification_pass(p_key_id text, p_pass text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.notification_pass (key_id, pass) values (p_key_id, p_pass)
  on conflict (id) do update set key_id = excluded.key_id, pass = excluded.pass, made_at = now();
$$;

-- Apple says that these phones have no AddOne any more.
create function public.drop_notification_phones(p_tokens text[])
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.notification_phones phones where phones.token = any (p_tokens);
$$;

revoke all on function
  public.register_notification_phone(text, text, boolean, text),
  public.forget_notification_phone(text),
  public.get_notification_choices(),
  public.set_notification_choices(boolean, boolean, boolean, boolean, boolean, boolean),
  public.wall_clock(timestamptz, text),
  public.board_week(uuid, date),
  public.followed_people(uuid),
  public.followed_checked_in(uuid, uuid, timestamptz),
  public.without_names(jsonb),
  public.followed_week_completed(uuid, uuid, timestamptz),
  public.followed_goal_day(uuid, uuid, date),
  public.light_cheer(uuid, uuid),
  public.send_cheers(uuid[]),
  public.claim_notifications(timestamptz),
  public.get_notification_pass(text),
  public.keep_notification_pass(text, text),
  public.drop_notification_phones(text[])
from public, anon, authenticated;
grant execute on function
  public.register_notification_phone(text, text, boolean, text),
  public.forget_notification_phone(text),
  public.get_notification_choices(),
  public.set_notification_choices(boolean, boolean, boolean, boolean, boolean, boolean)
to authenticated;
grant execute on function
  public.claim_notifications(timestamptz),
  public.get_notification_pass(text),
  public.keep_notification_pass(text, text),
  public.drop_notification_phones(text[])
to service_role;

-- A deletion request blanks a person at once; the account itself goes days later.
create function public.forget_notifications_of_deleted_account()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status in ('pending', 'in_review') then
    delete from public.notification_phones where user_id = new.user_id;
    delete from public.notification_choices where user_id = new.user_id;
    delete from public.notifications where user_id = new.user_id;
    delete from public.cheers where from_user_id = new.user_id or to_user_id = new.user_id;
  end if;
  return null;
end;
$$;
revoke all on function public.forget_notifications_of_deleted_account() from public, anon, authenticated;
create trigger forget_notifications_of_deleted_account
after insert or update on public.account_deletion_requests
for each row execute function public.forget_notifications_of_deleted_account();

-- Cheers are part of People, and go with it.
do $$
declare
  body text := pg_get_functiondef('public.community_switch_functions()'::regprocedure);
  last_name constant text := $name$'search_community_boards'$name$;
begin
  if (length(body) - length(replace(body, last_name, ''))) / length(last_name) <> 1 then
    raise exception 'community_switch_functions is not the version this migration changes.';
  end if;
  execute replace(body, last_name, last_name || $name$, 'send_cheers'$name$);
end;
$$;
select public.apply_community_switch();

commit;
