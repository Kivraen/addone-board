begin;
set local lock_timeout = '5s';

-- Three small things about nudges and cheers.
-- * A friend who is blocked, reported or turned off while their light blinks leaves the board, and the others go on.
--   The light keeps its name, so after a press it doesn't come back (docs: "apply_board_art with nudge").
-- * A friend's picture ends with the board's day also on the nights the clocks change.
-- * Who was told of a friend's cheers for a day isn't told again when that friend cheers it once more.

-- When a place's clocks show this. Counted twice, because the first count may cross the night they change.
create function public.when_clock_shows(p_local timestamp, p_after timestamptz, p_timezone text)
returns timestamptz
language sql
stable
set search_path = public
as $$
  select first.at + (p_local - public.wall_clock(first.at, p_timezone))
  from (select p_after + (p_local - public.wall_clock(p_after, p_timezone)) as at) first;
$$;
revoke all on function public.when_clock_shows(timestamp, timestamptz, text) from public, anon, authenticated;

do $$
declare
  change text[];
  body text;
begin
  foreach change slice 1 in array array[
    ['public.nudge_blinks(uuid,timestamptz)', $a$p_at + (max(waiting.for_day) + 1 + nudged.day_reset_time - public.wall_clock(p_at, nudged.timezone)) as until$a$,
      $b$public.when_clock_shows(max(waiting.for_day) + 1 + nudged.day_reset_time, p_at, nudged.timezone) as until$b$],
    ['public.play_nudges(uuid)', $a$  wanted jsonb;
begin$a$, $b$  wanted jsonb;
  shown jsonb;
begin$b$],
    ['public.play_nudges(uuid)', $a$      -- One on its way is for a nudge that no longer counts: it would bring that friend's color.
      update public.device_commands commands
      set status = 'cancelled', last_error = 'Its nudge no longer counts.'
      where commands.device_id = board.id and commands.request_key like 'nudge:%' and commands.status in ('queued', 'delivered');
      return false;
    end if;$a$, $b$      select commands.payload -> 'nudge' into shown from public.device_commands commands
      where commands.device_id = board.id and commands.request_key like 'nudge:%' and commands.status = 'applied'
      order by commands.requested_at desc limit 1;
      -- It still blinks, also for somebody who doesn't count any more: again, for the others only.
      if not (seen.settings ? 'nudge' and coalesce(seen.settings -> 'nudge' ->> 'id' = shown ->> 'id', false)
        and coalesce(jsonb_array_length(shown -> 'colors'), 0) > least(cardinality(friends), 4)) then
        -- One on its way is for a nudge that no longer counts: it would bring that friend's color.
        update public.device_commands commands
        set status = 'cancelled', last_error = 'Its nudge no longer counts.'
        where commands.device_id = board.id and commands.request_key like 'nudge:%' and commands.status in ('queued', 'delivered');
        return false;
      end if;
      newest := (shown ->> 'id')::uuid;
    end if;$b$],
    ['public.play_waiting_nudges()', $a$        or (seen.settings ? 'nudge' or exists ($a$, $b$        or seen.settings ? 'nudge' and (
          select jsonb_array_length(commands.payload -> 'nudge' -> 'colors') from public.device_commands commands
          where commands.device_id = devices.id and commands.request_key like 'nudge:%' and commands.status = 'applied'
          order by commands.requested_at desc limit 1
        ) > (
          select count(*) from public.device_memberships owners
          cross join lateral public.waiting_nudges(owners.user_id, now()) waiting
          where owners.device_id = devices.id and owners.role = 'owner' and owners.status = 'approved' and waiting.device_id = devices.id
            and not exists (
              select 1
              from public.device_memberships viewers
              join public.device_memberships senders
                on senders.device_id = viewers.device_id and senders.role = 'owner' and senders.status = 'approved' and senders.user_id = waiting.from_user_id
              where viewers.user_id = owners.user_id and viewers.role = 'viewer' and viewers.status = 'approved' and not viewers.celebration_enabled
            )
        )
        or (seen.settings ? 'nudge' or exists ($b$],
    ['public.cheer_people(uuid[],date[],uuid[],integer)', $a$week_start, color, times)$a$, $b$week_start, color, times, told)$b$],
    ['public.cheer_people(uuid[],date[],uuid[],integer)', $a$100, a_day))$a$, $b$100, a_day),
      is_again and exists (select 1 from public.cheers told where told.from_user_id = me and told.to_user_id = person and told.for_day = day and told.told))$b$]
  ] loop
    body := pg_get_functiondef(change[1]::regprocedure);
    if length(body) - length(replace(body, change[2], '')) <> length(change[2]) then
      raise exception '% is not the version this migration changes: %', change[1], change[2];
    end if;
    execute replace(body, change[2], change[3]);
  end loop;
end;
$$;

commit;
