begin;

create table if not exists public.email_vendor_deletion_queue (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'brevo',
  user_id uuid,
  email text,
  email_sha256 text not null,
  status text not null default 'pending',
  requested_at timestamptz not null default now(),
  processed_at timestamptz,
  last_error text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint email_vendor_deletion_queue_provider_check check (provider in ('brevo')),
  constraint email_vendor_deletion_queue_status_check check (status in ('pending', 'processing', 'deleted', 'failed'))
);

create unique index if not exists email_vendor_deletion_queue_provider_email_uidx
  on public.email_vendor_deletion_queue (provider, email_sha256);

create index if not exists email_vendor_deletion_queue_status_idx
  on public.email_vendor_deletion_queue (provider, status, requested_at);

drop trigger if exists email_vendor_deletion_queue_set_updated_at on public.email_vendor_deletion_queue;
create trigger email_vendor_deletion_queue_set_updated_at
before update on public.email_vendor_deletion_queue
for each row
execute function public.set_updated_at();

alter table public.email_vendor_deletion_queue enable row level security;
revoke all on public.email_vendor_deletion_queue from anon, authenticated;
grant all on public.email_vendor_deletion_queue to service_role;

alter table public.feedback_survey_tokens
  alter column expires_at set default (now() + interval '180 days');

update public.feedback_survey_tokens
set expires_at = created_at + interval '180 days'
where expires_at is null;

create or replace function public.queue_email_vendor_deletion_for_user(
  p_user_id uuid,
  p_provider text default 'brevo',
  p_metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  normalized_provider text := coalesce(nullif(trim(lower(p_provider)), ''), 'brevo');
  normalized_metadata jsonb := coalesce(p_metadata, '{}'::jsonb);
  target_email text;
  target_email_hash text;
begin
  if p_user_id is null then
    return;
  end if;

  if normalized_provider <> 'brevo' then
    raise exception 'Unsupported email vendor deletion provider: %', normalized_provider;
  end if;

  select lower(trim(users.email))
  into target_email
  from auth.users users
  where users.id = p_user_id
  limit 1;

  if target_email is null or target_email = '' then
    return;
  end if;

  target_email_hash := encode(digest(target_email, 'sha256'), 'hex');

  insert into public.email_vendor_deletion_queue (
    provider,
    user_id,
    email,
    email_sha256,
    status,
    metadata
  )
  values (
    normalized_provider,
    p_user_id,
    target_email,
    target_email_hash,
    'pending',
    normalized_metadata
  )
  on conflict (provider, email_sha256)
  do update
  set
    email = coalesce(public.email_vendor_deletion_queue.email, excluded.email),
    user_id = coalesce(public.email_vendor_deletion_queue.user_id, excluded.user_id),
    status = case
      when public.email_vendor_deletion_queue.status = 'deleted' then 'deleted'
      else 'pending'
    end,
    requested_at = case
      when public.email_vendor_deletion_queue.status = 'deleted' then public.email_vendor_deletion_queue.requested_at
      else now()
    end,
    last_error = null,
    metadata = public.email_vendor_deletion_queue.metadata || excluded.metadata,
    updated_at = now();
end;
$$;

comment on function public.queue_email_vendor_deletion_for_user(uuid, text, jsonb) is
  'Queues vendor-side email contact deletion before auth.users can be removed, so Brevo contact purge does not depend on auth email still existing.';

revoke all on function public.queue_email_vendor_deletion_for_user(uuid, text, jsonb) from public;
revoke execute on function public.queue_email_vendor_deletion_for_user(uuid, text, jsonb) from anon, authenticated;
grant execute on function public.queue_email_vendor_deletion_for_user(uuid, text, jsonb) to service_role;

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

  perform public.queue_email_vendor_deletion_for_user(
    p_user_id,
    'brevo',
    jsonb_build_object('source', 'scrub_user_for_pending_deletion')
  );

  perform public.suppress_email_lifecycle_for_user(
    p_user_id,
    'account_deletion_requested',
    jsonb_build_object('source', 'scrub_user_for_pending_deletion')
  );

  delete from public.feedback_survey_responses
  where user_id = p_user_id;

  delete from public.feedback_survey_tokens
  where user_id = p_user_id;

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
  'Called by account deletion flows. Queues Brevo contact deletion, suppresses AddOne non-service email, removes survey feedback, blanks profile, removes memberships, and kills sessions.';

revoke all on function public.scrub_user_for_pending_deletion(uuid) from public;
revoke execute on function public.scrub_user_for_pending_deletion(uuid) from anon, authenticated;
grant execute on function public.scrub_user_for_pending_deletion(uuid) to service_role;

create or replace function public.process_pending_account_deletions()
returns integer
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  processed_count integer := 0;
  target_record record;
begin
  for target_record in
    select id, user_id
    from public.account_deletion_requests
    where status in ('pending', 'in_review')
      and last_requested_at < now() - interval '7 days'
    for update skip locked
  loop
    -- Last chance before auth.users cascades remove user-linked rows.
    perform public.queue_factory_reset_for_user_devices(target_record.user_id);
    perform public.queue_email_vendor_deletion_for_user(
      target_record.user_id,
      'brevo',
      jsonb_build_object('source', 'process_pending_account_deletions')
    );

    update public.account_deletion_requests
    set status = 'completed',
        resolved_at = now(),
        updated_at = now()
    where id = target_record.id;

    delete from auth.users where id = target_record.user_id;

    processed_count := processed_count + 1;
  end loop;

  return processed_count;
end;
$$;

comment on function public.process_pending_account_deletions is
  'Daily cron job; queues final hardware and email-vendor cleanup, then deletes auth.users for account deletion requests older than 7 days.';

revoke all on function public.process_pending_account_deletions() from public;
revoke execute on function public.process_pending_account_deletions() from anon, authenticated;
grant execute on function public.process_pending_account_deletions() to service_role;

commit;
