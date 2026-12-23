begin;

-- R1 (rebuild plan): nobody may list the profile-avatars bucket.
--
-- The "profile avatars are public" policy let anyone holding the public anon
-- key SELECT every row of storage.objects in the bucket, which is what the
-- Storage list endpoint reads. Object names start with the owner's user id,
-- so the listing exposed every user id that has a photo.
--
-- Showing an avatar does not need that policy: the bucket is public, and the
-- public object URL the app builds with getPublicUrl() is served without
-- consulting row-level security.
--
-- A SELECT policy is still needed for the owner. The app uploads with
-- upsert and removes its own photo, and Storage runs both as the signed-in
-- user: an upsert must be able to see the row it replaces, and a remove
-- first selects the rows it deletes. So the replacement policy is scoped to
-- the caller's own folder.

drop policy if exists "profile avatars are public" on storage.objects;
drop policy if exists "users read own profile avatars" on storage.objects;

create policy "users read own profile avatars"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'profile-avatars'
  and (storage.foldername(name))[1] = auth.uid()::text
);

commit;
