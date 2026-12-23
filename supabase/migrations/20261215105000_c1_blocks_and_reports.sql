begin;

-- C1, data model 4: block and report.
--
--   block_user(user)   removes follows and requests both ways (board_follows,
--                      follow_requests, and pending share-code requests),
--                      revokes every approved viewer row between the two on
--                      any device either owns, with or without a board
--                      (security review finding 8), and
--                      stops new ones both ways: follow_person answers
--                      'unavailable', search and person pages leave the pair
--                      out, the projection never grants across a block, and
--                      the share-code request answers "invalid or expired".
--   unblock_user(user) lifts the block. Nothing removed comes back.
--   list_blocked_users()
--   report_user(user, reason, details)
--                      10 a day (community_settings.reports_per_day); one open
--                      report per reporter, person and reason. Provisional
--                      answer 8: each report is queued for one email to
--                      support (notify_state = 'pending'); nothing sends it
--                      yet.
--   The automatic hide (security review finding 4). When
--                      report_auto_hide_reporters (3) different people
--                      reported someone within report_auto_hide_window (14
--                      days), and since the last hide was lifted, an active
--                      person becomes hidden (out of Everyone and search).
--                      Only reporters who count: joined, active, account at
--                      least report_min_reporter_account_age (7 days) old,
--                      and not blocked by the person reported. The hide is
--                      pending review: it lasts report_auto_hide_duration (7
--                      days), a support alert is queued
--                      (community_support_alerts), and
--                      lift_expired_community_hides (pg_cron, hourly) lifts
--                      it unless a moderator confirmed it
--                      (moderate_community_user 'hide'). Leaving and joining
--                      again changes nothing: the status and the hide row
--                      stay.
--                      Second review (original 4): the reporters who counted
--                      towards an automatic hide are recorded
--                      (community_hide_reporters). When that hide ends
--                      unconfirmed (it expires, or a moderator lifts it
--                      before confirming), those reporters do not count
--                      against the same person again for
--                      report_reporter_cooldown (90 days), whatever reason
--                      they give and whether or not support closed the
--                      reports: the same three accounts cannot hide someone
--                      again and again. An expired hide is also lifted
--                      lazily by every community read that looks at the
--                      status (lift_expired_community_hides at the start of
--                      those RPCs), so a missing pg_cron cannot make a hide
--                      permanent.
--   moderate_community_user(user, action, note)
--                      service role only; every action is written to
--                      community_moderation_log.
--
-- A block or report naming an account that does not exist answers the same
-- as one that does and writes nothing.

create table if not exists public.user_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_user_id uuid references auth.users (id) on delete set null,
  reported_user_id uuid not null references auth.users (id) on delete cascade,
  reason text not null check (reason in (
    'spam', 'harassment', 'hate', 'sexual_content', 'violence', 'self_harm',
    'impersonation', 'underage', 'other'
  )),
  details text check (details is null or char_length(details) <= 1000),
  status text not null default 'open' check (status in ('open', 'closed')),
  notify_state text not null default 'pending' check (notify_state in ('pending', 'sent', 'not_required')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolution text check (resolution is null or char_length(resolution) <= 1000)
);

create unique index if not exists user_reports_one_open_idx
  on public.user_reports (reporter_user_id, reported_user_id, reason)
  where status = 'open';

create index if not exists user_reports_reported_created_idx
  on public.user_reports (reported_user_id, created_at desc);

create table if not exists public.community_moderation_log (
  id bigserial primary key,
  user_id uuid references auth.users (id) on delete set null,
  action text not null,
  actor text not null,
  note text check (note is null or char_length(note) <= 2000),
  created_at timestamptz not null default now()
);

-- One row per person who was hidden: by the report threshold (source
-- 'auto', expires_at set) or by a moderator (source 'moderator', no expiry).
-- lifted_at: when the hide ended; reports filed before it do not count
-- towards the next automatic hide.
create table if not exists public.community_hides (
  user_id uuid primary key references auth.users (id) on delete cascade,
  source text not null check (source in ('auto', 'moderator')),
  hidden_at timestamptz not null default now(),
  expires_at timestamptz,
  lifted_at timestamptz,
  check (source = 'auto' or expires_at is null)
);

create index if not exists community_hides_expiring_idx
  on public.community_hides (expires_at)
  where source = 'auto' and lifted_at is null;

-- The reporters who counted towards an automatic hide (one row per hide and
-- reporter). lifted_unconfirmed_at: the hide ended without a moderator
-- confirming it; the reporter does not count against this person again until
-- report_reporter_cooldown has passed since then.
create table if not exists public.community_hide_reporters (
  user_id uuid not null references auth.users (id) on delete cascade,
  reporter_user_id uuid not null references auth.users (id) on delete cascade,
  hidden_at timestamptz not null,
  lifted_unconfirmed_at timestamptz,
  primary key (user_id, hidden_at, reporter_user_id)
);

create index if not exists community_hide_reporters_cooldown_idx
  on public.community_hide_reporters (user_id, reporter_user_id, lifted_unconfirmed_at);

comment on table public.community_hide_reporters is 'C1. Who counted towards each automatic hide; a reporter of a hide that ended unconfirmed is not counted again for report_reporter_cooldown. No client access.';

alter table public.community_hide_reporters enable row level security;
revoke all on table public.community_hide_reporters from public, anon, authenticated;
grant select on table public.community_hide_reporters to service_role;

-- Support alerts that need a person (an automatic hide waiting for review).
-- Nothing sends them yet; the service role reads and marks them.
create table if not exists public.community_support_alerts (
  id bigserial primary key,
  user_id uuid references auth.users (id) on delete cascade,
  kind text not null check (kind in ('auto_hide')),
  details text check (details is null or char_length(details) <= 1000),
  notify_state text not null default 'pending' check (notify_state in ('pending', 'sent')),
  created_at timestamptz not null default now()
);

comment on table public.community_hides is 'C1. Hides of a person: automatic (pending review, expires) or confirmed by a moderator. No client access.';
comment on table public.community_support_alerts is 'C1. Alerts for support, such as an automatic hide waiting for review. No client access; service role reads and marks them.';

alter table public.community_hides enable row level security;
alter table public.community_support_alerts enable row level security;
revoke all on table public.community_hides from public, anon, authenticated;
revoke all on table public.community_support_alerts from public, anon, authenticated;
revoke all on sequence public.community_support_alerts_id_seq from public, anon, authenticated;
grant select on table public.community_hides to service_role;
grant select, update on table public.community_support_alerts to service_role;

comment on table public.user_reports is 'C1. Reports about a person. No client access; service role reads them. notify_state is the support-email queue (provisional answer 8).';
comment on table public.community_moderation_log is 'C1. Every moderation action, automatic (actor = system) or by the service role. No client access.';

alter table public.user_reports enable row level security;
alter table public.community_moderation_log enable row level security;
revoke all on table public.user_reports from public, anon, authenticated;
revoke all on table public.community_moderation_log from public, anon, authenticated;
revoke all on sequence public.community_moderation_log_id_seq from public, anon, authenticated;
grant select, update on table public.user_reports to service_role;
grant select on table public.community_moderation_log to service_role;

-- ---------------------------------------------------------------------------
-- Block
-- ---------------------------------------------------------------------------

create or replace function public.block_user(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  if p_user_id is null or p_user_id = me then
    raise exception 'You cannot block this account.';
  end if;

  if not exists (select 1 from auth.users users where users.id = p_user_id) then
    return jsonb_build_object('status', 'ok');
  end if;

  -- Every board either person owns, in id order, before anything changes.
  perform public.community_lock_devices(public.community_devices_of_owners(array[me, p_user_id]));

  insert into public.user_blocks (blocker_user_id, blocked_user_id)
  values (me, p_user_id)
  on conflict (blocker_user_id, blocked_user_id) do nothing;

  delete from public.board_follows follows
  using public.boards boards
  where boards.id = follows.board_id
    and (
      (follows.follower_user_id = me and boards.owner_user_id = p_user_id)
      or (follows.follower_user_id = p_user_id and boards.owner_user_id = me)
    );

  delete from public.follow_requests requests
  where (requests.requester_user_id = me and requests.owner_user_id = p_user_id)
     or (requests.requester_user_id = p_user_id and requests.owner_user_id = me);

  update public.device_share_requests share_requests
  set status = 'cancelled',
      responded_at = coalesce(share_requests.responded_at, now())
  from public.device_memberships owners
  where owners.device_id = share_requests.device_id
    and owners.role = 'owner'
    and owners.status = 'approved'
    and share_requests.status = 'pending'
    and (
      (share_requests.requester_user_id = me and owners.user_id = p_user_id)
      or (share_requests.requester_user_id = p_user_id and owners.user_id = me)
    );

  -- Finding 8: every approved viewer row between the two goes, on every
  -- device either owns, also one with no board or no follow behind it.
  update public.device_memberships viewers
  set status = 'revoked'
  from public.device_memberships owners
  where owners.device_id = viewers.device_id
    and owners.role = 'owner'
    and owners.status = 'approved'
    and viewers.role = 'viewer'
    and viewers.status = 'approved'
    and (
      (owners.user_id = me and viewers.user_id = p_user_id)
      or (owners.user_id = p_user_id and viewers.user_id = me)
    );

  -- And the projection agrees on every device either owns.
  perform public.sync_board_grants(device_id)
  from unnest(public.community_devices_of_owners(array[me, p_user_id])) as device_id;

  return jsonb_build_object('status', 'ok');
end;
$$;

revoke all on function public.block_user(uuid) from public, anon;
grant execute on function public.block_user(uuid) to authenticated;

create or replace function public.unblock_user(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  delete from public.user_blocks blocks
  where blocks.blocker_user_id = auth.uid()
    and blocks.blocked_user_id = p_user_id;

  return jsonb_build_object('status', 'ok');
end;
$$;

revoke all on function public.unblock_user(uuid) from public, anon;
grant execute on function public.unblock_user(uuid) to authenticated;

create or replace function public.list_blocked_users()
returns table (
  user_id uuid,
  handle text,
  display_name text,
  blocked_at timestamptz
)
language sql
stable
security definer
set search_path = public
as $$
  select
    blocks.blocked_user_id,
    profiles.username,
    coalesce(profiles.display_name, 'AddOne User'),
    blocks.created_at
  from public.user_blocks blocks
  left join public.profiles profiles on profiles.user_id = blocks.blocked_user_id
  where auth.uid() is not null
    and blocks.blocker_user_id = auth.uid()
  order by blocks.created_at desc;
$$;

revoke all on function public.list_blocked_users() from public, anon;
grant execute on function public.list_blocked_users() to authenticated;

-- ---------------------------------------------------------------------------
-- Report
-- ---------------------------------------------------------------------------

create or replace function public.report_user(
  p_user_id uuid,
  p_reason text,
  p_details text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  me uuid := auth.uid();
  cleaned_details text := nullif(btrim(coalesce(p_details, '')), '');
  distinct_reporters integer;
  counted_reporters uuid[];
  new_hidden_at timestamptz := now();
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  -- Original 4: expired hides lift here too, not only by pg_cron.
  perform public.lift_expired_community_hides();

  if p_reason is null or p_reason not in (
    'spam', 'harassment', 'hate', 'sexual_content', 'violence', 'self_harm',
    'impersonation', 'underage', 'other'
  ) then
    raise exception 'Unsupported report reason.';
  end if;

  if cleaned_details is not null and char_length(cleaned_details) > 1000 then
    raise exception 'Report details must be at most 1000 characters.';
  end if;

  if not public.community_take_action(me, 'report', settings.reports_per_day, interval '1 day') then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  if p_user_id is null
     or p_user_id = me
     or not exists (select 1 from auth.users users where users.id = p_user_id) then
    return jsonb_build_object('status', 'ok');
  end if;

  insert into public.user_reports (reporter_user_id, reported_user_id, reason, details, notify_state)
  values (
    me,
    p_user_id,
    p_reason,
    cleaned_details,
    case when settings.report_email_per_report then 'pending' else 'not_required' end
  )
  on conflict (reporter_user_id, reported_user_id, reason) where status = 'open' do nothing;

  -- Finding 4: who counts towards the automatic hide. Second review: each
  -- reporter once per hide cycle (any reason, open or closed report), and
  -- not one who counted towards a hide of this person that ended
  -- unconfirmed within report_reporter_cooldown.
  select coalesce(array_agg(distinct reports.reporter_user_id), '{}'::uuid[])
  into counted_reporters
  from public.user_reports reports
  join public.profiles reporters
    on reporters.user_id = reports.reporter_user_id
  join auth.users reporter_accounts
    on reporter_accounts.id = reports.reporter_user_id
  where reports.reported_user_id = p_user_id
    and reports.created_at > now() - settings.report_auto_hide_window
    and reports.created_at > coalesce(
      (select hides.lifted_at from public.community_hides hides where hides.user_id = p_user_id),
      '-infinity'::timestamptz
    )
    and reporters.community_joined_at is not null
    and reporters.community_status = 'active'
    and coalesce(reporter_accounts.created_at, now()) <= now() - settings.report_min_reporter_account_age
    and not exists (
      select 1 from public.user_blocks blocks
      where blocks.blocker_user_id = p_user_id
        and blocks.blocked_user_id = reports.reporter_user_id
    )
    and not exists (
      select 1 from public.community_hide_reporters earlier
      where earlier.user_id = p_user_id
        and earlier.reporter_user_id = reports.reporter_user_id
        and earlier.lifted_unconfirmed_at > now() - settings.report_reporter_cooldown
    );

  distinct_reporters := coalesce(array_length(counted_reporters, 1), 0);

  if distinct_reporters >= settings.report_auto_hide_reporters then
    update public.profiles profiles
    set community_status = 'hidden',
        updated_at = now()
    where profiles.user_id = p_user_id
      and profiles.community_status = 'active';

    if found then
      insert into public.community_hides (user_id, source, hidden_at, expires_at, lifted_at)
      values (p_user_id, 'auto', new_hidden_at, now() + settings.report_auto_hide_duration, null)
      on conflict (user_id) do update
      set source = 'auto', hidden_at = excluded.hidden_at, expires_at = excluded.expires_at, lifted_at = null;

      insert into public.community_hide_reporters (user_id, reporter_user_id, hidden_at)
      select p_user_id, counted.reporter_user_id, new_hidden_at
      from unnest(counted_reporters) as counted(reporter_user_id)
      on conflict do nothing;

      insert into public.community_support_alerts (user_id, kind, details)
      values (p_user_id, 'auto_hide',
        distinct_reporters || ' reporters in ' || settings.report_auto_hide_window::text
        || '; lifts at ' || to_char(timezone('UTC', now() + settings.report_auto_hide_duration), 'YYYY-MM-DD HH24:MI') || ' UTC unless confirmed');

      insert into public.community_moderation_log (user_id, action, actor, note)
      values (p_user_id, 'auto_hide', 'system', distinct_reporters || ' reporters in ' || settings.report_auto_hide_window::text);
    end if;
  end if;

  return jsonb_build_object('status', 'ok');
end;
$$;

revoke all on function public.report_user(uuid, text, text) from public, anon;
grant execute on function public.report_user(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Moderation (service role)
-- ---------------------------------------------------------------------------

create or replace function public.moderate_community_user(
  p_user_id uuid,
  p_action text,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  target_profile public.profiles;
begin
  if p_action is null or p_action not in (
    'suspend', 'unsuspend', 'hide', 'unhide', 'clear_name', 'clear_handle', 'clear_avatar', 'close_reports'
  ) then
    raise exception 'Unsupported moderation action.';
  end if;

  select * into target_profile from public.profiles profiles where profiles.user_id = p_user_id for update;
  if not found then
    raise exception 'Profile not found.';
  end if;

  if p_action = 'suspend' then
    update public.profiles set community_status = 'suspended', updated_at = now() where user_id = p_user_id;
    -- A suspended person shares nothing new.
    update public.boards set visibility = 'private' where owner_user_id = p_user_id and visibility <> 'private';
    delete from public.follow_requests where requester_user_id = p_user_id and legacy_board_id is null;
  elsif p_action in ('unsuspend', 'unhide') then
    update public.profiles set community_status = 'active', updated_at = now() where user_id = p_user_id;
    -- An automatic hide lifted before anyone confirmed it: its reporters
    -- cool down (original 4).
    update public.community_hide_reporters reporters
    set lifted_unconfirmed_at = now()
    from public.community_hides hides
    where hides.user_id = p_user_id
      and hides.source = 'auto'
      and hides.lifted_at is null
      and reporters.user_id = hides.user_id
      and reporters.hidden_at = hides.hidden_at
      and reporters.lifted_unconfirmed_at is null;
    update public.community_hides set lifted_at = now() where user_id = p_user_id and lifted_at is null;
  elsif p_action = 'hide' then
    -- Also confirms an automatic hide: it no longer lifts by itself.
    update public.profiles set community_status = 'hidden', updated_at = now()
    where user_id = p_user_id and community_status = 'active';
    insert into public.community_hides (user_id, source, hidden_at, expires_at, lifted_at)
    values (p_user_id, 'moderator', now(), null, null)
    on conflict (user_id) do update
    set source = 'moderator',
        hidden_at = case when community_hides.lifted_at is null then community_hides.hidden_at else excluded.hidden_at end,
        expires_at = null,
        lifted_at = null;
  elsif p_action = 'clear_name' then
    update public.profiles set display_name = 'AddOne member', updated_at = now() where user_id = p_user_id;
  elsif p_action = 'clear_handle' then
    if target_profile.username is not null then
      insert into public.held_handles (handle, held_until)
      values (lower(target_profile.username), now() + settings.handle_hold_after_deletion)
      on conflict (handle) do update set held_until = greatest(held_handles.held_until, excluded.held_until);
    end if;
    -- Without a handle the person cannot be found; they may join again with
    -- a new one.
    update public.profiles set username = null, community_joined_at = null, updated_at = now() where user_id = p_user_id;
    update public.boards set visibility = 'private' where owner_user_id = p_user_id and visibility <> 'private';
  elsif p_action = 'clear_avatar' then
    update public.profiles set avatar_url = null, updated_at = now() where user_id = p_user_id;
    perform public.remove_profile_avatar_objects(p_user_id);
  elsif p_action = 'close_reports' then
    update public.user_reports
    set status = 'closed', resolved_at = now(), resolution = left(p_note, 1000)
    where reported_user_id = p_user_id and status = 'open';
  end if;

  insert into public.community_moderation_log (user_id, action, actor, note)
  values (p_user_id, p_action, 'service_role', left(p_note, 2000));

  return jsonb_build_object('status', 'ok', 'action', p_action);
end;
$$;

revoke all on function public.moderate_community_user(uuid, text, text) from public, anon, authenticated;
grant execute on function public.moderate_community_user(uuid, text, text) to service_role;

-- Lifts automatic hides whose review time passed without a moderator
-- confirming them. Runs hourly via pg_cron; the service role may run it; and
-- (second review, original 4) every community RPC that reads a person's
-- status calls it first, so the lift does not depend on pg_cron. A row
-- another transaction is lifting is skipped, not waited for.
create or replace function public.lift_expired_community_hides()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  lifted integer := 0;
  expired record;
begin
  for expired in
    select hides.user_id
    from public.community_hides hides
    where hides.source = 'auto'
      and hides.lifted_at is null
      and hides.expires_at <= now()
    order by hides.user_id
    for update skip locked
  loop
    update public.community_hide_reporters reporters
    set lifted_unconfirmed_at = now()
    from public.community_hides hides
    where hides.user_id = expired.user_id
      and reporters.user_id = hides.user_id
      and reporters.hidden_at = hides.hidden_at
      and reporters.lifted_unconfirmed_at is null;

    update public.community_hides set lifted_at = now() where user_id = expired.user_id;

    update public.profiles
    set community_status = 'active', updated_at = now()
    where user_id = expired.user_id
      and community_status = 'hidden';

    insert into public.community_moderation_log (user_id, action, actor, note)
    values (expired.user_id, 'auto_hide_lifted', 'system', 'not confirmed within the review time');

    lifted := lifted + 1;
  end loop;

  return lifted;
end;
$$;

revoke all on function public.lift_expired_community_hides() from public, anon, authenticated;
grant execute on function public.lift_expired_community_hides() to service_role;

do $$
declare
  existing_job bigint;
begin
  if to_regclass('cron.job') is null then
    raise notice 'pg_cron is not installed; addone-lift-community-hides was not scheduled (expired hides are still lifted by the community reads).';
    return;
  end if;

  select jobid into existing_job from cron.job where jobname = 'addone-lift-community-hides';
  if existing_job is not null then
    perform cron.unschedule(existing_job);
  end if;

  perform cron.schedule(
    'addone-lift-community-hides',
    '17 * * * *',
    'select public.lift_expired_community_hides()'
  );
end;
$$;

commit;
