begin;
set local lock_timeout = '5s';

-- A cheer that meets a friend's check-in on the board.
--
-- While a friend's check-in shows there, the board refuses to play a cheer, and
-- after a refusal it was left alone for an hour. Now a cheer waits until the
-- check-in is over, and after this one refusal (setup or a lost clock can be
-- the reason, too) it is tried again after a minute. It counts as a show, so a
-- board that keeps refusing is asked less and less. Every other failure keeps
-- the hour.
--
-- Way back: the text of cheer_must_wait in 20270113100000_cheer_shows.sql.

create or replace function public.cheer_must_wait(p_device_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
      -- As long as the board shows it: there and back, and the time between. Not taken yet: it can come for a minute.
      select 1 from public.device_commands flashes
      where flashes.device_id = p_device_id and flashes.kind = 'play_friend_celebration'
        and flashes.requested_at > now() - interval '3 minutes'
        and case flashes.status
          when 'applied' then coalesce(flashes.applied_at, flashes.requested_at) + interval '1 second' * (3
            + case when flashes.payload ->> 'dwell_seconds' ~ '^[0-9]{1,2}$' then (flashes.payload ->> 'dwell_seconds')::integer else 15 end
            + case flashes.payload ->> 'transition_speed' when 'even_slower' then 25 when 'slow' then 10 else 4 end) > now()
          when 'failed' then false
          when 'cancelled' then false
          else flashes.requested_at > now() - interval '1 minute' end
    )
    or count(*) filter (where shows.is_busy and shows.requested_at > now() - interval '1 minute') > 0
    or count(*) filter (where shows.status in ('failed', 'cancelled') and not shows.is_busy and shows.an_hour
      or shows.status not in ('applied', 'failed', 'cancelled') and shows.an_hour and shows.requested_at < now() - interval '2 minutes') > 0
    or count(shows.id) >= 100
    or coalesce(max(shows.requested_at) > now() - greatest(settings.cheer_pause, case
      when count(shows.id) >= 40 then interval '30 minutes'
      when count(*) filter (where shows.an_hour) >= 10 then interval '5 minutes'
      when count(*) filter (where shows.an_hour) >= 5 then interval '1 minute'
      else interval '0' end), false)
  from public.notification_settings settings
  left join lateral (
    select commands.id, commands.status, commands.requested_at, commands.requested_at > now() - interval '1 hour' as an_hour,
      -- The words of the firmware (firmware_art.cpp).
      commands.status = 'failed' and coalesce(commands.last_error, '') like 'The board can''t show art right now%' as is_busy
    from public.device_commands commands
    where commands.device_id = p_device_id and commands.kind = 'apply_board_art' and commands.request_key like 'cheer:%'
      and commands.requested_at > now() - interval '1 day'
  ) shows on true
  group by settings.cheer_pause;
$$;

commit;
