begin;

-- R1 (rebuild plan): is_email_pending_deletion tells an anonymous caller less.
--
-- The app calls it on the sign-in screen, before the user is signed in, so it
-- has to stay callable with the public key. The app only reads "pending".
-- The request time and the completion time are no longer returned, so the
-- call cannot be used to learn when someone asked for deletion.
--
-- Not closed here: the boolean itself still confirms that an address has an
-- account waiting for deletion. Removing that needs the app to learn it only
-- after the one-time code is verified, which is an app change.

create or replace function public.is_email_pending_deletion(p_email text)
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  normalized_email text := nullif(trim(lower(p_email)), '');
begin
  if normalized_email is null then
    return jsonb_build_object('pending', false);
  end if;

  return jsonb_build_object(
    'pending',
    exists (
      select 1
      from auth.users u
      join public.account_deletion_requests r
        on r.user_id = u.id
      where lower(u.email) = normalized_email
        and r.status in ('pending', 'in_review')
    )
  );
end;
$$;

commit;
