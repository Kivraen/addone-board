-- A sign-in can end without the app on the phone knowing, for example when the account is deleted elsewhere.
-- Its widgets then empty themselves. While they are switched off, or the key is good, the answer is no.
begin;

create function public.widget_sign_in_ended(p_key text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select settings.widgets from public.notification_settings settings), false)
    and not exists (
      select 1
      from public.widget_phones phones
      join auth.sessions sessions on sessions.id = phones.session_id and sessions.user_id = phones.user_id
      where phones.key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex')
    );
$$;

revoke all on function public.widget_sign_in_ended(text) from public, anon, authenticated;
grant execute on function public.widget_sign_in_ended(text) to service_role;

commit;
