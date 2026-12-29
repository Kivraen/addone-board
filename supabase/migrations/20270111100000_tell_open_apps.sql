-- A check-in shows in a follower's open app at once.
--
-- Followers can't listen to a board's rows (20261215103000: they would carry more than a card shows), so
-- People read again every 20 seconds and Home every minute. Now the database tells their open apps that there
-- is something new, and the app reads it the way it always did, with the same rules and limits. The message
-- holds no more than which board it is, and goes out only for a change that is on the card anyway.
--
-- A lost message costs nothing: the app keeps reading on its own.
begin;

set local lock_timeout = '10s';

-- Each person has one private channel, user:<their id>. Nobody else can join it, and no app can send there.
create policy "addone_own_live_channel"
on realtime.messages
for select
to authenticated
using (
  realtime.messages.extension = 'broadcast'
  and (select realtime.topic()) = 'user:' || (select auth.uid())::text
);

-- How often a board told its followers in the last minute, so that one gone wild doesn't flood them.
create table public.board_news (
  device_id uuid primary key references public.devices (id) on delete cascade,
  since timestamptz not null default now(),
  times integer not null default 1
);
alter table public.board_news enable row level security;
revoke all on table public.board_news from public, anon, authenticated;

create function public.tell_open_app(p_user uuid, p_event text, p_payload jsonb default '{}'::jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform realtime.send(p_payload, p_event, 'user:' || p_user::text, true);
exception when others then
  -- Never a reason to lose what was saved.
  null;
end;
$$;
revoke all on function public.tell_open_app(uuid, text, jsonb) from public, anon, authenticated;

-- What a card shows of a snapshot. Brightness and the like are nobody else's business.
create function public.snapshot_on_card(p_snapshot public.device_runtime_snapshots)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select jsonb_build_array(
    p_snapshot.history_era, p_snapshot.board_days, p_snapshot.current_week_start, p_snapshot.today_row,
    p_snapshot.day_log, p_snapshot.week_targets, p_snapshot.settings -> 'anchor_date',
    p_snapshot.settings -> 'name', p_snapshot.settings -> 'weekly_target', p_snapshot.settings -> 'recipe',
    p_snapshot.settings -> 'palette_preset', p_snapshot.settings -> 'palette_custom'
  );
$$;
revoke all on function public.snapshot_on_card(public.device_runtime_snapshots) from public, anon, authenticated;

create function public.tell_followers_of_board()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  before public.device_runtime_snapshots;
  told integer;
begin
  -- Most boards have no followers.
  if not exists (
    select 1 from public.device_memberships viewers
    where viewers.device_id = new.device_id and viewers.role = 'viewer' and viewers.status = 'approved' and viewers.via_community
  ) then
    return null;
  end if;

  if tg_op = 'UPDATE' then
    before := old;
  else
    select * into before
    from public.device_runtime_snapshots snapshots
    where snapshots.device_id = new.device_id and snapshots.id <> new.id
    -- Not the highest revision: a board that starts over counts from the beginning again.
    order by snapshots.created_at desc, snapshots.revision desc
    limit 1;
  end if;
  if public.snapshot_on_card(before) is not distinct from public.snapshot_on_card(new) then
    return null;
  end if;

  insert into public.board_news as news (device_id) values (new.device_id)
  on conflict (device_id) do update
  set since = case when news.since < now() - interval '1 minute' then now() else news.since end,
      times = case when news.since < now() - interval '1 minute' then 1 else news.times + 1 end
  returning times into told;
  if told > 20 then
    return null;
  end if;

  -- The newest 80. The others' apps read on their own.
  perform public.tell_open_app(viewers.user_id, 'board', jsonb_build_object('board', viewers.board_id))
  from (
    select memberships.user_id, devices.board_id
    from public.device_memberships memberships
    join public.devices devices on devices.id = memberships.device_id
    where memberships.device_id = new.device_id and memberships.role = 'viewer' and memberships.status = 'approved'
      and memberships.via_community and devices.board_id is not null
    order by memberships.created_at desc
    limit 80
  ) viewers;
  return null;
exception when others then
  return null;
end;
$$;
revoke all on function public.tell_followers_of_board() from public, anon, authenticated;

create trigger tell_followers_of_board
after insert or update on public.device_runtime_snapshots
for each row execute function public.tell_followers_of_board();

-- A cheer or a nudge for me: the app read these every 5 minutes.
create function public.tell_person_reached()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.tell_open_app(new.to_user_id, tg_argv[0]);
  return null;
end;
$$;
revoke all on function public.tell_person_reached() from public, anon, authenticated;

create trigger tell_person_cheered
after insert on public.cheers
for each row execute function public.tell_person_reached('cheer');

create trigger tell_person_cheered_again
after update of times on public.cheers
for each row when (new.times > old.times)
execute function public.tell_person_reached('cheer');

create trigger tell_person_nudged
after insert on public.nudges
for each row execute function public.tell_person_reached('nudge');

commit;
