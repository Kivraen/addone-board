begin;

create extension if not exists pgcrypto with schema extensions;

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

  target_email_hash := encode(extensions.digest(target_email, 'sha256'), 'hex');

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
    email = excluded.email,
    user_id = coalesce(excluded.user_id, public.email_vendor_deletion_queue.user_id),
    status = 'pending',
    requested_at = now(),
    processed_at = null,
    last_error = null,
    metadata = public.email_vendor_deletion_queue.metadata || excluded.metadata,
    updated_at = now();
end;
$$;

comment on function public.queue_email_vendor_deletion_for_user(uuid, text, jsonb) is
  'Queues or re-queues vendor-side email contact deletion before auth.users can be removed, so Brevo contact purge does not depend on auth email still existing.';

revoke all on function public.queue_email_vendor_deletion_for_user(uuid, text, jsonb) from public;
revoke execute on function public.queue_email_vendor_deletion_for_user(uuid, text, jsonb) from anon, authenticated;
grant execute on function public.queue_email_vendor_deletion_for_user(uuid, text, jsonb) to service_role;

commit;
