begin;
set local lock_timeout = '5s';

-- A friend's board in the app blinks like the real one: for whoever nudged it,
-- and for people who follow each other with its owner (the maintainer, 2026-12-28).
-- Only the colors and how many: who else nudged, and what they wrote, stays
-- with the owner.
create function public.nudge_blinks(p_user uuid, p_at timestamptz)
returns table (board_id uuid, colors smallint[])
language sql
stable
security definer
set search_path = public
as $$
  with nudged as (
    select distinct nudges.board_id, nudges.to_user_id, devices.id as device_id, devices.flash_for_following
    from public.nudges nudges
    join public.devices devices on devices.board_id = nudges.board_id
    join public.device_memberships viewers
      on viewers.device_id = devices.id and viewers.role = 'viewer' and viewers.status = 'approved' and viewers.user_id = p_user
    where nudges.created_at > p_at - interval '1 day'
      and nudges.to_user_id <> p_user
      and not public.community_blocked_between(p_user, nudges.to_user_id)
      -- Anybody can follow; the light is for those the owner follows back.
      and (nudges.from_user_id = p_user or exists (
        select 1 from public.device_memberships back
        join public.device_memberships mine
          on mine.device_id = back.device_id and mine.role = 'owner' and mine.status = 'approved' and mine.user_id = p_user
        where back.user_id = nudges.to_user_id and back.role = 'viewer' and back.status = 'approved'
      ))
  ), lit as (
    select nudged.board_id, nudged.device_id,
      (array_agg(waiting.color order by waiting.created_at))[1:4] as colors, max(waiting.created_at) as latest
    from nudged
    join lateral public.waiting_nudges(nudged.to_user_id, p_at) waiting on waiting.board_id = nudged.board_id
    -- As in play_nudges, what the owner turned off stays dark. My own shows all the same, so it doesn't tell me that I'm turned off.
    where waiting.from_user_id = p_user or (nudged.flash_for_following and not exists (
      select 1
      from public.device_memberships viewers
      join public.device_memberships senders
        on senders.device_id = viewers.device_id and senders.role = 'owner' and senders.status = 'approved' and senders.user_id = waiting.from_user_id
      where viewers.user_id = nudged.to_user_id and viewers.role = 'viewer' and viewers.status = 'approved' and not viewers.celebration_enabled
    ))
    group by nudged.board_id, nudged.device_id
  )
  select lit.board_id, lit.colors
  from lit
  left join lateral (
    select snapshots.settings from public.device_runtime_snapshots snapshots
    where snapshots.device_id = lit.device_id
    order by snapshots.revision desc, snapshots.created_at desc
    limit 1
  ) seen on true
  -- Until the press that stops it, or a newer nudge.
  where not (coalesce(seen.settings ->> 'nudge_stopped', '') = 'true' and exists (
    select 1 from public.nudges stopped
    where stopped.board_id = lit.board_id and stopped.id::text = seen.settings ->> 'nudge_id' and stopped.created_at >= lit.latest
  ));
$$;
revoke all on function public.nudge_blinks(uuid, timestamptz) from public, anon, authenticated;

do $$
declare
  body text := pg_get_functiondef('public.get_nudges()'::regprocedure);
  before text := $a$    'received', coalesce(($a$;
begin
  if length(body) - length(replace(body, before, '')) <> length(before) then
    raise exception 'get_nudges is not the version this migration changes.';
  end if;
  execute replace(body, before, $b$    'blinks', coalesce((
      select jsonb_agg(jsonb_build_object('board_id', blinks.board_id, 'colors', to_jsonb(blinks.colors)))
      from switch
      cross join lateral public.nudge_blinks(auth.uid(), now()) blinks
      where switch.is_on
    ), '[]'::jsonb),
$b$ || before);
end;
$$;

commit;
