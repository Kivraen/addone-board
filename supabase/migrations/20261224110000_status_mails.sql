begin;

-- Status mails: what the hourly job (brevo-lifecycle-sync?action=status) reads and remembers.
-- Counts and sizes only, never a name, an email address or an id. See Docs/ops/status-mails.md.
--
--   ops_state           what was mailed and when, the server's own figures, and the date of
--                       the last good backup.
--   ops_ignored_users   our own accounts, left out of the counts. Filled by hand on the live
--                       server; the ids stay out of this repository.
--   ops_status(since)   the figures. "since" is the end of the last news mail.
--   ops_begin_run() and ops_end_run()
--                       one run at a time: the server's script may call twice, and a mail must go
--                       out once. A run that died counts as over after 5 minutes.

create table public.ops_state (
  key text primary key check (key ~ '^[a-z][a-z0-9_:-]{0,80}$'),
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table public.ops_ignored_users (
  user_id uuid primary key references auth.users (id) on delete cascade
);

comment on table public.ops_state is 'Memory of the status mails. No client access.';
comment on table public.ops_ignored_users is 'Our own accounts, not counted in the status mails. No client access.';

alter table public.ops_state enable row level security;
alter table public.ops_ignored_users enable row level security;
revoke all on table public.ops_state, public.ops_ignored_users from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.ops_state to service_role;

create function public.ops_status(p_since timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  figures jsonb;
  file_bytes bigint;
  cron_failures integer;
begin
  with people as (
    -- Asking for a code already makes an account. A person has joined once a code was used.
    select users.email_confirmed_at as joined_at
    from auth.users as users
    where users.email_confirmed_at is not null
      and not exists (select 1 from public.ops_ignored_users as ours where ours.user_id = users.id)
  ),
  boards as (
    select devices.id, devices.last_seen_at, min(memberships.created_at) as owned_since,
      bool_or(coalesce(identities.origin = 'self_registered', false)) as self_built,
      min(identities.created_at) as registered_at
    from public.devices as devices
    join public.device_memberships as memberships on memberships.device_id = devices.id and memberships.role = 'owner'
    left join public.device_identities as identities on identities.device_id = devices.id
    where not exists (select 1 from public.ops_ignored_users as ours where ours.user_id = memberships.user_id)
    group by devices.id
    -- Former owners stay in the table. They count for "owned since", but a removed board is no board.
    having bool_or(memberships.status = 'approved')
  )
  select jsonb_build_object(
    'at', now(),
    'people', (select count(*) from people),
    'people_new', (select count(*) from people where joined_at > p_since and joined_at <= now()),
    'people_30d', (select count(*) from people where joined_at > now() - interval '30 days'),
    'boards', (select count(*) from boards),
    'boards_self_built', (select count(*) from boards where self_built),
    -- A board that moves to another owner is not new.
    'self_built_new', (select count(*) from boards
      where self_built and owned_since > p_since and owned_since <= now() and registered_at > p_since - interval '30 days'),
    'boards_seen_7d', (select count(*) from boards where last_seen_at > now() - interval '7 days'),
    'boards_used_7d', (select count(*) from boards where exists (
      select 1 from public.device_day_states as days
      where days.device_id = boards.id and days.is_done and days.local_date > current_date - 7 and days.updated_at > now() - interval '7 days'))
  ) into figures;

  -- Whether boards reach the server concerns every board, ours too.
  figures := figures || jsonb_build_object(
    'seen_2d', (select count(*) from public.devices where last_seen_at > now() - interval '2 days'),
    'seen_3h', (select count(*) from public.devices where last_seen_at > now() - interval '3 hours'),
    'commands_stuck', (
      select count(*) from public.device_commands as commands
      join public.devices as devices on devices.id = commands.device_id
      where commands.status = 'queued' and commands.requested_at < now() - interval '1 hour'
        and commands.requested_at > now() - interval '2 days' and devices.last_seen_at > now() - interval '15 minutes'),
    'reports_waiting', (select count(*) from public.user_reports where notify_state = 'pending' and created_at < now() - interval '3 hours')
      + (select count(*) from public.problem_reports where notify_state = 'pending' and created_at < now() - interval '3 hours'),
    'mails_failed_1d', (select count(*) from public.email_outbox where status = 'failed' and updated_at > now() - interval '1 day'),
    'new_board_limit_1d', (select count(*) from public.device_identity_events where kind in ('global_alert', 'global_cap') and created_at > now() - interval '1 day'),
    'database_bytes', pg_catalog.pg_database_size(pg_catalog.current_database())
  );

  -- Null means "could not be read", and the mail says so.
  begin
    execute $q$select coalesce(sum((metadata ->> 'size')::bigint), 0) from storage.objects$q$ into file_bytes;
  exception when others then
    file_bytes := null;
  end;
  begin
    execute $q$select count(distinct jobid) from cron.job_run_details where status = 'failed' and start_time > now() - interval '1 day'$q$ into cron_failures;
  exception when others then
    cron_failures := null;
  end;

  return figures || jsonb_build_object('file_bytes', file_bytes, 'cron_failures_1d', cron_failures);
end;
$$;

revoke all on function public.ops_status(timestamptz) from public, anon, authenticated;
grant execute on function public.ops_status(timestamptz) to service_role;

create function public.ops_begin_run()
returns boolean
language sql
security definer
set search_path = ''
as $$
  with begun as (
    insert into public.ops_state as state (key, value, updated_at) values ('run', 'true'::jsonb, now())
    on conflict (key) do update set value = 'true'::jsonb, updated_at = now()
      where state.value = 'false'::jsonb or state.updated_at < now() - interval '5 minutes'
    returning 1
  )
  select exists (select 1 from begun);
$$;

create function public.ops_end_run()
returns void
language sql
security definer
set search_path = ''
as $$
  update public.ops_state set value = 'false'::jsonb, updated_at = now() where key = 'run';
$$;

revoke all on function public.ops_begin_run() from public, anon, authenticated;
revoke all on function public.ops_end_run() from public, anon, authenticated;
grant execute on function public.ops_begin_run() to service_role;
grant execute on function public.ops_end_run() to service_role;

commit;
