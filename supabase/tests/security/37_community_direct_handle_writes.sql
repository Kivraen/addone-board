-- C1, security review findings 5, 7 and 9 (handle oracle). Direct profile
-- writes (profiles_insert_own / profiles_update_own, app v1.0.2) follow the
-- handle rules.
--
-- Fails if:
--   * a direct write tells "taken" from "reserved", "held" or "denied";
--   * direct username changes are not counted, so "is it taken" can be
--     probed without limit once a person has a username;
--   * leaving, renaming directly and joining again skips the 30-day limit
--     or the hold on the old handle;
--   * leaving clears handle_changed_at;
--   * a joined person on app v1.0.2 cannot save their profile (finding 7:
--     the avatar and names must save, the handle and display name stay);
--   * community_direct_handle_change answers a client outside the trigger,
--     or community_handle_is_restricted still exists (finding 9).
-- Also checks the legitimate paths: a first username and a later change
-- through the old app still work.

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

create function pg_temp.try_as(p_user uuid, p_sql text)
returns text language plpgsql as $$
declare
  result text := 'ok';
begin
  perform pg_temp.sign_in(p_user);
  set local role authenticated;
  begin
    execute p_sql;
  exception when others then
    result := sqlstate || ': ' || sqlerrm;
  end;
  reset role;
  return result;
end;
$$;

-- The app v1.0.2 save: an upsert of the whole own row.
create function pg_temp.old_app_save(p_user uuid, p_username text, p_first text, p_last text, p_avatar text default null)
returns text language sql as $$
  select pg_temp.try_as(p_user, format(
    $f$insert into public.profiles (user_id, display_name, first_name, last_name, username, avatar_url, updated_at)
       values (auth.uid(), %L, %L, %L, %L, %L, now())
       on conflict (user_id) do update set display_name = excluded.display_name, first_name = excluded.first_name,
         last_name = excluded.last_name, username = excluded.username, avatar_url = excluded.avatar_url,
         updated_at = excluded.updated_at$f$,
    p_first || ' ' || p_last, p_first, p_last, p_username, p_avatar));
$$;

create function pg_temp.username(p_user uuid)
returns text language sql as $$
  select coalesce(username, '<null>') from public.profiles where user_id = p_user;
$$;

-- a: has a username (old app); b: no username yet; h: holds 'taken_one';
-- j: joins, leaves, renames; k: joined, saves with the old app; m: takes
-- j's old handle
insert into auth.users (id, email, aud, role) values
  ('37000000-0000-4000-8000-00000000000a', 't37-a@example.test', 'authenticated', 'authenticated'),
  ('37000000-0000-4000-8000-00000000000b', 't37-b@example.test', 'authenticated', 'authenticated'),
  ('37000000-0000-4000-8000-00000000000c', 't37-h@example.test', 'authenticated', 'authenticated'),
  ('37000000-0000-4000-8000-00000000000d', 't37-j@example.test', 'authenticated', 'authenticated'),
  ('37000000-0000-4000-8000-00000000000e', 't37-k@example.test', 'authenticated', 'authenticated'),
  ('37000000-0000-4000-8000-00000000000f', 't37-m@example.test', 'authenticated', 'authenticated');

update public.community_settings set handle_attempts_per_hour = 4;
insert into public.held_handles (handle, held_until) values ('held_one', now() + interval '10 days');

select pg_temp.old_app_save('37000000-0000-4000-8000-00000000000c', 'taken_one', 'Hold', 'Er') as h_save \gset
select pg_temp.old_app_save('37000000-0000-4000-8000-00000000000a', 'a_first', 'Ann', 'A') as a_first_save \gset
select pg_temp.assert(:'h_save' = 'ok' and :'a_first_save' = 'ok' and pg_temp.username('37000000-0000-4000-8000-00000000000a') = 'a_first',
  'legitimate path broken: a first username through the old app failed: ' || :'h_save' || ' / ' || :'a_first_save');

-- ---------------------------------------------------------------------------
-- A first username: every refusal is the same error
-- ---------------------------------------------------------------------------

select pg_temp.old_app_save('37000000-0000-4000-8000-00000000000b', 'taken_one', 'Bea', 'B') as b_taken \gset
select pg_temp.old_app_save('37000000-0000-4000-8000-00000000000b', 'support', 'Bea', 'B') as b_reserved \gset
select pg_temp.old_app_save('37000000-0000-4000-8000-00000000000b', 'held_one', 'Bea', 'B') as b_held \gset
select pg_temp.old_app_save('37000000-0000-4000-8000-00000000000b', 'addoneofficial', 'Bea', 'B') as b_denied \gset
select pg_temp.assert(
  :'b_taken' = :'b_reserved' and :'b_taken' = :'b_held' and :'b_taken' = :'b_denied' and :'b_taken' like '23505%',
  format('a direct write tells taken from reserved, held or denied: taken=%s reserved=%s held=%s denied=%s', :'b_taken', :'b_reserved', :'b_held', :'b_denied'));

-- ---------------------------------------------------------------------------
-- Changing a username: refused quietly, and counted
-- ---------------------------------------------------------------------------

-- a used 1 attempt for the first username; 4 an hour.
select pg_temp.old_app_save('37000000-0000-4000-8000-00000000000a', 'taken_one', 'Ann', 'A') as a_taken \gset
select pg_temp.username('37000000-0000-4000-8000-00000000000a') as after_taken \gset
select pg_temp.old_app_save('37000000-0000-4000-8000-00000000000a', 'support', 'Ann', 'A') as a_reserved \gset
select pg_temp.username('37000000-0000-4000-8000-00000000000a') as after_reserved \gset
select pg_temp.assert(:'a_taken' = 'ok' and :'a_reserved' = 'ok' and :'after_taken' = 'a_first' and :'after_reserved' = 'a_first',
  'a refused username change did not keep the old one quietly: ' || :'a_taken' || ' ' || :'after_taken' || ' / ' || :'a_reserved' || ' ' || :'after_reserved');
select pg_temp.old_app_save('37000000-0000-4000-8000-00000000000a', 'held_one', 'Ann', 'A') as a_held \gset
-- The fifth attempt in the hour is refused even for a free handle.
select pg_temp.old_app_save('37000000-0000-4000-8000-00000000000a', 'a_free_one', 'Ann', 'A') as a_free \gset
select pg_temp.assert(
  (select count(*) from public.community_actions where user_id = '37000000-0000-4000-8000-00000000000a' and action = 'handle') = 4
  and pg_temp.username('37000000-0000-4000-8000-00000000000a') = 'a_first',
  'direct username attempts are not counted, or a free handle went through past the limit: ' || pg_temp.username('37000000-0000-4000-8000-00000000000a'));

-- A legitimate change (fresh hour), then a second one inside 30 days.
delete from public.community_actions where user_id = '37000000-0000-4000-8000-00000000000a';
select pg_temp.old_app_save('37000000-0000-4000-8000-00000000000a', 'a_second', 'Ann', 'A') as a_change \gset
select pg_temp.assert(pg_temp.username('37000000-0000-4000-8000-00000000000a') = 'a_second'
  and (select handle_changed_at is not null from public.profiles where user_id = '37000000-0000-4000-8000-00000000000a')
  and exists (select 1 from public.held_handles where handle = 'a_first' and held_until > now() + interval '29 days'),
  'legitimate path broken: a username change through the old app did not apply, date or hold');
select pg_temp.old_app_save('37000000-0000-4000-8000-00000000000a', 'a_third', 'Ann', 'A') as a_too_soon \gset
select pg_temp.assert(pg_temp.username('37000000-0000-4000-8000-00000000000a') = 'a_second', 'a second direct username change inside 30 days applied');

-- ---------------------------------------------------------------------------
-- Leave, rename directly, join again
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('37000000-0000-4000-8000-00000000000d');
set local role authenticated;
select public.join_community('j_first', 'Jay', true) ->> 'status' as j_join \gset
select public.update_community_profile('j_second', null) ->> 'status' as j_rename \gset
select public.leave_community() ->> 'status' as j_leave \gset
reset role;
select pg_temp.assert(:'j_join' = 'ok' and :'j_rename' = 'ok' and :'j_leave' = 'ok', 'setup: join, rename or leave failed');
select pg_temp.assert(
  (select handle_changed_at is not null and username = 'j_second' from public.profiles where user_id = '37000000-0000-4000-8000-00000000000d'),
  'leaving cleared handle_changed_at or the handle');

-- Inside 30 days of the rename: a direct rename does not apply...
select pg_temp.old_app_save('37000000-0000-4000-8000-00000000000d', 'j_third', 'Jay', 'J') as j_direct \gset
select pg_temp.assert(pg_temp.username('37000000-0000-4000-8000-00000000000d') = 'j_second', 'leave then a direct rename skipped the 30-day limit');
-- ...and neither does joining again with a new handle.
select pg_temp.sign_in('37000000-0000-4000-8000-00000000000d');
set local role authenticated;
select public.join_community('j_fourth', 'Jay', true) ->> 'status' as j_rejoin \gset
reset role;
select pg_temp.assert(:'j_rejoin' = 'handle_change_too_soon', 'leave then rejoin with a new handle skipped the 30-day limit: ' || :'j_rejoin');

-- The handle j moved away from is held from everyone.
select pg_temp.sign_in('37000000-0000-4000-8000-00000000000f');
set local role authenticated;
select public.join_community('j_first', 'Em', true) ->> 'status' as m_takes_old \gset
reset role;
select pg_temp.old_app_save('37000000-0000-4000-8000-00000000000f', 'j_first', 'Em', 'M') as m_direct_old \gset
select pg_temp.assert(:'m_takes_old' = 'handle_unavailable' and :'m_direct_old' like '23505%',
  'a handle someone moved away from was taken: ' || :'m_takes_old' || ' / ' || :'m_direct_old');

-- After the 30 days a direct rename applies and holds the old handle.
update public.profiles set handle_changed_at = now() - interval '31 days' where user_id = '37000000-0000-4000-8000-00000000000d';
delete from public.community_actions where user_id = '37000000-0000-4000-8000-00000000000d';
select pg_temp.old_app_save('37000000-0000-4000-8000-00000000000d', 'j_fifth', 'Jay', 'J') as j_later \gset
select pg_temp.assert(pg_temp.username('37000000-0000-4000-8000-00000000000d') = 'j_fifth'
  and exists (select 1 from public.held_handles where handle = 'j_second'),
  'legitimate path broken: a direct rename after 30 days did not apply or hold the old handle');

-- ---------------------------------------------------------------------------
-- Finding 7: a joined person saving with app v1.0.2
-- ---------------------------------------------------------------------------

select pg_temp.sign_in('37000000-0000-4000-8000-00000000000e');
set local role authenticated;
select public.join_community('k_handle', 'Kay Community', true) ->> 'status' as k_join \gset
reset role;
select pg_temp.old_app_save('37000000-0000-4000-8000-00000000000e', 'k_other', 'Kay', 'Newlast',
  'https://testref.supabase.co/storage/v1/object/public/profile-avatars/37000000-0000-4000-8000-00000000000e/avatar?v=2') as k_save \gset
select pg_temp.assert(:'k_join' = 'ok' and :'k_save' = 'ok', 'a joined person cannot save their profile with app v1.0.2: ' || :'k_save');
select pg_temp.assert(
  (select username = 'k_handle' and display_name = 'Kay Community' and last_name = 'Newlast' and avatar_url like '%?v=2'
   from public.profiles where user_id = '37000000-0000-4000-8000-00000000000e'),
  'the app v1.0.2 save of a joined person changed the handle or name, or did not save the rest');

-- ---------------------------------------------------------------------------
-- Finding 9: no handle oracle for clients
-- ---------------------------------------------------------------------------

select pg_temp.try_as('37000000-0000-4000-8000-00000000000a',
  $$select public.community_direct_handle_change(auth.uid(), 'a_second', 'taken_one')$$) as oracle \gset
select pg_temp.assert(:'oracle' like '42501%', 'community_direct_handle_change answers a client directly: ' || :'oracle');
select pg_temp.assert(to_regprocedure('public.community_handle_is_restricted(text)') is null,
  'community_handle_is_restricted is still callable');

rollback;
