-- A friend's board that is offline can't tell of a check-in, so the app says "Board offline" there in place of
-- "Not yet today" (the maintainer, 2026-12-28). get_nudges names those boards, also while nudges are off.
begin;

set local lock_timeout = '10s';

-- The boards I follow of people who follow me back that weren't heard of for ten minutes. Never a habit without a board.
create function public.friends_boards_offline(p_user uuid, p_at timestamptz)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select devices.board_id
  from public.device_memberships viewers
  join public.device_memberships owners
    on owners.device_id = viewers.device_id and owners.role = 'owner' and owners.status = 'approved'
  join public.devices devices on devices.id = viewers.device_id
  where viewers.user_id = p_user and viewers.role = 'viewer' and viewers.status = 'approved'
    and owners.user_id <> p_user and devices.board_id is not null
    and not devices.in_app
    and (devices.last_seen_at is null or devices.last_seen_at < p_at - interval '10 minutes')
    and exists (
      select 1
      from public.device_memberships back
      join public.device_memberships mine
        on mine.device_id = back.device_id and mine.role = 'owner' and mine.status = 'approved' and mine.user_id = p_user
      where back.user_id = owners.user_id and back.role = 'viewer' and back.status = 'approved'
    )
    and not public.community_blocked_between(p_user, owners.user_id);
$$;
revoke all on function public.friends_boards_offline(uuid, timestamptz) from public, anon, authenticated;

do $$
declare
  body text := pg_get_functiondef('public.get_nudges()'::regprocedure);
  before text := $a$    'open', coalesce(($a$;
begin
  if length(body) - length(replace(body, before, '')) <> length(before) then
    raise exception 'get_nudges is not the version this migration changes.';
  end if;
  execute replace(body, before, $b$    'offline', coalesce((select jsonb_agg(boards) from public.friends_boards_offline(auth.uid(), now()) boards), '[]'::jsonb),
$b$ || before);
end;
$$;

commit;
