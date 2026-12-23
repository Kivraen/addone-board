begin;

-- One off switch for the community (roadmap: launch without it).
--
--   update public.community_settings set community_enabled = true where id;
--
-- Off (the default):
--   * signed-in people cannot call the functions that open or read the
--     community (community_switch_functions). Postgres refuses the call
--     itself, so no function body needs its own check.
--   * follows made in the community give no access and no flashes. The follow
--     rows are kept, so turning the switch on again restores them.
--   * public.community_enabled() answers false and the app shows no
--     community door.
-- Always on, whatever the switch says: sharing by code (source 'legacy' in
-- board_follows), its bridge and projection, and everything that only takes
-- access away: leave, unfollow, remove followers, cancel, decline, block,
-- unblock, report.
--
-- A new client function that opens or reads the community belongs in the list
-- below. SQL test 73 fails while one is unlisted.

alter table public.community_settings
  add column if not exists community_enabled boolean not null default false;

comment on column public.community_settings.community_enabled is
  'The one community switch. Change it with an UPDATE; a trigger applies it.';

create or replace function public.community_enabled()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select settings.community_enabled from public.community_settings settings where settings.id), false);
$$;

revoke all on function public.community_enabled() from public, anon, authenticated;
grant execute on function public.community_enabled() to authenticated, service_role;

create or replace function public.community_switch_functions()
returns setof text
language sql
immutable
set search_path = public
as $$
  select unnest(array[
    'join_community',
    'update_community_profile',
    'set_board_visibility',
    'follow_person',
    'approve_follow_request',
    'set_follow_flash',
    'list_following',
    'list_following_boards',
    'list_my_followers',
    'list_incoming_follow_requests',
    'list_community_boards',
    'search_community',
    'get_community_person'
  ]);
$$;

revoke all on function public.community_switch_functions() from public, anon, authenticated;

-- The grant set of a device (20261215103000), now without community follows
-- while the switch is off.
create or replace function public.board_grant_set(p_board_id uuid, p_owner_user_id uuid)
returns setof public.board_follows
language sql
stable
security definer
set search_path = public
as $$
  select follows.*
  from public.board_follows follows
  left join public.profiles profiles
    on profiles.user_id = follows.follower_user_id
  where p_board_id is not null
    and p_owner_user_id is not null
    and follows.board_id = p_board_id
    and follows.follower_user_id <> p_owner_user_id
    and (follows.source <> 'community' or public.community_enabled())
    and coalesce(profiles.community_status, 'active') <> 'suspended'
    and not exists (
      select 1
      from public.user_blocks blocks
      where (blocks.blocker_user_id = p_owner_user_id and blocks.blocked_user_id = follows.follower_user_id)
         or (blocks.blocker_user_id = follows.follower_user_id and blocks.blocked_user_id = p_owner_user_id)
    );
$$;

revoke all on function public.board_grant_set(uuid, uuid) from public, anon, authenticated;

create or replace function public.apply_community_switch()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  enabled boolean := public.community_enabled();
  target regprocedure;
begin
  for target in
    select procedures.oid::regprocedure
    from pg_proc procedures
    where procedures.pronamespace = 'public'::regnamespace
      and procedures.proname in (select public.community_switch_functions())
  loop
    if enabled then
      execute format('grant execute on function %s to authenticated', target);
    else
      execute format('revoke execute on function %s from public, anon, authenticated', target);
    end if;
  end loop;

  perform public.sync_board_grants_for_boards(
    array(select distinct follows.board_id from public.board_follows follows where follows.source = 'community')
  );
end;
$$;

revoke all on function public.apply_community_switch() from public, anon, authenticated;

create or replace function public.community_switch_changed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.apply_community_switch();
  return null;
end;
$$;

revoke all on function public.community_switch_changed() from public, anon, authenticated;

drop trigger if exists community_switch_changed on public.community_settings;
create trigger community_switch_changed
after update of community_enabled on public.community_settings
for each row
when (old.community_enabled is distinct from new.community_enabled)
execute function public.community_switch_changed();

select public.apply_community_switch();

commit;
