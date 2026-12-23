-- Community follow-ups: a stored 18+ confirmation for joining, and the
-- owner's per-board switch for receiving friend flashes (recipient side).
--
-- * community_settings.join_requires_age_confirmation (default true,
--   community second review; turn it off with
--     update public.community_settings set join_requires_age_confirmation = false;)
-- * profiles.community_age_confirmed_at: when the person confirmed they are
--   18 or older (first confirmation kept). Clients cannot set it directly
--   (guard_profile_community_fields).
-- * join_community(p_handle, p_display_name, p_age_confirmed boolean default
--   null): dropped and recreated (no overload), grants as before
--   (authenticated, service_role). A two-argument call still works. When the
--   setting is on, joining without p_age_confirmed = true answers
--   {"status":"age_confirmation_required"} and changes nothing (no handle
--   attempt is counted), unless this person's confirmation is already
--   stored (a re-join after leaving does not ask again). p_age_confirmed =
--   true stores the time on a successful join (also while the setting is
--   off). The ok answer adds community_age_confirmed_at.
-- * set_board_flash_for_followers(p_board_id uuid, p_enabled boolean)
--   returns jsonb {"board_id", "flash_for_following"}: the owner's switch
--   devices.flash_for_following on the board's devices. That column is the
--   RECIPIENT-side switch (20261215102000): "this board plays flashes from
--   the people its owner follows". Off, this board shows no friend flash;
--   it does not stop this board's own completions from flashing on its
--   followers' boards (their own switch and flash consent decide that).
--   The name is kept for the app; read it as "flash from the people I
--   follow". Owner of the board only ('Board not found.' otherwise);
--   counts against flash_setting_changes_per_hour like set_follow_flash and
--   raises rate_limited (54000) past it. Authenticated and service role.

begin;

alter table public.community_settings
  add column if not exists join_requires_age_confirmation boolean not null default true;

comment on column public.community_settings.join_requires_age_confirmation is
  'When on (default), join_community refuses a join without p_age_confirmed = true (status age_confirmation_required), unless profiles.community_age_confirmed_at is already stored.';

alter table public.profiles
  add column if not exists community_age_confirmed_at timestamptz;

comment on column public.profiles.community_age_confirmed_at is
  'When this person confirmed, while joining the community, that they are 18 or older. Set only by join_community.';

create or replace function public.guard_profile_community_fields()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.community_joined_at is not null
      or new.community_status is distinct from 'active'
      or new.handle_changed_at is not null
      or new.community_age_confirmed_at is not null then
      raise exception 'Community fields cannot be set directly.' using errcode = '42501';
    end if;

    -- An upsert of an existing row fires this before the conflict is found;
    -- the UPDATE it turns into is checked below.
    if exists (select 1 from public.profiles profiles where profiles.user_id = new.user_id) then
      return new;
    end if;

    if new.username is not null
       and not public.community_direct_handle_change(new.user_id, null, new.username) then
      raise exception 'This username is not available.' using errcode = '23505', detail = 'username';
    end if;

    return new;
  end if;

  if new.community_joined_at is distinct from old.community_joined_at
    or new.community_status is distinct from old.community_status
    or new.handle_changed_at is distinct from old.handle_changed_at
    or new.community_age_confirmed_at is distinct from old.community_age_confirmed_at
    or new.user_id is distinct from old.user_id then
    raise exception 'Community fields cannot be changed directly.' using errcode = '42501';
  end if;

  -- Finding 7: app v1.0.2 sends username and display_name with every save.
  -- A joined person's handle and name change only through
  -- update_community_profile; here they keep their values and the rest of
  -- the row (avatar, first and last name) saves.
  if old.community_joined_at is not null then
    new.username := old.username;
    new.display_name := old.display_name;
    return new;
  end if;

  -- N3: a name others see through the community follows the name rules;
  -- a refused one keeps the old name silently.
  if new.display_name is distinct from old.display_name
     and not public.community_direct_name_allowed(new.user_id, new.display_name) then
    new.display_name := old.display_name;
  end if;

  if new.username is distinct from old.username then
    if public.community_direct_handle_change(new.user_id, old.username, new.username) then
      if old.username is not null then
        new.handle_changed_at := now();
      end if;
    elsif old.username is null then
      raise exception 'This username is not available.' using errcode = '23505', detail = 'username';
    else
      -- Refused: the old username stays and the attempt stays counted.
      new.username := old.username;
    end if;
  end if;

  return new;
end;
$function$;

drop function if exists public.join_community(text, text);

create function public.join_community(p_handle text, p_display_name text, p_age_confirmed boolean default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  answer jsonb;
  confirmed_at timestamptz;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if settings.join_requires_age_confirmation
     and p_age_confirmed is not true
     and not exists (
       select 1 from public.profiles profiles
       where profiles.user_id = auth.uid()
         and profiles.community_age_confirmed_at is not null
     ) then
    return jsonb_build_object('status', 'age_confirmation_required');
  end if;

  answer := public.community_apply_profile(auth.uid(), p_handle, p_display_name, true);

  if answer ->> 'status' = 'ok' then
    if p_age_confirmed is true then
      update public.profiles profiles
      set community_age_confirmed_at = coalesce(profiles.community_age_confirmed_at, now())
      where profiles.user_id = auth.uid()
      returning profiles.community_age_confirmed_at into confirmed_at;
    else
      select profiles.community_age_confirmed_at
      into confirmed_at
      from public.profiles profiles
      where profiles.user_id = auth.uid();
    end if;

    answer := answer || jsonb_build_object('community_age_confirmed_at', confirmed_at);
  end if;

  return answer;
end;
$$;

revoke all on function public.join_community(text, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.join_community(text, text, boolean) to authenticated, service_role;

create or replace function public.set_board_flash_for_followers(p_board_id uuid, p_enabled boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  if p_board_id is null or p_enabled is null then
    raise exception 'A board and a value are required.';
  end if;

  if not exists (
    select 1
    from public.boards boards
    where boards.id = p_board_id
      and boards.owner_user_id = me
      and boards.archived_at is null
  ) then
    raise exception 'Board not found.';
  end if;

  if not public.community_take_action(me, 'flash_setting', settings.flash_setting_changes_per_hour, interval '1 hour') then
    raise exception 'rate_limited' using errcode = '54000';
  end if;

  update public.devices devices
  set flash_for_following = p_enabled
  where devices.board_id = p_board_id
    and devices.flash_for_following is distinct from p_enabled;

  return jsonb_build_object(
    'board_id', p_board_id,
    'flash_for_following', p_enabled
  );
end;
$$;

revoke all on function public.set_board_flash_for_followers(uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.set_board_flash_for_followers(uuid, boolean) to authenticated, service_role;

comment on function public.set_board_flash_for_followers(uuid, boolean) is
  'Sets devices.flash_for_following on the board''s devices: the RECIPIENT-side switch, whether this board plays friend flashes from the boards its owner follows. It does not stop this board''s own completions from flashing on its followers'' boards.';

-- Third review: the invoker validators (and the two other functions left
-- without one) get a fixed search_path, like every other function.
alter function public.runtime_week_targets_json_is_valid(jsonb) set search_path = public;
alter function public.board_backup_is_valid(jsonb, integer, jsonb) set search_path = public;
alter function public.board_backup_is_valid(jsonb, integer, jsonb, jsonb) set search_path = public;
alter function public.week_targets_json_is_valid(jsonb) set search_path = public;
alter function public.board_days_json_is_valid(jsonb) set search_path = public;
alter function public.history_week_start(date, public.device_week_start) set search_path = public;
alter function public.set_updated_at() set search_path = public;

commit;
