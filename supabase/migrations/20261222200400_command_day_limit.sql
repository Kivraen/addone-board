-- A limit on what one board's commands may store in 24 hours.
--
-- The hourly limit (20261214100000) doesn't count cancelled commands, and a
-- repeated request cancels the one before it. So one owner could store
-- thousands of 12 KB commands in seconds and fill the database for everyone.
-- Now at most 1,000 commands and 1 MB per board in 24 hours, cancelled ones
-- included. The 1 MB counts the request key too, and a client that writes
-- straight into the table can't set the status, error text or times.
-- Resetting a board or changing its Wi-Fi stays possible on a full day, with a
-- small limit of its own: 50 of each kind, 1 KB per request.
-- Starting a new habit (reset_history) is limited to 50 a day as well: each one
-- keeps its own days and backup.
-- Everything else in the function is unchanged.

begin;

create or replace function public.enforce_device_command_payload_limit()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  max_pending_per_device constant integer := 32;
  max_requested_per_device_per_hour constant integer := 120;
  max_rows_per_device_per_day constant integer := 1000;
  max_bytes_per_device_per_day constant bigint := 1000000;
  max_resets_per_device_per_day constant integer := 50;
  max_reset_payload_bytes constant integer := 1000;
  rows_today bigint;
  bytes_today bigint;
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
      new.status := 'queued';
      new.last_error := null;
      new.delivered_at := null;
      new.applied_at := null;
      new.failed_at := null;
    end if;

    for_client := current_user in ('anon', 'authenticated')
      or coalesce(request_role, '') in ('anon', 'authenticated');

    if not for_client then
      return new;
    end if;

    -- Phase B: the gateway's per-account fairness keys on this column.
    new.requested_by_user_id := auth.uid();

    perform pg_advisory_xact_lock(hashtextextended('addone.device-commands.' || new.device_id::text, 0));

    -- What is stored, replaced (cancelled) commands included: those do not
    -- count below, so repeating one request could fill the database.
    select count(*), coalesce(sum(octet_length(commands.payload::text) + coalesce(octet_length(commands.request_key), 0)), 0)
    into rows_today, bytes_today
    from public.device_commands commands
    where commands.device_id = new.device_id
      and commands.requested_at > now() - interval '24 hours';

    if new.kind in ('factory_reset', 'enter_wifi_recovery') then
      if octet_length(new.payload::text) > max_reset_payload_bytes then
        raise exception 'Device command payload is too large.'
          using errcode = '22001';
      end if;

      if (
        select count(*)
        from public.device_commands commands
        where commands.device_id = new.device_id
          and commands.kind = new.kind
          and commands.requested_at > now() - interval '24 hours'
      ) >= max_resets_per_device_per_day then
        raise exception 'Too many commands were sent to this board today. Try again tomorrow.';
      end if;
    elsif rows_today >= max_rows_per_device_per_day
      or bytes_today + octet_length(new.payload::text) + coalesce(octet_length(new.request_key), 0) > max_bytes_per_device_per_day
    then
      raise exception 'Too many commands were sent to this board today. Try again tomorrow.';
    end if;

    -- Every history reset starts a new history with its own days and backup.
    if new.kind = 'reset_history' and (
      select count(*)
      from public.device_commands commands
      where commands.device_id = new.device_id
        and commands.kind = new.kind
        and commands.requested_at > now() - interval '24 hours'
    ) >= max_resets_per_device_per_day then
      raise exception 'Too many commands were sent to this board today. Try again tomorrow.';
    end if;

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

commit;
