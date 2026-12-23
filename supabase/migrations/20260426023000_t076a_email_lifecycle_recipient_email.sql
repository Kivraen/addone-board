begin;

create or replace function public.get_email_lifecycle_recipient_email(p_user_id uuid)
returns text
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  recipient_email text;
begin
  if p_user_id is null then
    return null;
  end if;

  select lower(nullif(trim(users.email), ''))
  into recipient_email
  from auth.users users
  where users.id = p_user_id
    and users.deleted_at is null
  limit 1;

  return recipient_email;
end;
$$;

comment on function public.get_email_lifecycle_recipient_email(uuid) is
  'Service-role lifecycle email helper. Returns the auth email for a queued lifecycle recipient without exposing auth.users to app clients.';

revoke all on function public.get_email_lifecycle_recipient_email(uuid) from public;
revoke execute on function public.get_email_lifecycle_recipient_email(uuid) from anon, authenticated;
grant execute on function public.get_email_lifecycle_recipient_email(uuid) to service_role;

commit;
