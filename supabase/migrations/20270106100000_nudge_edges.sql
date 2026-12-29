begin;
set local lock_timeout = '5s';

-- Nudges, before they are on for everyone: the edges.
-- * A nudge of yesterday no longer opens today's picture of that board.
-- * A light whose sender is blocked or reported meanwhile doesn't reach the board.
-- * A picture stays dark after the press, also when the account that nudged is gone.
-- * The picture ends with the board's day, also without a connection.
-- * The owner's app knows which friends' lights the board doesn't show.
-- * A day with 25 hours keeps its nudges to the end.
drop function public.nudge_blinks(uuid, timestamptz);
create function public.nudge_blinks(p_user uuid, p_at timestamptz)
returns table (board_id uuid, colors smallint[], tints text[], until timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  with nudged as (
    select distinct nudges.board_id, nudges.to_user_id, devices.id as device_id, devices.flash_for_following, devices.timezone, devices.day_reset_time
    from public.nudges nudges
    join public.devices devices on devices.board_id = nudges.board_id
    join public.device_memberships viewers
      on viewers.device_id = devices.id and viewers.role = 'viewer' and viewers.status = 'approved' and viewers.user_id = p_user
    where nudges.created_at > p_at - interval '26 hours'
      and nudges.to_user_id <> p_user
      and not public.community_blocked_between(p_user, nudges.to_user_id)
      -- Anybody can follow; the light is for those the owner follows back.
      -- My own counts only on the day it is for.
      and ((nudges.from_user_id = p_user and nudges.for_day = public.board_open_day(devices.id, p_at)) or exists (
        select 1 from public.device_memberships back
        join public.device_memberships mine
          on mine.device_id = back.device_id and mine.role = 'owner' and mine.status = 'approved' and mine.user_id = p_user
        where back.user_id = nudges.to_user_id and back.role = 'viewer' and back.status = 'approved'
      ))
  ), lit as (
    select nudged.board_id, nudged.device_id,
      (array_agg(waiting.color order by waiting.created_at))[1:4] as colors,
      (array_agg(public.friend_tint(waiting.color, sent.tint) order by waiting.created_at))[1:4] as tints, max(waiting.created_at) as latest,
      -- The board's next day: the picture ends then, also without a connection.
      p_at + (max(waiting.for_day) + 1 + nudged.day_reset_time - public.wall_clock(p_at, nudged.timezone)) as until
    from nudged
    join lateral public.waiting_nudges(nudged.to_user_id, p_at) waiting on waiting.board_id = nudged.board_id
    join public.nudges sent on sent.id = waiting.id
    -- As in play_nudges, what the owner turned off stays dark. My own shows all the same, so it doesn't tell me that I'm turned off.
    where waiting.from_user_id = p_user or (nudged.flash_for_following and not exists (
      select 1
      from public.device_memberships viewers
      join public.device_memberships senders
        on senders.device_id = viewers.device_id and senders.role = 'owner' and senders.status = 'approved' and senders.user_id = waiting.from_user_id
      where viewers.user_id = nudged.to_user_id and viewers.role = 'viewer' and viewers.status = 'approved' and not viewers.celebration_enabled
    ))
    group by nudged.board_id, nudged.device_id, nudged.day_reset_time, nudged.timezone
  )
  select lit.board_id, lit.colors, lit.tints, lit.until
  from lit
  left join lateral (
    select snapshots.settings from public.device_runtime_snapshots snapshots
    where snapshots.device_id = lit.device_id
    order by snapshots.revision desc, snapshots.created_at desc
    limit 1
  ) seen on true
  -- Until the press that stops it, or a newer nudge. What the board was sent still says when, once the nudge itself is gone with its sender's account.
  where not (coalesce(seen.settings ->> 'nudge_stopped', '') = 'true' and (exists (
    select 1 from public.nudges stopped
    where stopped.board_id = lit.board_id and stopped.id::text = seen.settings ->> 'nudge_id' and stopped.created_at >= lit.latest
  ) or exists (
    select 1 from public.device_commands commands
    where commands.device_id = lit.device_id and commands.request_key like 'nudge:%'
      and commands.payload -> 'nudge' ->> 'id' = seen.settings ->> 'nudge_id' and commands.requested_at >= lit.latest
  )));
$$;
revoke all on function public.nudge_blinks(uuid, timestamptz) from public, anon, authenticated;

do $$
declare
  change text[];
  body text;
begin
  foreach change slice 1 in array array[
    ['public.waiting_nudges(uuid,timestamptz)', $a$p_at - interval '1 day'$a$, $b$p_at - interval '26 hours'$b$],
    ['public.play_waiting_nudges()', $a$nudges.created_at > now() - interval '1 day'$a$, $b$nudges.created_at > now() - interval '26 hours'$b$],
    ['public.play_nudges(uuid)', $a$commands.status = 'applied' and commands.requested_at >= latest
    ) then
$a$, $b$commands.status = 'applied' and commands.requested_at >= latest
    ) then
      -- One on its way is for a nudge that no longer counts: it would bring that friend's color.
      update public.device_commands commands
      set status = 'cancelled', last_error = 'Its nudge no longer counts.'
      where commands.device_id = board.id and commands.request_key like 'nudge:%' and commands.status in ('queued', 'delivered');
$b$],
    ['public.get_nudges()', $a$'tints', to_jsonb(blinks.tints)$a$, $b$'tints', to_jsonb(blinks.tints), 'until', blinks.until$b$],
    -- As in play_nudges. A habit without a board has no such switch: there the app shows every light.
    ['public.get_nudges()', $a$'message', waiting.message,$a$, $b$'message', waiting.message,
        'dark', exists (
          select 1 from public.devices devices
          where devices.id = waiting.device_id and not devices.in_app and (not devices.flash_for_following or exists (
            select 1
            from public.device_memberships viewers
            join public.device_memberships senders
              on senders.device_id = viewers.device_id and senders.role = 'owner' and senders.status = 'approved' and senders.user_id = waiting.from_user_id
            where viewers.user_id = auth.uid() and viewers.role = 'viewer' and viewers.status = 'approved' and not viewers.celebration_enabled
          ))
        ),$b$]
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
