-- Art after a check-in, part 2 of 2: sending the owner's choice to the board.
--
-- After a check-in a board can play an animation and then show art, a clock or
-- a number until the next day, or for 1 to 60 minutes. The board keeps the choice and one piece of
-- art, plays both by itself and reports the choice in its snapshot
-- (settings.art). The server stores neither: it checks what the owner sends
-- and queues it.
--
-- send_board_art_from_app(p_device_id, p_choice) takes, each one optional:
--   show     'off', 'clock', 'number' or 'piece'
--   minutes  1 to 60, or 0 for until the next day
--   day, goal, extra   the press animations: 0 surprise, 255 none, else a number
--   tone     0 to 3; hour12  true or false
--   piece, data        a piece's name and its pictures, only together
--   try      plays it for 10 seconds and keeps nothing
--   stop     ends what plays now, alone
-- try and stop run out after 60 seconds, so an offline board doesn't play them
-- hours later. A choice the board has not picked up yet travels with the newer
-- one, as with settings: else a new piece would be lost when the minutes
-- change right after it.
--
-- Only a board that reports art_caps >= 1 gets this command. Size, number and
-- bytes per day are held by the table's own triggers, as for every command.
--
-- Way back: drop function public.send_board_art_from_app(uuid, jsonb);
-- drop function public.board_art_data_is_valid(text); the enum value stays,
-- unused.

begin;

-- One piece, base64url without padding: byte 0 is the format (1), byte 1 the
-- number of pictures (1 to 32), bytes 2 and 3 the milliseconds per picture
-- (40 to 2000, low byte first), byte 4 flags, 48 bytes of colours, then 84
-- bytes per picture. The board checks the same.
create or replace function public.board_art_data_is_valid(p_data text)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  bytes bytea;
  pace integer;
begin
  -- A regular expression here counts to 255 at most.
  if p_data is null or length(p_data) not between 183 and 3655 or p_data !~ '^[A-Za-z0-9_-]+$' then
    return false;
  end if;
  bytes := decode(rpad(translate(p_data, '-_', '+/'), (length(p_data) + 3) / 4 * 4, '='), 'base64');
  pace := get_byte(bytes, 2) + 256 * get_byte(bytes, 3);
  return get_byte(bytes, 0) = 1
    and get_byte(bytes, 1) between 1 and 32
    and pace between 40 and 2000
    and length(bytes) = 53 + 84 * get_byte(bytes, 1);
exception
  when others then
    return false;
end;
$$;

revoke all on function public.board_art_data_is_valid(text) from public, anon, authenticated;

create or replace function public.send_board_art_from_app(p_device_id uuid, p_choice jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  choice jsonb := coalesce(p_choice, '{}'::jsonb);
  waiting jsonb;
  item record;
  passing boolean;
  queued public.device_commands;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can choose what a board shows.';
  end if;

  if jsonb_typeof(choice) <> 'object' or choice = '{}'::jsonb then
    raise exception 'The choice must be a JSON object.';
  end if;

  for item in select key, value, jsonb_typeof(value) as kind, value #>> '{}' as content from jsonb_each(choice) loop
    if not coalesce(
      case
        when item.key = 'show' then item.kind = 'string' and item.content in ('off', 'clock', 'number', 'piece')
        when item.key in ('minutes', 'day', 'goal', 'extra', 'tone') then
          item.kind = 'number' and item.content ~ '^[0-9]{1,3}$' and case item.key
            when 'minutes' then item.content::integer between 0 and 60
            when 'tone' then item.content::integer <= 3
            else item.content::integer <= 255
          end
        when item.key = 'hour12' then item.kind = 'boolean'
        when item.key in ('try', 'stop') then item.kind = 'boolean' and item.content = 'true'
        when item.key = 'piece' then item.kind = 'string' and item.content ~ '^[a-z0-9_-]{1,32}$'
        when item.key = 'data' then item.kind = 'string' and public.board_art_data_is_valid(item.content)
        else false
      end,
      false
    ) then
      raise exception 'This choice can''t be sent to a board: %.', left(item.key, 40);
    end if;
  end loop;

  if (choice ? 'piece') <> (choice ? 'data') then
    raise exception 'A piece needs its name and its pictures.';
  end if;

  if choice ? 'stop' and choice <> '{"stop": true}'::jsonb then
    raise exception 'Stop comes alone.';
  end if;

  -- One choice at a time for each board.
  perform 1 from public.devices devices where devices.id = p_device_id for update;

  if not coalesce(
    (
      select case
        when snapshots.settings ->> 'art_caps' ~ '^[0-9]{1,3}$' then (snapshots.settings ->> 'art_caps')::integer >= 1
        else false
      end
      from public.device_runtime_snapshots snapshots
      where snapshots.device_id = p_device_id
      order by snapshots.revision desc, snapshots.created_at desc
      limit 1
    ),
    false
  ) then
    raise exception 'This board needs a firmware update before it can show art.';
  end if;

  passing := choice ? 'try' or choice ? 'stop';
  if passing then
    choice := choice || jsonb_build_object(
      'expires_at', to_char(timezone('UTC', now()) + interval '60 seconds', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    );
  else
    select commands.payload
    into waiting
    from public.device_commands commands
    where commands.device_id = p_device_id
      and commands.kind = 'apply_board_art'
      and commands.status = 'queued'
      and not commands.payload ? 'expires_at'
    order by commands.requested_at desc
    limit 1;
    choice := coalesce(waiting, '{}'::jsonb) || choice;
  end if;

  update public.device_commands commands
  set
    status = 'cancelled',
    last_error = 'Superseded by a newer choice of art.'
  where commands.device_id = p_device_id
    and commands.kind = 'apply_board_art'
    and commands.status = 'queued'
    and commands.payload ? 'expires_at' = passing;

  queued := public.queue_device_command(p_device_id => p_device_id, p_kind => 'apply_board_art', p_payload => choice);
  return jsonb_build_object('command_id', queued.id, 'status', queued.status);
end;
$$;

comment on function public.send_board_art_from_app(uuid, jsonb) is
  'Sends what the owner wants the board to do after a check-in (apply_board_art): the press animations, and art, a clock or a number for a while.';

revoke all on function public.send_board_art_from_app(uuid, jsonb) from public, anon;
grant execute on function public.send_board_art_from_app(uuid, jsonb) to authenticated;

commit;
