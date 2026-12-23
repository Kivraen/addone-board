begin;

create extension if not exists pgcrypto;

create table if not exists public.email_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  all_non_service_email_enabled boolean not null default true,
  board_progress_enabled boolean not null default true,
  habit_coaching_enabled boolean not null default true,
  product_news_enabled boolean not null default true,
  source text not null default 'default_on_signup',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.email_lifecycle_state (
  user_id uuid primary key references auth.users(id) on delete cascade,
  first_habit_created_at timestamptz,
  first_habit_device_id uuid references public.devices(id) on delete set null,
  first_habit_board_id uuid references public.boards(id) on delete set null,
  first_habit_history_era integer,
  founder_welcome_queued_at timestamptz,
  founder_welcome_sent_at timestamptz,
  brevo_contact_synced_at timestamptz,
  suppressed_at timestamptz,
  suppression_reason text,
  deletion_requested_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.email_outbox (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  email_kind text not null,
  dedupe_key text not null,
  status text not null default 'queued',
  recipient_email text,
  brevo_template_id integer,
  brevo_message_id text,
  payload jsonb not null default '{}'::jsonb,
  last_error text,
  attempts integer not null default 0,
  available_at timestamptz not null default now(),
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint email_outbox_status_check check (status in ('queued', 'processing', 'sent', 'skipped', 'suppressed', 'failed'))
);

create unique index if not exists email_outbox_dedupe_key_idx
  on public.email_outbox (dedupe_key);

create index if not exists email_outbox_status_available_idx
  on public.email_outbox (status, available_at, created_at);

create table if not exists public.email_preference_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique,
  scope text not null default 'manage',
  expires_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz not null default now(),
  constraint email_preference_tokens_scope_check check (scope in ('manage', 'unsubscribe_all'))
);

create index if not exists email_preference_tokens_user_id_idx
  on public.email_preference_tokens (user_id);

create table if not exists public.brevo_webhook_events (
  id uuid primary key default gen_random_uuid(),
  payload_hash text not null unique,
  event_type text,
  email text,
  user_id uuid references auth.users(id) on delete set null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists brevo_webhook_events_email_created_idx
  on public.brevo_webhook_events (lower(email), created_at desc);

drop trigger if exists email_preferences_set_updated_at on public.email_preferences;
create trigger email_preferences_set_updated_at
before update on public.email_preferences
for each row
execute function public.set_updated_at();

drop trigger if exists email_lifecycle_state_set_updated_at on public.email_lifecycle_state;
create trigger email_lifecycle_state_set_updated_at
before update on public.email_lifecycle_state
for each row
execute function public.set_updated_at();

drop trigger if exists email_outbox_set_updated_at on public.email_outbox;
create trigger email_outbox_set_updated_at
before update on public.email_outbox
for each row
execute function public.set_updated_at();

alter table public.email_preferences enable row level security;
alter table public.email_lifecycle_state enable row level security;
alter table public.email_outbox enable row level security;
alter table public.email_preference_tokens enable row level security;
alter table public.brevo_webhook_events enable row level security;

drop policy if exists "email_preferences_select_own" on public.email_preferences;
create policy "email_preferences_select_own"
on public.email_preferences
for select
to authenticated
using (user_id = auth.uid());

drop policy if exists "email_preferences_insert_own" on public.email_preferences;
create policy "email_preferences_insert_own"
on public.email_preferences
for insert
to authenticated
with check (user_id = auth.uid());

drop policy if exists "email_preferences_update_own" on public.email_preferences;
create policy "email_preferences_update_own"
on public.email_preferences
for update
to authenticated
using (user_id = auth.uid())
with check (user_id = auth.uid());

drop policy if exists "email_lifecycle_state_select_own" on public.email_lifecycle_state;
create policy "email_lifecycle_state_select_own"
on public.email_lifecycle_state
for select
to authenticated
using (user_id = auth.uid());

grant select, insert, update on public.email_preferences to authenticated;
grant select on public.email_lifecycle_state to authenticated;
revoke all on public.email_outbox from anon, authenticated;
revoke all on public.email_preference_tokens from anon, authenticated;
revoke all on public.brevo_webhook_events from anon, authenticated;
grant all on public.email_preferences to service_role;
grant all on public.email_lifecycle_state to service_role;
grant all on public.email_outbox to service_role;
grant all on public.email_preference_tokens to service_role;
grant all on public.brevo_webhook_events to service_role;

create or replace function public.suppress_email_lifecycle_for_user(
  p_user_id uuid,
  p_reason text,
  p_metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_reason text := coalesce(nullif(trim(p_reason), ''), 'suppressed');
  normalized_metadata jsonb := coalesce(p_metadata, '{}'::jsonb);
begin
  if p_user_id is null then
    return;
  end if;

  insert into public.email_preferences (
    user_id,
    all_non_service_email_enabled,
    board_progress_enabled,
    habit_coaching_enabled,
    product_news_enabled,
    source
  )
  values (
    p_user_id,
    false,
    false,
    false,
    false,
    normalized_reason
  )
  on conflict (user_id)
  do update
  set
    all_non_service_email_enabled = false,
    board_progress_enabled = false,
    habit_coaching_enabled = false,
    product_news_enabled = false,
    source = normalized_reason,
    updated_at = now();

  insert into public.email_lifecycle_state (
    user_id,
    suppressed_at,
    suppression_reason,
    deletion_requested_at,
    metadata
  )
  values (
    p_user_id,
    now(),
    normalized_reason,
    case when normalized_reason like 'account_deletion%' then now() else null end,
    jsonb_build_object('suppression_source', normalized_reason) || normalized_metadata
  )
  on conflict (user_id)
  do update
  set
    suppressed_at = now(),
    suppression_reason = normalized_reason,
    deletion_requested_at = case
      when normalized_reason like 'account_deletion%' then now()
      else public.email_lifecycle_state.deletion_requested_at
    end,
    metadata = public.email_lifecycle_state.metadata || jsonb_build_object('suppression_source', normalized_reason) || normalized_metadata,
    updated_at = now();

  update public.email_outbox
  set
    status = 'suppressed',
    last_error = normalized_reason,
    processed_at = coalesce(processed_at, now()),
    updated_at = now()
  where user_id = p_user_id
    and status in ('queued', 'processing', 'failed');
end;
$$;

revoke all on function public.suppress_email_lifecycle_for_user(uuid, text, jsonb) from public;
revoke execute on function public.suppress_email_lifecycle_for_user(uuid, text, jsonb) from anon, authenticated;
grant execute on function public.suppress_email_lifecycle_for_user(uuid, text, jsonb) to service_role;

create or replace function public.suppress_email_lifecycle_by_email(
  p_email text,
  p_reason text,
  p_metadata jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  normalized_email text := nullif(trim(lower(p_email)), '');
  target_user_id uuid;
begin
  if normalized_email is null then
    return null;
  end if;

  select users.id
  into target_user_id
  from auth.users users
  where lower(users.email) = normalized_email
  limit 1;

  if target_user_id is null then
    return null;
  end if;

  perform public.suppress_email_lifecycle_for_user(target_user_id, p_reason, p_metadata);
  return target_user_id;
end;
$$;

revoke all on function public.suppress_email_lifecycle_by_email(text, text, jsonb) from public;
revoke execute on function public.suppress_email_lifecycle_by_email(text, text, jsonb) from anon, authenticated;
grant execute on function public.suppress_email_lifecycle_by_email(text, text, jsonb) to service_role;

create or replace function public.mark_first_habit_created_for_email_lifecycle(
  p_device_id uuid,
  p_habit_started_on_local date default null,
  p_history_era integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
  target_device public.devices;
  target_board public.boards;
  prefs public.email_preferences;
  existing_state public.email_lifecycle_state;
  queued_outbox public.email_outbox;
  resolved_history_era integer;
  has_open_deletion boolean := false;
begin
  if current_user_id is null then
    raise exception 'Authentication required.';
  end if;

  if not public.is_device_owner(p_device_id) then
    raise exception 'Only the owner can mark habit email lifecycle for this device.';
  end if;

  select *
  into target_device
  from public.devices
  where id = p_device_id;

  if not found or target_device.board_id is null then
    return jsonb_build_object('queued', false, 'reason', 'missing_board');
  end if;

  select *
  into target_board
  from public.boards
  where id = target_device.board_id;

  resolved_history_era := coalesce(p_history_era, target_board.active_history_era, 1);

  insert into public.email_preferences (user_id, source)
  values (current_user_id, 'default_on_signup')
  on conflict (user_id) do nothing;

  select *
  into prefs
  from public.email_preferences
  where user_id = current_user_id;

  select exists (
    select 1
    from public.account_deletion_requests requests
    where requests.user_id = current_user_id
      and requests.status in ('pending', 'in_review')
  )
  into has_open_deletion;

  if has_open_deletion then
    perform public.suppress_email_lifecycle_for_user(
      current_user_id,
      'account_deletion_requested',
      jsonb_build_object('source', 'first_habit_marker')
    );

    return jsonb_build_object('queued', false, 'reason', 'account_deletion_requested');
  end if;

  select *
  into existing_state
  from public.email_lifecycle_state
  where user_id = current_user_id
  for update;

  if found and existing_state.first_habit_created_at is not null then
    return jsonb_build_object('queued', false, 'reason', 'first_habit_already_recorded');
  end if;

  insert into public.email_lifecycle_state (
    user_id,
    first_habit_created_at,
    first_habit_device_id,
    first_habit_board_id,
    first_habit_history_era,
    metadata
  )
  values (
    current_user_id,
    now(),
    p_device_id,
    target_device.board_id,
    resolved_history_era,
    jsonb_build_object(
      'habit_started_on_local', p_habit_started_on_local,
      'source', 'app_first_habit_created'
    )
  )
  on conflict (user_id)
  do update
  set
    first_habit_created_at = coalesce(public.email_lifecycle_state.first_habit_created_at, excluded.first_habit_created_at),
    first_habit_device_id = coalesce(public.email_lifecycle_state.first_habit_device_id, excluded.first_habit_device_id),
    first_habit_board_id = coalesce(public.email_lifecycle_state.first_habit_board_id, excluded.first_habit_board_id),
    first_habit_history_era = coalesce(public.email_lifecycle_state.first_habit_history_era, excluded.first_habit_history_era),
    metadata = public.email_lifecycle_state.metadata || excluded.metadata,
    updated_at = now();

  if not (
    prefs.all_non_service_email_enabled
    and prefs.board_progress_enabled
  ) then
    return jsonb_build_object('queued', false, 'reason', 'preference_disabled');
  end if;

  insert into public.email_outbox (
    user_id,
    email_kind,
    dedupe_key,
    status,
    payload
  )
  values (
    current_user_id,
    'founder_welcome_first_habit_v1',
    'founder_welcome_first_habit_v1:' || current_user_id::text,
    'queued',
    jsonb_build_object(
      'device_id', p_device_id,
      'board_id', target_device.board_id,
      'history_era', resolved_history_era,
      'habit_started_on_local', p_habit_started_on_local
    )
  )
  on conflict (dedupe_key) do nothing
  returning * into queued_outbox;

  if queued_outbox.id is null then
    return jsonb_build_object('queued', false, 'reason', 'outbox_duplicate');
  end if;

  update public.email_lifecycle_state
  set
    founder_welcome_queued_at = now(),
    updated_at = now()
  where user_id = current_user_id;

  return jsonb_build_object(
    'queued', true,
    'outbox_id', queued_outbox.id,
    'email_kind', queued_outbox.email_kind
  );
end;
$$;

revoke all on function public.mark_first_habit_created_for_email_lifecycle(uuid, date, integer) from public;
revoke execute on function public.mark_first_habit_created_for_email_lifecycle(uuid, date, integer) from anon;
grant execute on function public.mark_first_habit_created_for_email_lifecycle(uuid, date, integer) to authenticated;

create or replace function public.scrub_user_for_pending_deletion(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if p_user_id is null then
    return;
  end if;

  perform public.suppress_email_lifecycle_for_user(
    p_user_id,
    'account_deletion_requested',
    jsonb_build_object('source', 'scrub_user_for_pending_deletion')
  );

  update public.profiles
  set
    display_name = 'Former AddOne user',
    first_name = null,
    last_name = null,
    username = null,
    avatar_url = null,
    updated_at = now()
  where user_id = p_user_id;

  delete from public.device_memberships
  where user_id = p_user_id
     or device_id in (
       select dm.device_id
       from public.device_memberships dm
       where dm.user_id = p_user_id
         and dm.role = 'owner'
     );

  update auth.users
  set banned_until = now() + interval '7 days'
  where id = p_user_id;

  delete from auth.refresh_tokens where user_id = p_user_id::text;
  delete from auth.sessions where user_id = p_user_id;
end;
$$;

comment on function public.scrub_user_for_pending_deletion is
  'Called by account deletion flows. Also suppresses AddOne non-service email before blanking profile, removing memberships, and killing sessions.';

revoke all on function public.scrub_user_for_pending_deletion(uuid) from public;
revoke execute on function public.scrub_user_for_pending_deletion(uuid) from anon, authenticated;
grant execute on function public.scrub_user_for_pending_deletion(uuid) to service_role;

commit;
