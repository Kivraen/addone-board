-- R1 item 5 (listing). Adapted from audit run 1, v11 (profile-avatars:
-- public-select-policy-lists-all-objects).
--
-- Fails if: an anonymous caller, or another signed-in user, can list photo
-- objects in the profile-avatars bucket.
-- Also checks the legitimate paths the app uses as the signed-in owner:
-- upload, upload again over the same name (upsert), and remove.
--
-- Limit: storage.objects here is a stand-in table with the same policies.
-- The Storage service itself is not running, so this shows what the policies
-- allow, not what the HTTP endpoints return.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create function pg_temp.sign_in(p_user_id uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', coalesce(p_user_id::text, ''), true),
    set_config('request.jwt.claim.role', case when p_user_id is null then 'anon' else 'authenticated' end, true),
    set_config('request.jwt.claims', case when p_user_id is null then '{"role":"anon"}' else json_build_object('sub', p_user_id, 'role', 'authenticated')::text end, true);
$$;

insert into auth.users (id, email, aud, role) values
  ('05000000-0000-4000-8000-00000000000a', 't05-user-a@example.test', 'authenticated', 'authenticated'),
  ('05000000-0000-4000-8000-00000000000b', 't05-user-b@example.test', 'authenticated', 'authenticated');

select pg_temp.assert(
  (select public from storage.buckets where id = 'profile-avatars'),
  'setup: profile-avatars should stay a public bucket so public photo URLs keep working'
);

-- Each user uploads their own photo (the app's upload path).
select pg_temp.sign_in('05000000-0000-4000-8000-00000000000a');
set local role authenticated;
insert into storage.objects (bucket_id, name) values ('profile-avatars', '05000000-0000-4000-8000-00000000000a/avatar');
reset role;

select pg_temp.sign_in('05000000-0000-4000-8000-00000000000b');
set local role authenticated;
insert into storage.objects (bucket_id, name) values ('profile-avatars', '05000000-0000-4000-8000-00000000000b/avatar');
reset role;

-- ---------------------------------------------------------------------------
-- Listing
-- ---------------------------------------------------------------------------

select pg_temp.sign_in(null);
set local role anon;
select count(*) as anon_visible from storage.objects where bucket_id = 'profile-avatars' \gset
reset role;

select pg_temp.assert(:anon_visible = 0, 'an anonymous caller can list ' || :anon_visible || ' photo object(s) and the user ids in their names');

select pg_temp.sign_in('05000000-0000-4000-8000-00000000000b');
set local role authenticated;
select
  count(*) as b_visible,
  count(*) filter (where name like '05000000-0000-4000-8000-00000000000a/%') as b_sees_a
from storage.objects where bucket_id = 'profile-avatars' \gset
reset role;

select pg_temp.assert(:b_sees_a = 0, 'a signed-in user can list another user''s photo object');
select pg_temp.assert(:b_visible = 1, 'legitimate path broken: a user cannot see their own photo object');

-- ---------------------------------------------------------------------------
-- A user cannot write into or delete from someone else's folder
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('05000000-0000-4000-8000-00000000000b');
set local role authenticated;
do $$
begin
  insert into storage.objects (bucket_id, name) values ('profile-avatars', '05000000-0000-4000-8000-00000000000a/other');
  perform set_config('t05.foreign_insert', 'allowed', true);
exception when others then
  perform set_config('t05.foreign_insert', 'denied', true);
end;
$$;
select set_config('storage.allow_delete_query', 'true', true) is not null as storage_api_mode \gset
with deleted as (
  delete from storage.objects
  where bucket_id = 'profile-avatars' and name = '05000000-0000-4000-8000-00000000000a/avatar'
  returning 1
)
select count(*) as foreign_deleted from deleted \gset
reset role;

select pg_temp.assert(current_setting('t05.foreign_insert') = 'denied', 'a user can upload into another user''s folder');
select pg_temp.assert(:foreign_deleted = 0, 'a user can delete another user''s photo object');

-- ---------------------------------------------------------------------------
-- Legitimate: upload over the same name (upsert), then remove, as the owner
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('05000000-0000-4000-8000-00000000000a');
set local role authenticated;
with upserted as (
  insert into storage.objects (bucket_id, name, metadata)
  values ('profile-avatars', '05000000-0000-4000-8000-00000000000a/avatar', '{"v": 2}')
  on conflict (bucket_id, name) do update set metadata = excluded.metadata, updated_at = now()
  returning 1
)
select count(*) as own_upserted from upserted \gset
with deleted as (
  delete from storage.objects
  where bucket_id = 'profile-avatars' and name = '05000000-0000-4000-8000-00000000000a/avatar'
  returning 1
)
select count(*) as own_deleted from deleted \gset
reset role;
select set_config('storage.allow_delete_query', 'false', true) is not null as storage_api_mode_off \gset

select pg_temp.assert(:own_upserted = 1, 'legitimate path broken: a user cannot replace their own photo');
select pg_temp.assert(:own_deleted = 1, 'legitimate path broken: a user cannot remove their own photo');

rollback;
