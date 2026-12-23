-- No account can hold a password (20261222100000), and the ways Supabase Auth
-- writes auth.users still work.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

-- /signup with a password, and the random password /otp writes for a new person.
insert into auth.users (id, email, encrypted_password)
values ('00000000-0000-0000-0072-000000000001', 't72-a@example.test', '$2a$10$notarealhash');
select pg_temp.assert(
  (select encrypted_password is null from auth.users where id = '00000000-0000-0000-0072-000000000001'),
  'a sign-up kept its password');

-- A passwordless row is left as written.
insert into auth.users (id, email, encrypted_password)
values ('00000000-0000-0000-0072-000000000002', 't72-b@example.test', '');
select pg_temp.assert(
  (select encrypted_password = '' from auth.users where id = '00000000-0000-0000-0072-000000000002'),
  'a passwordless account was changed');

-- PUT /user with a password.
update auth.users set encrypted_password = '$2a$10$notarealhash'
where id = '00000000-0000-0000-0072-000000000002';
select pg_temp.assert(
  (select encrypted_password is null from auth.users where id = '00000000-0000-0000-0072-000000000002'),
  'a password set later was kept');

-- Other updates still work.
update auth.users set raw_user_meta_data = '{"display_name":"Test"}'
where id = '00000000-0000-0000-0072-000000000002';
select pg_temp.assert(
  (select raw_user_meta_data ->> 'display_name' = 'Test' from auth.users where id = '00000000-0000-0000-0072-000000000002'),
  'an unrelated update failed');

select pg_temp.assert(
  not has_function_privilege('anon', 'public.null_auth_user_password()', 'execute')
  and not has_function_privilege('authenticated', 'public.null_auth_user_password()', 'execute'),
  'a client can call the trigger function');

rollback;
