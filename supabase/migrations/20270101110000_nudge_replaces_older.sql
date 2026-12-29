begin;
set local lock_timeout = '5s';

-- A nudge command that a board never answered stayed open: taken later, it
-- could bring the light back after the press, or start it after nudges were
-- turned off. Now only the newest one is ever open.

create or replace function public.play_nudges(p_device_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  board public.devices;
  owner uuid;
  seen record;
  friends integer[];
  newest uuid;
  latest timestamptz;
  day date;
  wanted jsonb;
begin
  select devices.* into board from public.devices devices
  where devices.id = p_device_id
    and not devices.in_app
    and devices.last_seen_at >= now() - interval '2 minutes'
  -- Somebody is changing this board just now, maybe waiting for its lock: at the next run.
  for key share skip locked;
  if not found then
    return false;
  end if;
  select owners.user_id into owner from public.device_memberships owners
  where owners.device_id = board.id and owners.role = 'owner' and owners.status = 'approved';

  -- What the board reported last, of the habit it has now.
  select snapshots.day_log, snapshots.settings into seen
  from public.device_runtime_snapshots snapshots
  left join public.boards boards on boards.id = board.board_id
  where snapshots.device_id = board.id
    and greatest(snapshots.created_at, coalesce(snapshots.generated_at, snapshots.created_at))
        >= coalesce(greatest(board.last_factory_reset_at, boards.history_era_started_at, board.carries_board_since), '-infinity'::timestamptz)
    and board.recovery_state is distinct from 'recovering'
    and snapshots.revision > coalesce(board.took_over_at_revision, -1)
  order by snapshots.revision desc, snapshots.created_at desc
  limit 1;
  if not found or coalesce(seen.settings ->> 'art_caps', '') !~ '^([2-9]|[1-9][0-9]{1,2})$' then
    return false;
  end if;

  -- Each friend has one a day. Not of those whose flashes are turned off for this person.
  select array_agg(waiting.color::integer order by waiting.created_at), (array_agg(waiting.id order by waiting.created_at desc))[1], max(waiting.created_at), max(waiting.for_day)
  into friends, newest, latest, day
  from public.waiting_nudges(owner, now()) waiting
  where waiting.device_id = board.id
    and board.flash_for_following
    and not exists (
      select 1
      from public.device_memberships viewers
      join public.device_memberships senders
        on senders.device_id = viewers.device_id and senders.role = 'owner' and senders.status = 'approved' and senders.user_id = waiting.from_user_id
      where viewers.user_id = owner and viewers.role = 'viewer' and viewers.status = 'approved' and not viewers.celebration_enabled
    );
  if friends is null then
    -- One that is on its way may light up later, or has and the report isn't here yet.
    if not seen.settings ? 'nudge' and not exists (
      select 1 from public.device_commands commands
      where commands.device_id = board.id and commands.request_key like 'nudge:%' and commands.status in ('queued', 'delivered') and commands.payload <> '{"nudge": false}'
    ) then
      return false;
    end if;
    wanted := 'false';
  else
    if exists (
      select 1 from public.device_commands commands
      where commands.device_id = board.id and commands.request_key like 'nudge:%' and commands.status = 'applied' and commands.requested_at >= latest
    ) then
      return false;
    end if;
    -- The board is still in yesterday, or already in tomorrow.
    if (seen.day_log ->> 'end')::date is distinct from day then
      return false;
    end if;
    wanted := jsonb_build_object(
      'id', newest,
      -- The board ends it by itself with its own next day. An hour more, for the night the clocks change.
      'until', to_char(timezone('UTC', date_trunc('second', now()) + (day + 1 + board.day_reset_time - date_trunc('second', public.wall_clock(now(), board.timezone))) + interval '1 hour'), 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      -- As in a cheer.
      'colors', (select jsonb_agg((array['ff3296', 'ff9632', 'c8ff32', '32ffc8'])[color + 1] order by place) from unnest(friends[1:4]) with ordinality as colors(color, place)),
      -- From one pulse to the next, as in lib/nudge-picture.ts.
      'beat_ms', (array[2800, 1500, 900, 600])[least(cardinality(friends), 4)]
    );
  end if;

  -- The same one, refused or never taken, isn't repeated at once.
  if exists (
    select 1 from public.device_commands commands
    where commands.device_id = board.id and commands.request_key like 'nudge:%' and commands.status in ('queued', 'delivered', 'failed')
      and commands.payload -> 'nudge' = wanted and commands.requested_at > now() - interval '2 minutes'
  ) then
    return false;
  end if;
  -- Only the newest counts: an older one would bring the light back after a press. If the board took it after all, its answer still says so.
  update public.device_commands commands
  set status = 'cancelled', last_error = 'Superseded by a newer nudge.'
  where commands.device_id = board.id and commands.request_key like 'nudge:%' and commands.status in ('queued', 'delivered');
  -- The limits of a board's commands count what an app sends. Well below them, so that its owner never waits for this.
  if (
    select count(*) filter (where commands.status in ('queued', 'delivered') and commands.requested_at > now() - interval '24 hours') >= 10
      or count(*) filter (where commands.status <> 'cancelled' and commands.requested_at > now() - interval '1 hour') >= 60
    from public.device_commands commands
    where commands.device_id = board.id and commands.requested_at > now() - interval '24 hours'
  ) then
    return false;
  end if;

  begin
    insert into public.device_commands (device_id, kind, payload, requested_by_user_id, request_key)
    values (board.id, 'apply_board_art', jsonb_build_object('nudge', wanted), null, 'nudge:' || gen_random_uuid()::text);
  exception when raise_exception then
    -- The board's queue is full: later.
    return false;
  end;
  return true;
end;
$$;

create or replace function public.play_waiting_nudges()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  board uuid;
  played integer := 0;
begin
  -- One run at a time.
  if not pg_try_advisory_xact_lock(hashtextextended('addone.waiting-nudges', 0)) then
    return 0;
  end if;
  -- Fifty at most: their commands wait until the end of this. The others have their turn at the next run.
  for board in
    select devices.id
    from public.devices devices
    cross join lateral (
      select snapshots.settings from public.device_runtime_snapshots snapshots
      where snapshots.device_id = devices.id
      order by snapshots.revision desc, snapshots.created_at desc
      limit 1
    ) seen
    where not devices.in_app and devices.last_seen_at >= now() - interval '2 minutes'
      and coalesce(seen.settings ->> 'art_caps', '') ~ '^([2-9]|[1-9][0-9]{1,2})$'
      and (
        devices.flash_for_following and exists (
          select 1 from public.nudges nudges
          where nudges.board_id = devices.board_id and nudges.created_at > now() - interval '1 day' and not nudges.reported
            and nudges.for_day = public.board_open_day(devices.id, now())
            and not exists (
              select 1 from public.device_commands commands
              where commands.device_id = devices.id and commands.request_key like 'nudge:%' and commands.status = 'applied' and commands.requested_at >= nudges.created_at
            )
        )
        or (seen.settings ? 'nudge' or exists (
          select 1 from public.device_commands commands
          where commands.device_id = devices.id and commands.request_key like 'nudge:%' and commands.status in ('queued', 'delivered') and commands.payload <> '{"nudge": false}'
        )) and (not devices.flash_for_following or not exists (
          select 1 from public.device_memberships owners
          cross join lateral public.waiting_nudges(owners.user_id, now()) waiting
          where owners.device_id = devices.id and owners.role = 'owner' and owners.status = 'approved' and waiting.device_id = devices.id
        ))
      )
    order by random()
    limit 50
  loop
    if pg_try_advisory_xact_lock(hashtextextended('addone.device-commands.' || board::text, 0)) and public.play_nudges(board) then
      played := played + 1;
    end if;
  end loop;
  -- Switched off, it still ends what blinks.
  if played = 0 and not (select settings.enabled and (settings.nudges or cardinality(settings.nudge_trial) > 0) from public.notification_settings settings) then
    return null;
  end if;
  return played;
end;
$$;

commit;
