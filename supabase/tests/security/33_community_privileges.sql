-- C1. Privileges of everything the community migrations add.
--
-- Fails if: a community table has row-level security off, or any client
-- privilege (Supabase grants new tables to anon and authenticated by
-- default); a community sequence is usable by a client; a community table is
-- in the Realtime publication; a C1 function is not SECURITY DEFINER with a
-- fixed search_path (except the listed invoker functions), is executable by
-- anon, or is executable by authenticated without being on the list of
-- client RPCs. Also a general net: no table in public that a client can read
-- has row-level security off.

begin;

create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

create temp table c1_tables (name text primary key);
insert into c1_tables values
  ('community_settings'), ('community_actions'), ('reserved_handles'), ('community_name_terms'),
  ('held_handles'), ('follow_requests'), ('board_follows'), ('follow_declines'), ('user_blocks'),
  ('user_reports'), ('community_moderation_log'), ('community_hides'), ('community_support_alerts'),
  ('community_hide_reporters');

-- Client RPCs: executable by authenticated, never anon.
create temp table c1_client_functions (name text primary key);
insert into c1_client_functions values
  ('join_community'), ('update_community_profile'), ('leave_community'), ('set_board_visibility'),
  ('remove_all_board_followers'), ('follow_person'), ('cancel_follow_request'), ('unfollow_person'),
  ('approve_follow_request'), ('decline_follow_request'), ('remove_follower'), ('set_follow_flash'),
  ('list_following'), ('list_my_followers'), ('list_incoming_follow_requests'), ('block_user'),
  ('unblock_user'), ('list_blocked_users'), ('report_user'), ('list_community_boards'),
  ('search_community'), ('get_community_person'), ('list_following_boards'),
  -- Executable by clients because the invoker guard trigger calls it; it
  -- answers only inside a trigger, for the signed-in person (finding 9).
  ('community_direct_handle_change'),
  -- The same for direct display-name writes (second review, N3).
  ('community_direct_name_allowed');

-- Every other function C1 adds: no client may execute it.
create temp table c1_internal_functions (name text primary key);
insert into c1_internal_functions values
  ('community_current_settings'), ('community_take_action'), ('purge_aged_community_actions'),
  ('community_name_allowed'), ('community_normalize_handle'), ('community_handle_problem'),
  ('community_clean_display_name'), ('guard_profile_community_fields'), ('community_apply_profile'),
  ('community_flash_transition_is_valid'), ('community_flash_speed_is_valid'),
  ('community_blocked_between'), ('community_lock_devices'), ('community_devices_of_owners'),
  ('board_grant_set'), ('sync_board_grants'), ('sync_board_grants_for_boards'),
  ('community_follows_changed'), ('community_device_board_changed'),
  ('community_owner_membership_changed'), ('community_status_changed'),
  ('community_avatar_url'), ('community_owner_boards'), ('community_add_follows'),
  ('community_grant_board_to_pending_requesters'), ('moderate_community_user'),
  ('community_bridge_legacy_relationships'), ('community_mirror_viewer_preferences'),
  ('community_public_board_rows'), ('community_person_listable'), ('community_scrub_user'),
  ('community_name_skeleton'), ('community_name_mixed_script'), ('community_viewer_is_legacy'),
  ('community_board_activity_changed'), ('lift_expired_community_hides'),
  ('community_bridge_done'), ('community_board_card_rows'), ('community_name_fold'),
  ('community_guard_membership_via_community'), ('random_flash_transition'),
  ('board_plays_new_animations'), ('fit_animation_to_board');

-- Run as the caller (current_user), or pure: no definer needed.
create temp table c1_invoker_functions (name text primary key);
insert into c1_invoker_functions values
  ('guard_profile_community_fields'), ('community_normalize_handle'),
  ('community_flash_transition_is_valid'), ('community_flash_speed_is_valid'),
  ('community_name_skeleton'), ('community_name_mixed_script'), ('community_name_fold'),
  ('community_guard_membership_via_community');

-- Every listed function exists (a rename would otherwise skip its checks).
select pg_temp.assert(
  (select count(*) from (select name from c1_client_functions union select name from c1_internal_functions) listed
   where not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = listed.name)) = 0,
  'a listed C1 function does not exist'
);

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

select coalesce(string_agg(t.name, ', '), '') as rls_off
from c1_tables t
join pg_class c on c.relname = t.name and c.relnamespace = 'public'::regnamespace
where not c.relrowsecurity \gset
select pg_temp.assert(:'rls_off' = '', 'row-level security is off on: ' || :'rls_off');

select coalesce(string_agg(t.name || ' (' || r.role || ')', ', '), '') as client_privileges
from c1_tables t
cross join (values ('anon'), ('authenticated')) r(role)
where has_table_privilege(r.role, 'public.' || t.name, 'select, insert, update, delete, truncate, references, trigger') \gset
select pg_temp.assert(:'client_privileges' = '', 'a client role holds a privilege on: ' || :'client_privileges');

select coalesce(string_agg(s, ', '), '') as sequence_privileges
from unnest(array['public.community_actions_id_seq', 'public.community_moderation_log_id_seq', 'public.community_support_alerts_id_seq']) s
cross join (values ('anon'), ('authenticated')) r(role)
where has_sequence_privilege(r.role, s, 'usage, select, update') \gset
select pg_temp.assert(:'sequence_privileges' = '', 'a client can use a community sequence: ' || :'sequence_privileges');

select coalesce(string_agg(tablename, ', '), '') as published
from pg_publication_tables
where pubname = 'supabase_realtime' and schemaname = 'public'
  and tablename in (select name from c1_tables) \gset
select pg_temp.assert(:'published' = '', 'in the Realtime publication: ' || :'published');

-- The general net.
select coalesce(string_agg(c.relname, ', '), '') as open_tables
from pg_class c
where c.relnamespace = 'public'::regnamespace
  and c.relkind in ('r', 'p')
  and not c.relrowsecurity
  and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'select')) \gset
select pg_temp.assert(:'open_tables' = '', 'client-readable tables without row-level security: ' || :'open_tables');

-- boards gained a column; it stays owner-only and has no client write path.
select pg_temp.assert(
  not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'boards' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')
  ),
  'boards has a client write policy, so visibility could be changed directly'
);

-- ---------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------

select coalesce(string_agg(p.oid::regprocedure::text, ', '), '') as not_definer
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in (select name from c1_client_functions union select name from c1_internal_functions)
  and p.proname not in (select name from c1_invoker_functions)
  and not p.prosecdef \gset
select pg_temp.assert(:'not_definer' = '', 'not SECURITY DEFINER: ' || :'not_definer');

select coalesce(string_agg(p.oid::regprocedure::text, ', '), '') as no_search_path
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in (select name from c1_client_functions union select name from c1_internal_functions)
  and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) cfg where cfg like 'search_path=%') \gset
select pg_temp.assert(:'no_search_path' = '', 'no fixed search_path: ' || :'no_search_path');

select coalesce(string_agg(p.oid::regprocedure::text, ', '), '') as anon_exec
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in (select name from c1_client_functions union select name from c1_internal_functions)
  and has_function_privilege('anon', p.oid, 'execute') \gset
select pg_temp.assert(:'anon_exec' = '', 'anon can execute: ' || :'anon_exec');

select coalesce(string_agg(p.oid::regprocedure::text, ', '), '') as internal_exec
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in (select name from c1_internal_functions)
  and has_function_privilege('authenticated', p.oid, 'execute') \gset
select pg_temp.assert(:'internal_exec' = '', 'authenticated can execute an internal function: ' || :'internal_exec');

select coalesce(string_agg(p.oid::regprocedure::text, ', '), '') as client_missing
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in (select name from c1_client_functions)
  and not has_function_privilege('authenticated', p.oid, 'execute') \gset
select pg_temp.assert(:'client_missing' = '', 'legitimate path broken: authenticated cannot execute: ' || :'client_missing');

-- No C1 function builds SQL from text at run time.
select coalesce(string_agg(p.proname, ', '), '') as dynamic_sql
from pg_proc p
where p.pronamespace = 'public'::regnamespace
  and p.proname in (select name from c1_client_functions union select name from c1_internal_functions)
  and p.prosrc ~* '\mexecute\M\s+(format|''|\w+\s*\|\|)' \gset
select pg_temp.assert(:'dynamic_sql' = '', 'dynamic SQL in: ' || :'dynamic_sql');

-- The changed legacy functions keep their client grants and gain no anon one.
select pg_temp.assert(
  has_function_privilege('authenticated', 'public.request_device_view_access(text)', 'execute')
  and has_function_privilege('authenticated', 'public.approve_device_view_request(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.reject_device_view_request(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.revoke_device_viewer_membership(uuid, uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.leave_shared_board(uuid, uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.can_access_profile(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.request_device_view_access(text)', 'execute')
  and not has_function_privilege('anon', 'public.approve_device_view_request(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.can_access_profile(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.scrub_user_for_pending_deletion(uuid)', 'execute'),
  'a legacy function lost its client grant or gained an anon one'
);

rollback;
