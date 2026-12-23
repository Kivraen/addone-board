begin;

-- C1, data model 1: profiles join the community on purpose.
--
--   * profiles.community_joined_at (null = not joined), community_status
--     (active, hidden, suspended), handle_changed_at. The handle is the
--     existing username.
--   * The constraints that forced first and last name with a username are
--     dropped. A joined profile's display_name is 1-40 characters (checked
--     only for joined rows, so app v1.0.2 profile saves are never refused by
--     length).
--   * reserved_handles, community_name_terms (denylist), held_handles
--     (handles of deleted accounts, and a handle someone moved away from,
--     held for community_settings.handle_hold_after_deletion).
--   * community_name_skeleton(), community_name_allowed(),
--     community_name_mixed_script(), community_handle_problem().
--     Security review finding 6: names are NFKC-normalised and look-alike
--     letters (Cyrillic and Greek letters that look Latin, digits and signs
--     used as letters) are folded to one Latin skeleton before the denylist
--     is checked, and a display name that mixes Latin, Cyrillic, Greek,
--     Armenian or Cherokee letters, or carries invisible or direction
--     characters, is refused. Second review: the fold before the denylist
--     also removes accents and maps dotless i, long s, stroked letters and
--     small capitals; the mixed-script rule is per word; ZWNJ and ZWJ are
--     allowed inside Arabic-script and Indic words and U+FE0F after an emoji.
--   * A guard trigger on direct profile writes (profiles_insert_own,
--     profiles_update_own, used by app v1.0.2). Security review findings 5
--     and 7:
--       - community columns are refused on that path;
--       - a joined profile keeps its handle and display name silently (app
--         v1.0.2 sends both with every save; the avatar and the other fields
--         still save);
--       - second review, N3: a display name written directly while the
--         person follows, is followed or has a request through the
--         community must pass the community name checks, or the old name is
--         kept silently (community_direct_name_allowed);
--       - any other username change follows the handle rules: counted
--         against handle_attempts_per_hour, once per handle_change_interval,
--         the old handle held, reserved, held, denied and taken handles all
--         refused the same way. A refused change of an existing username
--         keeps the old one silently, so the attempt stays counted; a
--         refused first username raises the same error whatever the reason
--         (an error rolls the count back, which is accepted: see the design
--         doc, finding 5).
--   * Search indexes, partial on joined and active profiles.
--   * RPCs join_community, update_community_profile. leave_community is in
--     20261215102000 (it changes board visibility).
--   * can_access_profile is redefined in 20261215103000 (it reads
--     board_follows): self, or the owner and approved viewer of one board
--     when that relationship came from a share code.

do $$
begin
  if not exists (select 1 from pg_type where typname = 'community_member_status' and typnamespace = 'public'::regnamespace) then
    create type public.community_member_status as enum ('active', 'hidden', 'suspended');
  end if;
end;
$$;

alter table public.profiles
  add column if not exists community_joined_at timestamptz,
  add column if not exists community_status public.community_member_status not null default 'active',
  add column if not exists handle_changed_at timestamptz;

comment on column public.profiles.community_joined_at is
  'C1. When the person joined the community; null = not joined, not findable. Set only by join_community, cleared by leave_community and account deletion.';
comment on column public.profiles.community_status is
  'C1. active; hidden (left out of Everyone and search, set automatically at the report threshold or by moderation); suspended (by moderation: hidden, cannot follow, gets no grants).';

alter table public.profiles
  drop constraint if exists profiles_names_required_with_username,
  drop constraint if exists profiles_display_name_matches_names,
  drop constraint if exists profiles_community_display_name_length;

alter table public.profiles
  add constraint profiles_community_display_name_length
  check (community_joined_at is null or char_length(btrim(display_name)) between 1 and 40);

-- ---------------------------------------------------------------------------
-- Reserved handles, denylist, held handles
-- ---------------------------------------------------------------------------

create table if not exists public.reserved_handles (
  handle text primary key check (handle = lower(handle))
);

create table if not exists public.community_name_terms (
  term text primary key check (term = lower(term) and char_length(term) between 2 and 40)
);

create table if not exists public.held_handles (
  handle text primary key check (handle = lower(handle)),
  held_until timestamptz not null,
  created_at timestamptz not null default now()
);

comment on table public.reserved_handles is 'C1. Handles nobody can take. Service role maintains it.';
comment on table public.community_name_terms is 'C1. Denylist: a handle or community display name containing one of these terms (after lower-casing and removing everything but letters and digits) is refused. Service role maintains it; the offensive-word list is for the maintainer to fill.';
comment on table public.held_handles is 'C1. Handles released by account deletion or a handle change, held until held_until so nobody can impersonate the previous holder.';

alter table public.reserved_handles enable row level security;
alter table public.community_name_terms enable row level security;
alter table public.held_handles enable row level security;
revoke all on table public.reserved_handles from public, anon, authenticated;
revoke all on table public.community_name_terms from public, anon, authenticated;
revoke all on table public.held_handles from public, anon, authenticated;
grant select, insert, update, delete on table public.reserved_handles to service_role;
grant select, insert, update, delete on table public.community_name_terms to service_role;
grant select, insert, update, delete on table public.held_handles to service_role;

insert into public.reserved_handles (handle)
select unnest(array[
  'addone', 'add_one', 'justaddone', 'justadd_one', 'official', 'admin', 'administrator',
  'support', 'help', 'helpdesk', 'moderator', 'mod', 'mods', 'staff', 'team', 'root',
  'system', 'security', 'abuse', 'contact', 'info', 'legal', 'privacy', 'terms', 'api',
  'www', 'app', 'setup', 'settings', 'everyone', 'search', 'friends', 'follow', 'followers',
  'following', 'me', 'you', 'null', 'undefined', 'anonymous', 'deleted', 'unknown', 'owner'
])
on conflict (handle) do nothing;

-- Impersonation terms only. The maintainer adds the offensive-word list.
insert into public.community_name_terms (term)
select unnest(array['addoneofficial', 'addonesupport', 'addoneteam', 'addonestaff', 'addoneadmin'])
on conflict (term) do nothing;

-- Folding before the denylist (second review, original 6): NFKC, lower
-- case, then NFD with the combining marks removed (accents: Ó -> o, ё -> е),
-- then letters that stand for a Latin letter without decomposing to it:
-- dotless i, long s, stroked and hooked letters (ł, đ, ø, ħ, ...) and the
-- small capitals (ᴀ, ʙ, ɪ, ...). Pure function.
create or replace function public.community_name_fold(p_text text)
returns text
language sql
immutable
set search_path = public
as $$
  select translate(
    regexp_replace(
      normalize(lower(normalize(coalesce(p_text, ''), NFKC)), NFD),
      '[\u0300-\u036F\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\uFE20-\uFE2F]+', '', 'g'
    ),
    'ıſłđøħßƀƈƒƙƚƴɖɗɠɦɨɫɱɲɳɽʂʈʐʑᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘꞯʀꜱᴛᴜᴠᴡʏᴢ',
    'isldohsbcfklyddghilmnnrstzzabcdefghijklmnopqrstuvwyz'
  );
$$;

revoke all on function public.community_name_fold(text) from public, anon, authenticated;

-- One Latin skeleton per name, for the denylist: the fold above, then
-- Cyrillic, Greek and Armenian letters that look Latin become that Latin
-- letter, digits and signs used as letters become letters, i and l (and 1,
-- |, !) become l, everything but a-z is removed. Pure function.
create or replace function public.community_name_skeleton(p_text text)
returns text
language sql
immutable
set search_path = public
as $$
  select regexp_replace(
    translate(
      public.community_name_fold(p_text),
      -- Cyrillic, Greek and Armenian look-alikes, then digits and signs
      -- used as letters; every i-like letter becomes l.
      'аеорсухіјѕԁӏһԛԝвкмнтґәөүьїёοαρνικτυεχωμβγϲϳɑɡօսհոցզ0134578@$|!i',
      'aeopcyxljsdlhqwbkmhtreoybleoapvlktuexwubycjagouhngqoleastbaslll'
    ),
    '[^a-z]+', '', 'g'
  );
$$;

revoke all on function public.community_name_skeleton(text) from public, anon, authenticated;

create or replace function public.community_name_allowed(p_text text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select not exists (
    select 1
    from public.community_name_terms terms
    where public.community_name_skeleton(terms.term) <> ''
      and position(public.community_name_skeleton(terms.term) in public.community_name_skeleton(p_text)) > 0
  );
$$;

revoke all on function public.community_name_allowed(text) from public, anon, authenticated;

-- True when p_text has letters from more than one of the scripts whose
-- letters pass for Latin ones (Latin, Cyrillic, Greek, Armenian, Cherokee).
-- Other scripts (Han, Arabic, ...) may be mixed with Latin. Pure function.
-- community_clean_display_name applies it to each word, so a bilingual name
-- ("Ivan Иванов") passes and a word built from two alphabets does not.
create or replace function public.community_name_mixed_script(p_text text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select (
    (normalize(coalesce(p_text, ''), NFKC) ~ '[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]')::integer
    + (normalize(coalesce(p_text, ''), NFKC) ~ '[\u0400-\u052F\u1C80-\u1C8F\u2DE0-\u2DFF\uA640-\uA69F]')::integer
    + (normalize(coalesce(p_text, ''), NFKC) ~ '[\u0370-\u03FF\u1F00-\u1FFF]')::integer
    + (normalize(coalesce(p_text, ''), NFKC) ~ '[\u0531-\u058F]')::integer
    + (normalize(coalesce(p_text, ''), NFKC) ~ '[\u13A0-\u13FF\uAB70-\uABBF]')::integer
  ) > 1;
$$;

revoke all on function public.community_name_mixed_script(text) from public, anon, authenticated;

create or replace function public.community_normalize_handle(p_handle text)
returns text
language sql
immutable
set search_path = public
as $$
  select nullif(lower(regexp_replace(btrim(coalesce(p_handle, '')), '^@', '')), '');
$$;

revoke all on function public.community_normalize_handle(text) from public, anon, authenticated;

-- Why p_user_id may not take p_handle: null when it may. 'invalid' for the
-- format, 'unavailable' for everything else (reserved, held, denied, taken),
-- so the answer does not say which.
create or replace function public.community_handle_problem(p_user_id uuid, p_handle text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  normalized text := public.community_normalize_handle(p_handle);
begin
  if normalized is null or normalized !~ '^[a-z0-9_]{3,20}$' then
    return 'invalid';
  end if;

  if exists (select 1 from public.reserved_handles reserved where reserved.handle = normalized)
     or exists (select 1 from public.held_handles held where held.handle = normalized and held.held_until > now())
     or not public.community_name_allowed(normalized)
     or exists (
       select 1
       from public.profiles profiles
       where lower(profiles.username) = normalized
         and profiles.user_id <> p_user_id
     ) then
    return 'unavailable';
  end if;

  return null;
end;
$$;

revoke all on function public.community_handle_problem(uuid, text) from public, anon, authenticated;

-- Normalises and checks a community display name. Returns the cleaned name,
-- or raises.
create or replace function public.community_clean_display_name(p_display_name text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  cleaned text := btrim(regexp_replace(normalize(coalesce(p_display_name, ''), NFKC), '\s+', ' ', 'g'));
  name_word text;
begin
  if char_length(cleaned) < 1 or char_length(cleaned) > 40 then
    raise exception 'display_name_invalid' using errcode = '22023', hint = 'A name is 1 to 40 characters.';
  end if;

  -- Control characters, and invisible or direction characters (zero-width
  -- space, bidi marks and overrides, word joiners, variation selectors other
  -- than U+FE0F, BOM, fillers).
  if cleaned ~ '[[:cntrl:]]'
     or cleaned ~ '[­͏؜ᅟᅠ឴឵᠎​‎‏‪-‮⁠-⁯ㅤ︀-︎﻿ﾠ]' then
    raise exception 'display_name_invalid' using errcode = '22023';
  end if;

  -- Second review (original 6): the zero-width non-joiner and joiner belong
  -- inside Arabic-script and Indic words (Persian, Malayalam, ...). One is
  -- allowed right after a letter or sign of those scripts, when what follows
  -- is another one, a space or the end; anywhere else it is refused.
  if cleaned ~ '(^|[^؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-ﻼऀ-෿])[‌‍]'
     or cleaned ~ '[‌‍][^؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-ﻼऀ-෿ ]' then
    raise exception 'display_name_invalid' using errcode = '22023';
  end if;

  -- U+FE0F (emoji presentation) only right after an emoji or symbol.
  if cleaned ~ '(^|[^©®‼⁉™ℹ↔-↙↩↪⌚-⏿Ⓜ▪-➿⤴⤵⬅-⭕〰〽㊗㊙\U0001F000-\U0001FAFF])️' then
    raise exception 'display_name_invalid' using errcode = '22023';
  end if;

  -- Finding 6, per word: one alphabet among those whose letters pass for
  -- Latin in each word.
  foreach name_word in array regexp_split_to_array(cleaned, ' ') loop
    if public.community_name_mixed_script(name_word) then
      raise exception 'display_name_invalid' using errcode = '22023', hint = 'Use one alphabet in each word.';
    end if;
  end loop;

  if not public.community_name_allowed(cleaned) then
    raise exception 'display_name_unavailable' using errcode = '22023';
  end if;

  return cleaned;
end;
$$;

revoke all on function public.community_clean_display_name(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Guard on direct profile writes
-- ---------------------------------------------------------------------------

-- The handle rules for a direct write (the guard below). Counts the attempt
-- against handle_attempts_per_hour, then answers false when the change is
-- refused: too soon after the last change (when there is an old handle),
-- reserved, held, denied, or used by another account. All refusals look the
-- same. On true the old handle is held. The guard runs as the writing client
-- (it must, to tell a client from a SECURITY DEFINER RPC), so clients hold
-- EXECUTE; the function answers only inside a trigger and only for the
-- signed-in person's own row (security review finding 9: it is not a
-- callable "is this handle restricted" oracle).
create or replace function public.community_direct_handle_change(
  p_user_id uuid,
  p_old_handle text,
  p_new_handle text
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  normalized text := lower(p_new_handle);
  last_changed_at timestamptz;
begin
  if pg_trigger_depth() < 1 or p_user_id is null or p_user_id is distinct from auth.uid() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;

  if not public.community_take_action(p_user_id, 'handle', settings.handle_attempts_per_hour, interval '1 hour') then
    return false;
  end if;

  if p_old_handle is not null then
    select profiles.handle_changed_at into last_changed_at
    from public.profiles profiles
    where profiles.user_id = p_user_id;

    if last_changed_at is not null and last_changed_at > now() - settings.handle_change_interval then
      return false;
    end if;
  end if;

  if normalized is not null and (
       exists (select 1 from public.reserved_handles reserved where reserved.handle = normalized)
       or exists (select 1 from public.held_handles held where held.handle = normalized and held.held_until > now())
       or not public.community_name_allowed(normalized)
       or exists (
         select 1 from public.profiles profiles
         where lower(profiles.username) = normalized
           and profiles.user_id <> p_user_id
       )
     ) then
    return false;
  end if;

  if p_old_handle is not null then
    insert into public.held_handles (handle, held_until)
    values (lower(p_old_handle), now() + settings.handle_hold_after_deletion)
    on conflict (handle) do update set held_until = greatest(held_handles.held_until, excluded.held_until);
  end if;

  return true;
end;
$$;

revoke all on function public.community_direct_handle_change(uuid, text, text) from public, anon, authenticated;
grant execute on function public.community_direct_handle_change(uuid, text, text) to authenticated;

-- Second review, N3: a display name written directly (app v1.0.2) by
-- someone who is not joined, while their name is shown to someone through
-- the community: they follow or are followed through a community follow, or
-- have a follow request open either way. Then the name must pass the same
-- checks as a community name (community_clean_display_name); when it does
-- not, the guard keeps the old name silently. Share-code pairs only see each
-- other's names as before (unchecked, as in app v1.0.2). Same gate as
-- community_direct_handle_change: answers only inside a trigger and only for
-- the signed-in person's own row. A null name is allowed (lists show a
-- default).
create or replace function public.community_direct_name_allowed(p_user_id uuid, p_display_name text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if pg_trigger_depth() < 1 or p_user_id is null or p_user_id is distinct from auth.uid() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;

  if p_display_name is null then
    return true;
  end if;

  if not exists (
       select 1 from public.board_follows follows
       where follows.follower_user_id = p_user_id and follows.source = 'community'
     )
     and not exists (
       select 1
       from public.board_follows follows
       join public.boards boards on boards.id = follows.board_id
       where boards.owner_user_id = p_user_id and follows.source = 'community'
     )
     and not exists (
       select 1 from public.follow_requests requests
       where requests.requester_user_id = p_user_id or requests.owner_user_id = p_user_id
     ) then
    return true;
  end if;

  perform public.community_clean_display_name(p_display_name);
  return true;
exception
  when sqlstate '22023' then
    return false;
end;
$$;

revoke all on function public.community_direct_name_allowed(uuid, text) from public, anon, authenticated;
grant execute on function public.community_direct_name_allowed(uuid, text) to authenticated;

-- SECURITY INVOKER on purpose: current_user is the client role on a direct
-- write and the function owner inside a SECURITY DEFINER RPC.
create or replace function public.guard_profile_community_fields()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.community_joined_at is not null
      or new.community_status is distinct from 'active'
      or new.handle_changed_at is not null then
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
$$;

revoke all on function public.guard_profile_community_fields() from public, anon, authenticated;

drop trigger if exists guard_profile_community_fields on public.profiles;
create trigger guard_profile_community_fields
before insert or update on public.profiles
for each row
execute function public.guard_profile_community_fields();

-- ---------------------------------------------------------------------------
-- Search indexes (joined and active profiles only)
-- ---------------------------------------------------------------------------

create extension if not exists pg_trgm with schema extensions;

create index if not exists profiles_community_handle_prefix_idx
  on public.profiles (lower(username) text_pattern_ops)
  where community_joined_at is not null and community_status = 'active' and username is not null;

do $$
declare
  trgm_schema text;
begin
  select extnamespace::regnamespace::text
  into trgm_schema
  from pg_extension
  where extname = 'pg_trgm';

  -- Fixed text; only the extension's schema name is substituted.
  execute format(
    'create index if not exists profiles_community_display_name_trgm_idx on public.profiles using gin (lower(display_name) %I.gin_trgm_ops) where community_joined_at is not null and community_status = %L',
    trgm_schema,
    'active'
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- join_community, update_community_profile
-- ---------------------------------------------------------------------------

-- Shared by join and update: sets handle and name on the caller's row.
-- Answers with a status instead of raising, so the counted attempt is kept
-- (an exception would roll the rate-limit row back and leave probing
-- unlimited). Statuses: ok, rate_limited, unavailable (suspended),
-- not_joined, handle_invalid, handle_unavailable, handle_change_too_soon,
-- display_name_invalid, display_name_unavailable.
create or replace function public.community_apply_profile(
  p_user_id uuid,
  p_handle text,
  p_display_name text,
  p_joining boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  settings public.community_settings := public.community_current_settings();
  profile_row public.profiles;
  next_handle text;
  next_name text;
  problem text;
begin
  select * into profile_row
  from public.profiles profiles
  where profiles.user_id = p_user_id
  for update;

  if not found then
    raise exception 'Profile not found.';
  end if;

  if profile_row.community_status = 'suspended' then
    return jsonb_build_object('status', 'unavailable');
  end if;

  if not p_joining and profile_row.community_joined_at is null then
    return jsonb_build_object('status', 'not_joined');
  end if;

  if not public.community_take_action(p_user_id, 'handle', settings.handle_attempts_per_hour, interval '1 hour') then
    return jsonb_build_object('status', 'rate_limited');
  end if;

  begin
    next_handle := coalesce(public.community_normalize_handle(p_handle), lower(profile_row.username));
    next_name := case
      when p_display_name is null and not p_joining then profile_row.display_name
      else public.community_clean_display_name(coalesce(p_display_name, profile_row.display_name))
    end;

    if next_handle is distinct from lower(profile_row.username) or p_joining then
      problem := public.community_handle_problem(p_user_id, next_handle);
      if problem is not null then
        raise exception 'handle_%', problem using errcode = '22023';
      end if;
    end if;

    -- Choosing a first handle is not a change; replacing one is (also when
    -- it was set by app v1.0.2 before joining).
    if profile_row.username is not null and next_handle is distinct from lower(profile_row.username) then
      if profile_row.handle_changed_at is not null
         and profile_row.handle_changed_at > now() - settings.handle_change_interval then
        raise exception 'handle_change_too_soon' using errcode = '22023';
      end if;

      if profile_row.username is not null then
        insert into public.held_handles (handle, held_until)
        values (lower(profile_row.username), now() + settings.handle_hold_after_deletion)
        on conflict (handle) do update set held_until = greatest(held_handles.held_until, excluded.held_until);
      end if;
    end if;

    update public.profiles profiles
    set
      username = next_handle,
      display_name = next_name,
      handle_changed_at = case
        when profile_row.username is not null and next_handle is distinct from lower(profile_row.username) then now()
        else profiles.handle_changed_at
      end,
      community_joined_at = case when p_joining then coalesce(profiles.community_joined_at, now()) else profiles.community_joined_at end,
      updated_at = now()
    where profiles.user_id = p_user_id
    returning * into profile_row;
  exception
    when unique_violation then
      return jsonb_build_object('status', 'handle_unavailable');
    when sqlstate '22023' then
      return jsonb_build_object('status', sqlerrm);
  end;

  return jsonb_build_object(
    'status', 'ok',
    'handle', profile_row.username,
    'display_name', profile_row.display_name,
    'community_joined_at', profile_row.community_joined_at,
    'handle_changed_at', profile_row.handle_changed_at
  );
end;
$$;

revoke all on function public.community_apply_profile(uuid, text, text, boolean) from public, anon, authenticated;

create or replace function public.join_community(p_handle text, p_display_name text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  return public.community_apply_profile(auth.uid(), p_handle, p_display_name, true);
end;
$$;

create or replace function public.update_community_profile(
  p_handle text default null,
  p_display_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  return public.community_apply_profile(auth.uid(), p_handle, p_display_name, false);
end;
$$;

revoke all on function public.join_community(text, text) from public, anon;
revoke all on function public.update_community_profile(text, text) from public, anon;
grant execute on function public.join_community(text, text) to authenticated;
grant execute on function public.update_community_profile(text, text) to authenticated;

commit;
