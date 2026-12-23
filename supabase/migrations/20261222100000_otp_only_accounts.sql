begin;

-- Close the sign-up gap (from PR 12, security review 2026-10).
--
-- AddOne signs people in with an emailed code only, but Supabase Auth still
-- accepts POST /auth/v1/signup with a password. Anyone could register another
-- person's email first; when that person later signs in with a code they land
-- in the same account, and the stranger's password still opens it.
--
-- This file removes passwords: a trigger clears any password written to
-- auth.users, and the ones that exist are cleared. Supabase Auth itself writes
-- a random password when a new person asks for a code (seen on GoTrue
-- v2.185.0), so writes are cleared, never refused: refusing would break
-- sign-up.
--
-- THE OTHER HALF IS A DASHBOARD SETTING. While "Confirm email" is off,
-- /signup also hands the stranger a session at once, and that session keeps
-- working after the real person signs in, whatever happens to the password
-- (checked against GoTrue v2.185.0). So, per project, in this order:
--   1. put {{ .Token }} in the "Confirm signup" email template
--      (supabase/templates/confirmation.html),
--   2. turn on "Confirm email",
--   3. apply this file, which also ends sessions that were opened with a
--      password.
-- Check: GET /auth/v1/settings must answer "mailer_autoconfirm": false.

create or replace function public.null_auth_user_password()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.encrypted_password := null;
  return new;
end;
$$;

comment on function public.null_auth_user_password() is
  'Trigger only. AddOne is email-code only: clears any password written to auth.users, so password sign-in can never succeed.';

revoke all on function public.null_auth_user_password() from public, anon, authenticated;
grant execute on function public.null_auth_user_password() to service_role;

drop trigger if exists null_auth_user_password on auth.users;
create trigger null_auth_user_password
before insert or update of encrypted_password on auth.users
for each row
when (new.encrypted_password is not null and new.encrypted_password <> '')
execute function public.null_auth_user_password();

update auth.users
set encrypted_password = null
where encrypted_password is not null
  and encrypted_password <> '';

-- Sessions opened with a password. A normal sign-in is recorded as 'otp', so
-- nobody who signed in with a code is signed out.
do $$
begin
  if to_regclass('auth.mfa_amr_claims') is null then
    raise notice 'auth.mfa_amr_claims is missing; no password sessions to end.';
    return;
  end if;

  delete from auth.sessions sessions
  using auth.mfa_amr_claims claims
  where claims.session_id = sessions.id
    and claims.authentication_method = 'password'
    and not exists (
      select 1 from auth.mfa_amr_claims others
      where others.session_id = sessions.id
        and others.authentication_method <> 'password'
    );
end;
$$;

commit;
