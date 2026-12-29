begin;
set local lock_timeout = '5s';

-- The Home Screen widgets of the iPhone app ask the server themselves.
--
-- Until now a widget showed what the app left behind, so a press on the board
-- came to it only once the app was open. Now the app gives its widgets a key of
-- their own. With it the edge function widget-content reads what the widgets
-- show and nothing else (read_widget). When a press, a nudge or a cheer is news
-- for a phone, the edge function update-widgets asks Apple to have its widgets
-- look again (claim_widget_updates). Apple decides when, so it may come late.
--
-- Off until notification_settings.widgets is set. Way back: set it to false.
-- Then no app gets a key, no key is taken and nothing is sent; the widgets go
-- on as before.

alter table public.notification_settings add column widgets boolean not null default false;
-- Above this no new phone gets a key.
alter table public.notification_settings add column widget_phones_max integer not null default 1000 check (widget_phones_max >= 0);

create table public.widget_phones (
  -- The sign-in the key came with. Once that is gone, the key is worth nothing.
  session_id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  key_hash text not null unique,
  app text not null check (app in ('studio.addone', 'studio.addone.beta', 'studio.addone.dev')),
  sandbox boolean not null default false,
  timezone text not null default 'UTC' check (char_length(timezone) <= 64),
  -- Apple's address for the widgets. Null: before iOS 26, or no widget was added.
  push_token text check (push_token ~ '^[0-9a-f]{32,200}$'),
  -- What the widgets know (widget_news). Null: nothing yet.
  known text[],
  seen_at timestamptz not null default now()
);
create index widget_phones_user_idx on public.widget_phones (user_id);
create index widget_phones_token_idx on public.widget_phones (push_token) where push_token is not null;
alter table public.widget_phones enable row level security;
revoke all on table public.widget_phones from public, anon, authenticated, service_role;

-- Everything of today that a widget should learn soon, each with its day in front.
create function public.widget_news(p_user uuid, p_at timestamptz)
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  with mine as materialized (
    select devices.id, devices.board_id, coalesce(boards.active_history_era, 1) as era,
      public.logical_local_date_for_timestamp(p_at, devices.timezone, devices.day_reset_time) as today
    from public.device_memberships owners
    join public.devices devices on devices.id = owners.device_id
    left join public.boards boards on boards.id = devices.board_id
    where owners.user_id = p_user and owners.role = 'owner' and owners.status = 'approved'
  ), news as (
    select mine.today || ' done ' || mine.id as line
    from mine
    join public.device_day_states states
      on states.device_id = mine.id and states.history_era = mine.era and states.local_date = mine.today and states.is_done
    union
    select waiting.for_day || ' nudge ' || waiting.id
    from public.waiting_nudges(p_user, p_at) waiting
    where public.nudges_on(p_user)
    union
    select cheers.for_day || ' cheer ' || cheers.id
    from public.cheers cheers
    join mine on mine.today = cheers.for_day and (cheers.board_id is null or cheers.board_id = mine.board_id)
    where cheers.to_user_id = p_user and cheers.created_at > p_at - interval '2 days'
      and (select settings.enabled and settings.cheers from public.notification_settings settings)
      and not public.community_blocked_between(cheers.from_user_id, p_user)
  )
  select coalesce(array_agg(news.line order by news.line), '{}') from news;
$$;

-- The app hands over the key it made for its widgets. False: the server doesn't
-- offer this now, and the widgets go on without it.
create function public.keep_widget_phone(p_key text, p_app text, p_sandbox boolean, p_timezone text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  sign_in uuid := (auth.jwt() ->> 'session_id')::uuid;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;
  if sign_in is null or not (select settings.widgets from public.notification_settings settings) then
    return false;
  end if;
  if p_key !~ '^[0-9a-f]{64}$' then
    raise exception 'Not a key.';
  end if;
  if not exists (select 1 from public.widget_phones phones where phones.session_id = sign_in)
    and (select count(*) from public.widget_phones) >= (select settings.widget_phones_max from public.notification_settings settings) then
    return false;
  end if;

  insert into public.widget_phones (session_id, user_id, key_hash, app, sandbox, timezone)
  values (sign_in, me, encode(sha256(convert_to(p_key, 'UTF8')), 'hex'), p_app, coalesce(p_sandbox, false), coalesce(nullif(btrim(p_timezone), ''), 'UTC'))
  on conflict (session_id) do update
    set key_hash = excluded.key_hash, app = excluded.app, sandbox = excluded.sandbox, timezone = excluded.timezone, seen_at = now();
  return true;
end;
$$;

-- What the widgets of this key's phone show, as the rows the app itself loads.
-- Null: the key isn't known, or its sign-in is gone.
create function public.read_widget(p_key text, p_token text default null, p_at timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  phone public.widget_phones;
  news text[];
  metrics jsonb;
  answer jsonb;
begin
  if not (select settings.widgets from public.notification_settings settings) then
    return null;
  end if;
  select phones.* into phone
  from public.widget_phones phones
  join auth.sessions sessions on sessions.id = phones.session_id and sessions.user_id = phones.user_id
  where phones.key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex');
  if not found then
    return null;
  end if;

  if p_token ~ '^[0-9a-f]{32,200}$' and p_token is distinct from phone.push_token then
    -- One phone, somebody else before.
    update public.widget_phones set push_token = null where push_token = p_token;
    update public.widget_phones set push_token = p_token where session_id = phone.session_id;
  end if;

  -- Before the rest: a press that arrives meanwhile stays news.
  news := public.widget_news(phone.user_id, p_at);

  -- That function answers for whoever is signed in. For this one call, that is the phone's owner.
  perform set_config('request.jwt.claim.sub', phone.user_id::text, true),
    set_config('request.jwt.claims', jsonb_build_object('sub', phone.user_id, 'role', 'authenticated')::text, true);
  select coalesce(jsonb_agg(to_jsonb(rows)), '[]') into metrics from public.list_device_history_metrics_for_user() rows;
  perform set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '{"role":"service_role"}', true);

  with mine as materialized (
    select owners.*, devices.last_runtime_revision as named
    from public.device_memberships owners
    join public.devices devices on devices.id = owners.device_id
    where owners.user_id = phone.user_id and owners.role = 'owner' and owners.status = 'approved'
  )
  select jsonb_build_object(
    'timezone', phone.timezone,
    'metrics', metrics,
    'memberships', coalesce((
      select jsonb_agg(jsonb_build_object(
        'device_id', mine.device_id, 'reminder_enabled', mine.reminder_enabled, 'reminder_time', mine.reminder_time,
        'approved_at', mine.approved_at, 'created_at', mine.created_at,
        'device', to_jsonb(devices) - 'device_auth_token_hash' - 'hardware_uid'
          || jsonb_build_object('board', (select jsonb_build_object('history_era_started_at', boards.history_era_started_at) from public.boards boards where boards.id = devices.board_id))
      ))
      from mine join public.devices devices on devices.id = mine.device_id
    ), '[]'),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', setups.id, 'device_id', setups.device_id, 'claimed_at', setups.claimed_at, 'created_at', setups.created_at,
        'finalized_at', setups.finalized_at, 'flow_kind', setups.flow_kind
      ) order by setups.claimed_at desc nulls last, setups.created_at desc)
      from public.device_onboarding_sessions setups
      where setups.user_id = phone.user_id and setups.status = 'claimed'
    ), '[]'),
    -- The newest few of each board, and the one its row names: a clock can have gone back.
    'snapshots', coalesce((
      select jsonb_agg(to_jsonb(snapshots) order by snapshots.generated_at desc, snapshots.created_at desc)
      from mine
      cross join lateral (
        (select newest.* from public.device_runtime_snapshots newest where newest.device_id = mine.device_id
          order by newest.generated_at desc, newest.created_at desc limit 3)
        union
        (select named.* from public.device_runtime_snapshots named where named.device_id = mine.device_id and named.revision = mine.named
          order by named.generated_at desc, named.created_at desc limit 1)
      ) snapshots
    ), '[]'),
    'nudges', coalesce((
      select jsonb_agg(jsonb_build_object(
        'board_id', waiting.board_id, 'color', waiting.color, 'day', waiting.for_day, 'user_id', waiting.from_user_id,
        'name', coalesce(nullif(btrim(profiles.display_name), ''), 'Someone')
      ) order by waiting.created_at desc)
      from public.waiting_nudges(phone.user_id, p_at) waiting
      left join public.profiles profiles on profiles.user_id = waiting.from_user_id
      where public.nudges_on(phone.user_id)
    ), '[]'),
    'cheers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'board_id', cheers.board_id, 'color', cheers.color, 'day', cheers.for_day, 'user_id', cheers.from_user_id,
        'name', coalesce(nullif(btrim(profiles.display_name), ''), 'Someone')
      ) order by cheers.created_at desc)
      from public.cheers cheers
      left join public.profiles profiles on profiles.user_id = cheers.from_user_id
      where cheers.to_user_id = phone.user_id and cheers.created_at > p_at - interval '2 days'
        and (select settings.enabled and settings.cheers from public.notification_settings settings)
        and not public.community_blocked_between(cheers.from_user_id, phone.user_id)
    ), '[]')
  ) into answer;

  update public.widget_phones set known = news, seen_at = now() where session_id = phone.session_id;
  return answer;
end;
$$;

-- The phones whose widgets don't know the news yet, each once for the same news.
-- Null: switched off.
create function public.claim_widget_updates(p_at timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  answer jsonb;
begin
  -- Also while this is switched off: what the privacy policy promises.
  delete from public.widget_phones phones
  where phones.seen_at < p_at - interval '180 days'
    or not exists (select 1 from auth.sessions sessions where sessions.id = phones.session_id);

  if not (select settings.widgets from public.notification_settings settings) then
    return null;
  end if;
  if not pg_try_advisory_xact_lock(hashtextextended('addone.widget-updates', 0)) then
    return '[]'::jsonb;
  end if;

  with people as materialized (
    select phones.user_id, public.widget_news(phones.user_id, p_at) as news, (
      select min(public.logical_local_date_for_timestamp(p_at, devices.timezone, devices.day_reset_time))
      from public.device_memberships owners
      join public.devices devices on devices.id = owners.device_id
      where owners.user_id = phones.user_id and owners.role = 'owner' and owners.status = 'approved'
    ) as today
    from public.widget_phones phones
    where phones.push_token is not null
    group by phones.user_id
  ), told as (
    update public.widget_phones phones set known = people.news
    from people
    where people.user_id = phones.user_id and phones.push_token is not null
      -- A widget that asked a moment ago doesn't ask again yet. The next run tells it.
      and phones.seen_at < p_at - interval '10 seconds'
      and (
        phones.known is null
        or not people.news <@ phones.known
        -- Taken back. What ended with its day the widget knows by itself.
        or exists (select 1 from unnest(phones.known) line where left(line, 10)::date >= people.today and line <> all (people.news))
      )
    returning phones.push_token, phones.app, phones.sandbox
  )
  select coalesce(jsonb_agg(jsonb_build_object('token', told.push_token, 'app', told.app, 'sandbox', told.sandbox)), '[]') into answer from told;
  return answer;
end;
$$;

-- Addresses Apple no longer knows.
create function public.drop_widget_tokens(p_tokens text[])
returns void
language sql
security definer
set search_path = public
as $$
  update public.widget_phones set push_token = null where push_token = any (p_tokens);
$$;

-- Two timers send to Apple now, and Apple refuses passes that change too often.
-- When both make one at the same time, the first counts for both.
drop function public.keep_notification_pass(text, text);
create function public.keep_notification_pass(p_key_id text, p_pass text)
returns text
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.notification_pass as kept (key_id, pass) values (p_key_id, p_pass)
  on conflict (id) do update set key_id = excluded.key_id, pass = excluded.pass, made_at = now()
  where kept.key_id <> excluded.key_id or kept.made_at < now() - interval '20 minutes';
  return (select kept.pass from public.notification_pass kept);
end;
$$;

revoke all on function
  public.keep_notification_pass(text, text),
  public.widget_news(uuid, timestamptz),
  public.keep_widget_phone(text, text, boolean, text),
  public.read_widget(text, text, timestamptz),
  public.claim_widget_updates(timestamptz),
  public.drop_widget_tokens(text[])
from public, anon, authenticated;
grant execute on function public.keep_widget_phone(text, text, boolean, text) to authenticated;
grant execute on function
  public.keep_notification_pass(text, text),
  public.read_widget(text, text, timestamptz),
  public.claim_widget_updates(timestamptz),
  public.drop_widget_tokens(text[])
to service_role;

commit;
