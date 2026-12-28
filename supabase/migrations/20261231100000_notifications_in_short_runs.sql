begin;

-- One run of the notifications ends by itself after a few seconds.
--
-- A request may take 8 seconds. One that takes longer is stopped and loses
-- everything it had claimed, so with many phones a whole Sunday would pass
-- without a message, at every run anew. Now a run stops at `run_ms` and answers
-- those it got to; the next one, minutes later, goes on. The order changes each
-- time, so nobody is always among the last.
--
-- It also needs about a third of the time: what a followed person did is worked
-- out once instead of three times, and the answer is no longer copied for each
-- entry. Who gets what, and when, is the same.
--
-- Way back: the function as 20261230100000 left it. The column can stay.

alter table public.notification_settings add column if not exists run_ms integer not null default 4000 check (run_ms between 0 and 6000);

create or replace function public.claim_notifications(p_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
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
  -- Gathered as a list: adding to a jsonb copies all of it each time.
  answer jsonb[] := '{}';
  until timestamptz;
begin
  -- Also while they are switched off: what the privacy policy promises.
  delete from public.notifications where claimed_at < p_at - interval '120 days';
  delete from public.cheers where created_at < p_at - interval '120 days';
  delete from public.notification_phones where seen_at < p_at - interval '180 days';

  if not (select settings.enabled from public.notification_settings settings) then
    return '[]'::jsonb;
  end if;
  -- One run at a time; the next comes in a few minutes.
  if not pg_try_advisory_xact_lock(hashtextextended('addone.notifications', 0)) then
    return '[]'::jsonb;
  end if;

  select clock_timestamp() + settings.run_ms * interval '1 millisecond' into until from public.notification_settings settings;

  for person in
    select
      phones.user_id,
      (array_agg(phones.timezone order by phones.seen_at desc))[1] as timezone,
      jsonb_agg(jsonb_build_object('token', phones.token, 'app', phones.app, 'sandbox', phones.sandbox)) as phones,
      coalesce(bool_and(choices.week), true) as week,
      coalesce(bool_and(choices.people), true) as people,
      coalesce(bool_and(choices.cheer), true) as cheer,
      coalesce(bool_and(choices.restart), true) as restart,
      coalesce(bool_and(choices.followers), true) as followers,
      coalesce(bool_and(choices.checkins), false) as checkins
    from public.notification_phones phones
    left join public.notification_choices choices on choices.user_id = phones.user_id
    group by phones.user_id
    -- Nobody is always among the last.
    order by random()
  loop
    clock := public.wall_clock(p_at, person.timezone);
    today := clock::date;

    -- Cheers: by day, gathered, at most one notification a day.
    if clock::time >= '08:00' and clock::time < '21:30' then
      if person.cheer and (select settings.cheers from public.notification_settings settings) then
        -- An old one is no news to somebody who allows notifications only now.
        select array_agg(untold.id) into waiting
        from public.cheers untold
        where untold.to_user_id = person.user_id and not untold.told and not untold.seen and untold.created_at > p_at - interval '2 days'
          and not public.community_blocked_between(untold.from_user_id, person.user_id);
        select jsonb_agg(jsonb_build_object('name', coalesce(nullif(btrim(profiles.display_name), ''), 'Someone')) order by cheers.since)
        into cheered
        from (
          -- Each person once, however often they cheered.
          select untold.from_user_id, min(untold.created_at) as since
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
        -- Worked out once for each person, before anything is asked of it.
        with done as materialized (
          select followed.user_id, coalesce(nullif(btrim(profiles.display_name), ''), 'Someone') as name,
            public.followed_checked_in(person.user_id, followed.user_id, p_at) as day
          from public.followed_people(person.user_id) followed
          left join public.profiles profiles on profiles.user_id = followed.user_id
        )
        select jsonb_agg(jsonb_build_object('user_id', done.user_id, 'name', done.name, 'day', done.day) order by done.name)
        into people
        from done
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
      with done as materialized (
        select followed.user_id, coalesce(nullif(btrim(profiles.display_name), ''), 'Someone') as name,
          public.followed_week_completed(person.user_id, followed.user_id, p_at) as week
        from public.followed_people(person.user_id) followed
        left join public.profiles profiles on profiles.user_id = followed.user_id
      )
      select jsonb_agg(jsonb_build_object('user_id', done.user_id, 'name', done.name, 'week', done.week) order by done.week desc, done.name)
      into people
      from done
      where done.week is not null
        and not exists (
          select 1 from public.notifications sent
          where sent.user_id = person.user_id and sent.kind = 'people'
            and sent.about -> 'people' @> jsonb_build_array(jsonb_build_object('user_id', done.user_id, 'week', done.week))
        )
        and not exists (
          select 1 from public.cheers cheers
          where cheers.from_user_id = person.user_id and cheers.to_user_id = done.user_id and cheers.week_start = done.week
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

    -- The rest has its turn at the next run. Everybody here is claimed, and nobody else.
    exit when clock_timestamp() >= until;
  end loop;

  return to_jsonb(answer);
end;
$$;

commit;
