begin;
set local lock_timeout = '5s';

-- The color of my nudges and cheers on friends' boards (the maintainer, 2026-12-28).
-- Without a row: automatic, as until now, each friend gets one of four.
create table public.friend_colors (
  user_id uuid primary key references auth.users (id) on delete cascade,
  color text not null check (color ~ '^[0-9a-f]{6}$')
);
alter table public.friend_colors enable row level security;
revoke all on table public.friend_colors from public, anon, authenticated, service_role;

-- What was chosen when it was sent, so that the app and the board always show
-- the same. Null: the automatic one, whose number is in "color". Apps that
-- don't know the choice go on showing that one.
alter table public.cheers add column tint text check (tint ~ '^[0-9a-f]{6}$');
alter table public.nudges add column tint text check (tint ~ '^[0-9a-f]{6}$');

create function public.keep_tint()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.tint := (select chosen.color from public.friend_colors chosen where chosen.user_id = new.from_user_id);
  return new;
end;
$$;
create trigger keep_tint before insert on public.cheers for each row execute function public.keep_tint();
create trigger keep_tint before insert on public.nudges for each row execute function public.keep_tint();

create function public.friend_tint(p_color integer, p_tint text)
returns text
language sql
immutable
set search_path = public
as $$
  select coalesce(p_tint, (array['ff3296', 'ff9632', 'c8ff32', '32ffc8'])[p_color + 1]);
$$;

-- Not one that looks like a done day, a missed week or a reached goal, nor one
-- that is hardly seen. The app moves those before it asks, with friendColor in
-- lib/friend-color.ts; here is a little room for its rounding.
create function public.friend_color_is_clear(p_color text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select most >= 228 and most - least >= most * 0.59 and not (
    -- Its place on the color wheel, red at 0.
    turn > -14 and turn < 24 or turn > 81 and turn < 144
  )
  from (
    select most, least, case
        when most = least then 0
        when most = red then 60.0 * (green - blue) / (most - least)
        when most = green then 60.0 * (blue - red) / (most - least) + 120
        else 60.0 * (red - green) / (most - least) + 240
      end as turn
    from (
      select red, green, blue, greatest(red, green, blue) as most, least(red, green, blue) as least
      from (select get_byte(bytes, 0) as red, get_byte(bytes, 1) as green, get_byte(bytes, 2) as blue from decode(p_color, 'hex') bytes) parts
    ) ends
  ) wheel;
$$;

create function public.get_my_color()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'available', auth.uid() is not null and (public.nudges_on(auth.uid()) or (select settings.enabled and settings.cheers from public.notification_settings settings)),
    'color', (select chosen.color from public.friend_colors chosen where chosen.user_id = auth.uid())
  );
$$;

-- Null: automatic again. What was sent before keeps its color.
create function public.set_my_color(p_color text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;
  if p_color is null then
    delete from public.friend_colors where user_id = auth.uid();
    return;
  end if;
  if p_color !~ '^[0-9a-f]{6}$' or not public.friend_color_is_clear(p_color) then
    raise exception 'Not a color for a board.';
  end if;
  insert into public.friend_colors as kept (user_id, color) values (auth.uid(), p_color)
  on conflict (user_id) do update set color = excluded.color;
end;
$$;

-- In the picture of a friend's board (20270103100000): the colors themselves, too.
drop function public.nudge_blinks(uuid, timestamptz);

do $$
declare
  change text[];
  body text;
begin
  -- A piece of art brings its own colors: the friends' can be any four.
  body := pg_get_functiondef('public.cheer_piece(text,text,text[],integer[],integer[])'::regprocedure);
  drop function public.cheer_piece(text, text, text[], integer[], integer[]);
  if length(body) - length(replace(body, $a$(array['ff3296', 'ff9632', 'c8ff32', '32ffc8'])[place]$a$, '')) <> 2 * length($a$(array['ff3296', 'ff9632', 'c8ff32', '32ffc8'])[place]$a$)
    or body !~ 'p_friends integer\[\]\)' then
    raise exception 'cheer_piece is not the version this migration changes.';
  end if;
  body := replace(body, $a$(array['ff3296', 'ff9632', 'c8ff32', '32ffc8'])[place]$a$, 'p_tints[place]');
  execute replace(body, 'p_friends integer[])', $b$p_friends integer[], p_tints text[] default array['ff3296', 'ff9632', 'c8ff32', '32ffc8'])$b$);

  foreach change slice 1 in array array[
    -- The board plays a cheer: as soon as one friend chose, each of them has a place of their own among the colors.
    ['public.play_cheers(uuid)', $a$  friends integer[];$a$, $b$  friends integer[];
  tints text[];
  has_choice boolean;$b$],
    ['public.play_cheers(uuid)', $a$filter (where landing.nth = 1),
    case when count$a$, $b$filter (where landing.nth = 1),
    array_agg(public.friend_tint(landing.color, landing.tint) order by landing.for_week desc, landing.created_at, landing.id) filter (where landing.nth = 1),
    bool_or(landing.tint is not null),
    case when count$b$],
    ['public.play_cheers(uuid)', $a$into waiting, places, friends, kind$a$, $b$into waiting, places, friends, tints, has_choice, kind$b$],
    ['public.play_cheers(uuid)', $a$cheers.created_at, cheers.color, cheers.week_start$a$, $b$cheers.created_at, cheers.color, cheers.tint, cheers.week_start$b$],
    ['public.play_cheers(uuid)', $a$  if waiting is null then
    return false;
  end if;$a$, $b$  if waiting is null then
    return false;
  end if;
  if has_choice then
    friends := (array[0, 1, 2, 3])[1:least(cardinality(tints), 4)];
    tints := tints[1:4] || (array['ff3296', 'ff9632', 'c8ff32', '32ffc8'])[cardinality(friends) + 1:4];
  else
    tints := array['ff3296', 'ff9632', 'c8ff32', '32ffc8'];
  end if;$b$],
    ['public.play_cheers(uuid)', $a$places[1:4], friends[1:4])$a$, $b$places[1:4], friends[1:4], tints)$b$],
    -- And blinks.
    ['public.play_nudges(uuid)', $a$  friends integer[];$a$, $b$  friends text[];$b$],
    ['public.play_nudges(uuid)', $a$array_agg(waiting.color::integer order by waiting.created_at)$a$, $b$array_agg(public.friend_tint(waiting.color, (select nudges.tint from public.nudges nudges where nudges.id = waiting.id)) order by waiting.created_at)$b$],
    ['public.play_nudges(uuid)', $a$(select jsonb_agg((array['ff3296', 'ff9632', 'c8ff32', '32ffc8'])[color + 1] order by place) from unnest(friends[1:4]) with ordinality as colors(color, place))$a$, $b$to_jsonb(friends[1:4])$b$],
    -- The app.
    ['public.get_cheers()', $a$'color', mine.color,$a$, $b$'color', mine.color, 'tint', mine.tint,$b$],
    ['public.get_nudges()', $a$'color', waiting.color,$a$, $b$'color', waiting.color, 'tint', (select nudges.tint from public.nudges nudges where nudges.id = waiting.id),$b$],
    ['public.get_nudges()', $a$'colors', to_jsonb(blinks.colors)$a$, $b$'colors', to_jsonb(blinks.colors), 'tints', to_jsonb(blinks.tints)$b$],
    -- The widgets.
    ['public.read_widget(text,text,timestamptz)', $a$'color', waiting.color,$a$, $b$'color', waiting.color, 'tint', (select nudges.tint from public.nudges nudges where nudges.id = waiting.id),$b$],
    ['public.read_widget(text,text,timestamptz)', $a$'color', cheers.color,$a$, $b$'color', cheers.color, 'tint', cheers.tint,$b$],
    -- A deleted account takes its choice along, and it is part of People.
    ['public.forget_notifications_of_deleted_account()', $a$delete from public.nudge_refusals where user_id = new.user_id;$a$, $b$delete from public.nudge_refusals where user_id = new.user_id;
  delete from public.friend_colors where user_id = new.user_id;$b$],
    ['public.community_switch_functions()', $a$'see_cheers'$a$, $b$'see_cheers', 'get_my_color', 'set_my_color'$b$]
  ] loop
    body := pg_get_functiondef(change[1]::regprocedure);
    if length(body) - length(replace(body, change[2], '')) <> length(change[2]) then
      raise exception '% is not the version this migration changes: %', change[1], change[2];
    end if;
    execute replace(body, change[2], change[3]);
  end loop;
end;
$$;

-- As before, with the tints.
create function public.nudge_blinks(p_user uuid, p_at timestamptz)
returns table (board_id uuid, colors smallint[], tints text[])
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
      (array_agg(waiting.color order by waiting.created_at))[1:4] as colors,
      (array_agg(public.friend_tint(waiting.color, sent.tint) order by waiting.created_at))[1:4] as tints, max(waiting.created_at) as latest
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
    group by nudged.board_id, nudged.device_id
  )
  select lit.board_id, lit.colors, lit.tints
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

revoke all on function
  public.keep_tint(),
  public.friend_tint(integer, text),
  public.friend_color_is_clear(text),
  public.cheer_piece(text, text, text[], integer[], integer[], text[]),
  public.nudge_blinks(uuid, timestamptz)
from public, anon, authenticated;
revoke all on function public.get_my_color(), public.set_my_color(text) from public, anon;
grant execute on function public.get_my_color(), public.set_my_color(text) to authenticated;
select public.apply_community_switch();

commit;
