begin;

-- R1 (rebuild plan): bound the size of a queued device command.
--
-- The firmware receives a command in a 12288-byte buffer (MQTT buffer and
-- JSON document floor in firmware/src/realtime_client.cpp, command pull
-- document in firmware/src/cloud_client.cpp). A larger command can never be
-- delivered; it only sits in the queue and is re-sent. Owners can insert
-- rows into device_commands directly (policy device_commands_insert_for_owner)
-- as well as through queue_device_command, so the bound is a trigger on the
-- table and covers both.
--
-- 12000 bytes of payload text leaves room for the envelope. The largest
-- commands the app produces are far below it: a history draft that changes
-- all 147 visible days is about 7 KB, and a board restore with the largest
-- settings object upload_device_runtime_snapshot accepts (8192 bytes) is
-- about 10 KB.

create or replace function public.enforce_device_command_payload_limit()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if octet_length(new.payload::text) > 12000 then
    raise exception 'Device command payload is too large.'
      using errcode = '22001';
  end if;

  return new;
end;
$$;

revoke all on function public.enforce_device_command_payload_limit() from public, anon, authenticated;

drop trigger if exists device_commands_payload_limit on public.device_commands;

-- Rows already in the table are not re-checked: the trigger fires for new
-- rows and for a change to the payload only.
create trigger device_commands_payload_limit
before insert or update of payload on public.device_commands
for each row
execute function public.enforce_device_command_payload_limit();

-- For the gateway: mark a queued command it can prove it cannot send (for
-- example one queued before the limit above existed). Only a command that is
-- still queued is touched, so a command the board already received or
-- answered is never overwritten. Returns whether a row changed.
create or replace function public.fail_unsendable_device_command(
  p_command_id uuid,
  p_reason text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_reason text := left(
    coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'The command could not be sent to the board.'),
    500
  );
  changed_count integer := 0;
begin
  if p_command_id is null then
    return false;
  end if;

  update public.device_commands commands
  set
    status = 'failed',
    failed_at = now(),
    last_error = normalized_reason
  where commands.id = p_command_id
    and commands.status = 'queued';

  get diagnostics changed_count = row_count;

  return changed_count > 0;
end;
$$;

revoke all on function public.fail_unsendable_device_command(uuid, text) from public, anon, authenticated;
grant execute on function public.fail_unsendable_device_command(uuid, text) to service_role;

commit;
