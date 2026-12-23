begin;

-- R2 (board identity), Phase A: a bound on how many commands one board can
-- have waiting. With open registration any account can own a board, and an
-- owner can insert into device_commands directly (policy
-- device_commands_insert_for_owner) as well as through queue_device_command.
-- The guard is the existing trigger on the table (20261212108000), so every
-- path, app RPCs and service-role paths included, meets the same rule.
--
-- An insert made for a client (the request's role, or the current role, is
-- anon or authenticated) is refused when the board already has
--   * 32 unfinished commands (queued or delivered) requested in the last
--     24 hours, or
--   * 120 commands, not counting cancelled ones, requested in the last hour.
-- queue_device_command supersedes a queued command of the same kind by
-- cancelling it, so a normal board has a handful waiting at most, and normal
-- use (a few commands a minute) is far below 120 an hour.
--
-- factory_reset and enter_wifi_recovery, the ways out for an owner whose
-- board is stuck or being released, do not count against the 32: a full
-- queue never blocks them. For a client a board can have at most one
-- unfinished command of each of these kinds requested in the last 15
-- minutes (queue_device_command cancels a queued one of the same kind before
-- it inserts, so a second tap in the app replaces the first; only a direct
-- insert, or a second request within 15 minutes of one already delivered, is
-- refused). An older one does not block: a board that reset or entered
-- recovery before acknowledging leaves its row delivered until the 7-day
-- purge. They count towards the hourly limit.
--
-- Never limited: inserts not made for a client (service role, cron,
-- migrations), such as queue_factory_reset_for_user_devices run by the
-- nightly account deletion job.
-- The 24-hour window means an old pile (rows from before this migration, or
-- a board that has been offline for days) does not lock the board. Nothing
-- expires or purges queued commands: purge_aged_device_commands
-- (20260419200000) deletes only finished rows older than 7 days.
--
-- A client cannot back-date a command to slip under the counts:
-- requested_at is set to now() on its inserts.
--
-- Concurrent inserts for one board are serialised with a transaction-level
-- advisory lock on the device id, so the count and the insert cannot
-- interleave.

create or replace function public.enforce_device_command_payload_limit()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  max_pending_per_device constant integer := 32;
  max_requested_per_device_per_hour constant integer := 120;
  request_role text := coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
    nullif(current_setting('request.jwt.claim.role', true), '')
  );
  for_client boolean;
begin
  if octet_length(new.payload::text) > 12000 then
    raise exception 'Device command payload is too large.'
      using errcode = '22001';
  end if;

  if tg_op = 'INSERT' then
    if current_user in ('anon', 'authenticated') then
      new.requested_at := now();
    end if;

    for_client := current_user in ('anon', 'authenticated')
      or coalesce(request_role, '') in ('anon', 'authenticated');

    if not for_client then
      return new;
    end if;

    perform pg_advisory_xact_lock(hashtextextended('addone.device-commands.' || new.device_id::text, 0));

    if new.kind in ('factory_reset', 'enter_wifi_recovery') then
      if exists (
        select 1
        from public.device_commands commands
        where commands.device_id = new.device_id
          and commands.kind = new.kind
          and commands.status in ('queued', 'delivered')
          and commands.requested_at > now() - interval '15 minutes'
      ) then
        raise exception 'This request is already on its way to this board.';
      end if;
    elsif (
      select count(*)
      from public.device_commands commands
      where commands.device_id = new.device_id
        and commands.status in ('queued', 'delivered')
        and commands.requested_at > now() - interval '24 hours'
    ) >= max_pending_per_device then
      raise exception 'This board already has too many commands waiting. Try again once it has caught up.';
    end if;

    if (
      select count(*)
      from public.device_commands commands
      where commands.device_id = new.device_id
        and commands.status <> 'cancelled'
        and commands.requested_at > now() - interval '1 hour'
    ) >= max_requested_per_device_per_hour then
      raise exception 'Too many commands were sent to this board in the last hour. Try again later.';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_device_command_payload_limit() from public, anon, authenticated;

commit;
