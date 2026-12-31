-- A board keeps its last 256 days. How many were done before those, it counts by itself from firmware
-- 2.4.0 on (settings.art_caps 3, settings.art.older), but not the days from before that firmware, or
-- from before a reset. Once an hour this compares its number with the days stored here, and sends a
-- larger one. Never a smaller: a board without an account, or offline for long, has days that never came
-- here. The command is apply_board_art with {"older": {"before": "2026-04-20", "days": 120}}. It is for the
-- celebration and the art that show how many days are done.
begin;

create function public.send_days_before_the_log()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  board record;
  days integer;
  sent integer := 0;
begin
  for board in
    select devices.id, coalesce(boards.active_history_era, 1) as era, seen.settings #> '{art,older}' as older
    from public.devices devices
    left join public.boards boards on boards.id = devices.board_id
    cross join lateral (
      select snapshots.settings, snapshots.revision, greatest(snapshots.created_at, coalesce(snapshots.generated_at, snapshots.created_at)) as at
      from public.device_runtime_snapshots snapshots
      where snapshots.device_id = devices.id
      order by snapshots.revision desc, snapshots.created_at desc
      limit 1
    ) seen
    where not devices.in_app and devices.last_seen_at >= now() - interval '2 hours'
      -- What it reported of the habit it has now.
      and seen.at >= coalesce(greatest(devices.last_factory_reset_at, boards.history_era_started_at, devices.carries_board_since), '-infinity'::timestamptz)
      and devices.recovery_state is distinct from 'recovering'
      and seen.revision > coalesce(devices.took_over_at_revision, -1)
      and coalesce(seen.settings ->> 'art_caps', '') ~ '^([3-9]|[1-9][0-9]{1,2})$'
      and coalesce(seen.settings #>> '{art,older,before}', '') ~ '^20[0-9]{2}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$'
      -- A date that doesn't exist would end this for every board.
      and pg_input_is_valid(seen.settings #>> '{art,older,before}', 'date')
      and coalesce(seen.settings #>> '{art,older,days}', '') ~ '^[0-9]{1,6}$'
    order by random()
    limit 200
  loop
    select count(*) into days from public.device_day_states states
    where states.device_id = board.id and states.history_era = board.era and states.is_done
      and states.local_date < (board.older ->> 'before')::date;
    continue when days <= (board.older ->> 'days')::integer;
    -- Once a day at most, also when the board can't take it.
    continue when exists (
      select 1 from public.device_commands commands
      where commands.device_id = board.id and commands.request_key like 'older:%' and commands.requested_at > now() - interval '1 day'
    );
    begin
      insert into public.device_commands (device_id, kind, payload, requested_by_user_id, request_key)
      values (board.id, 'apply_board_art', jsonb_build_object('older', jsonb_build_object('before', board.older ->> 'before', 'days', days)), null,
        'older:' || gen_random_uuid()::text);
      sent := sent + 1;
    exception when raise_exception then
      -- The board's queue is full: later.
      null;
    end;
  end loop;
  return sent;
end;
$$;
revoke all on function public.send_days_before_the_log() from public, anon, authenticated;

-- An owner's choice of art neither takes this along nor cancels it, as with a nudge.
do $$
declare
  body text := pg_get_functiondef('public.send_board_art_from_app(uuid,jsonb)'::regprocedure);
  was constant text := 'not commands.payload ? ''nudge''';
begin
  if length(body) - length(replace(body, was, '')) <> 2 * length(was) then
    raise exception 'send_board_art_from_app is not the version this migration changes.';
  end if;
  execute replace(body, was, 'not commands.payload ?| array[''nudge'', ''older'']');
end;
$$;

do $$ begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed; addone-days-before-the-log was not scheduled.';
  else
    perform cron.schedule('addone-days-before-the-log', '17 * * * *', 'select public.send_days_before_the_log()');
  end if;
end $$;

commit;
