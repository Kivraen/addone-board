create table public.account_deletion_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  requested_email text,
  note text,
  source text not null default 'in_app',
  status text not null default 'pending',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_requested_at timestamptz not null default now(),
  resolved_at timestamptz
);

alter table public.account_deletion_requests
add constraint account_deletion_requests_status_check
check (status in ('pending', 'in_review', 'completed', 'cancelled'));

create unique index account_deletion_requests_open_request_idx
on public.account_deletion_requests (user_id)
where status in ('pending', 'in_review');

create index account_deletion_requests_status_created_at_idx
on public.account_deletion_requests (status, created_at desc);

alter table public.account_deletion_requests enable row level security;

drop trigger if exists set_account_deletion_requests_updated_at on public.account_deletion_requests;
create trigger set_account_deletion_requests_updated_at
before update on public.account_deletion_requests
for each row
execute function public.set_updated_at();

create policy "Users can view their own account deletion requests"
on public.account_deletion_requests
for select
to authenticated
using (user_id = auth.uid());

create or replace function public.request_account_deletion(
  p_note text default null,
  p_source text default 'in_app'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  current_user_id uuid := auth.uid();
  current_email text := nullif(trim(coalesce(auth.jwt() ->> 'email', '')), '');
  normalized_note text := nullif(trim(p_note), '');
  normalized_source text := coalesce(nullif(trim(p_source), ''), 'in_app');
  existing_request public.account_deletion_requests;
  created_request public.account_deletion_requests;
begin
  if current_user_id is null then
    raise exception 'Authentication required.';
  end if;

  select *
  into existing_request
  from public.account_deletion_requests requests
  where requests.user_id = current_user_id
    and requests.status in ('pending', 'in_review')
  order by requests.created_at desc
  limit 1
  for update;

  if found then
    update public.account_deletion_requests requests
    set
      last_requested_at = now(),
      note = coalesce(normalized_note, requests.note),
      source = normalized_source,
      requested_email = coalesce(requests.requested_email, current_email),
      metadata = requests.metadata || jsonb_build_object('request_origin', normalized_source)
    where requests.id = existing_request.id
    returning * into existing_request;

    return jsonb_build_object(
      'already_open', true,
      'last_requested_at', existing_request.last_requested_at,
      'request_id', existing_request.id,
      'requested_at', existing_request.created_at,
      'requested_email', existing_request.requested_email,
      'status', existing_request.status
    );
  end if;

  insert into public.account_deletion_requests (
    user_id,
    requested_email,
    note,
    source,
    metadata
  )
  values (
    current_user_id,
    current_email,
    normalized_note,
    normalized_source,
    jsonb_build_object('request_origin', normalized_source)
  )
  returning * into created_request;

  return jsonb_build_object(
    'already_open', false,
    'last_requested_at', created_request.last_requested_at,
    'request_id', created_request.id,
    'requested_at', created_request.created_at,
    'requested_email', created_request.requested_email,
    'status', created_request.status
  );
end;
$$;

revoke all on function public.request_account_deletion(text, text) from public;
grant execute on function public.request_account_deletion(text, text) to authenticated;
