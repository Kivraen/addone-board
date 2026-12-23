begin;

-- Twelve more friend animations (the maintainer, 2026-12-23), drawn by firmware 2.1.0.
--
-- A board that can play them reports animation_caps >= 1 in its settings. An
-- older board plays its first animation for a name it does not know, so it
-- never gets one: a trigger puts the closest old animation in its place. That
-- covers the flash, the try-out in the app and any later sender.

create or replace function public.community_flash_transition_is_valid(p_transition text)
returns boolean
language sql
immutable
set search_path = public
as $$
  -- Same list as device_memberships_celebration_transition_check below.
  select p_transition in (
    'column_wipe', 'reverse_wipe', 'center_split', 'top_drop',
    'diagonal_wave', 'constellation', 'bottom_rise', 'edge_close',
    'reverse_diagonal', 'matrix_rain', 'venetian', 'pulse_ring',
    'laser_scan', 'spiral_collapse', 'glitch_overwrite', 'comet_overwrite',
    'rearrange', 'plus_one', 'fireworks', 'heartbeat',
    'gravity', 'slot_machine', 'black_hole', 'water_drop',
    'equalizer', 'snake', 'shooting_stars', 'aurora'
  );
$$;

alter table public.device_memberships
  drop constraint if exists device_memberships_celebration_transition_check;

alter table public.device_memberships
  add constraint device_memberships_celebration_transition_check
  check (
    celebration_transition in (
      'column_wipe', 'reverse_wipe', 'center_split', 'top_drop',
      'diagonal_wave', 'constellation', 'bottom_rise', 'edge_close',
      'reverse_diagonal', 'matrix_rain', 'venetian', 'pulse_ring',
      'laser_scan', 'spiral_collapse', 'glitch_overwrite', 'comet_overwrite',
      'rearrange', 'plus_one', 'fireworks', 'heartbeat',
      'gravity', 'slot_machine', 'black_hole', 'water_drop',
      'equalizer', 'snake', 'shooting_stars', 'aurora'
    )
  );

-- Only the list changed (20261215106000): it is the function above now.
create or replace function public.set_shared_board_celebration_preferences(
  p_device_id uuid,
  p_membership_id uuid,
  p_enabled boolean default null,
  p_transition text default null,
  p_transition_speed text default null,
  p_dwell_seconds integer default null
)
returns public.device_memberships
language plpgsql
security definer
set search_path = public
as $$
declare
  next_transition text := nullif(trim(coalesce(p_transition, '')), '');
  next_transition_speed text := nullif(trim(coalesce(p_transition_speed, '')), '');
  next_dwell_seconds integer := p_dwell_seconds;
  viewer_membership public.device_memberships;
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  if next_transition is not null and not public.community_flash_transition_is_valid(next_transition) then
    raise exception 'Unsupported celebration transition.';
  end if;

  if next_transition_speed is not null and next_transition_speed not in ('very_fast', 'fast', 'balanced', 'slow', 'even_slower') then
    raise exception 'Unsupported celebration speed.';
  end if;

  if next_dwell_seconds is not null and (next_dwell_seconds < 1 or next_dwell_seconds > 60) then
    raise exception 'Celebration dwell seconds must be between 1 and 60.';
  end if;

  select *
  into viewer_membership
  from public.device_memberships memberships
  where memberships.id = p_membership_id
    and memberships.device_id = p_device_id
  for update;

  if not found or viewer_membership.via_community then
    raise exception 'Shared board membership not found.';
  end if;

  if viewer_membership.user_id <> auth.uid() then
    raise exception 'You can only update your own shared-board preferences.';
  end if;

  if viewer_membership.role <> 'viewer' then
    raise exception 'Only viewer memberships can change celebration preferences.';
  end if;

  if viewer_membership.status <> 'approved' then
    raise exception 'Only approved shared boards can change celebration preferences.';
  end if;

  update public.device_memberships memberships
  set
    celebration_enabled = coalesce(p_enabled, memberships.celebration_enabled),
    celebration_transition = coalesce(next_transition, memberships.celebration_transition),
    celebration_transition_speed = coalesce(next_transition_speed, memberships.celebration_transition_speed),
    celebration_dwell_seconds = coalesce(next_dwell_seconds, memberships.celebration_dwell_seconds)
  where memberships.id = viewer_membership.id
  returning * into viewer_membership;

  return viewer_membership;
end;
$$;

-- ---------------------------------------------------------------------------
-- What a board can play
-- ---------------------------------------------------------------------------

create or replace function public.board_plays_new_animations(p_device_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select case
      when snapshots.settings ->> 'animation_caps' ~ '^[0-9]{1,3}$' then (snapshots.settings ->> 'animation_caps')::integer >= 1
    end
    from public.device_runtime_snapshots snapshots
    where snapshots.device_id = p_device_id
    -- By time, not by revision: an erased or restored board counts from low again.
    order by snapshots.generated_at desc, snapshots.created_at desc, snapshots.revision desc
    limit 1
  ), false);
$$;

revoke all on function public.board_plays_new_animations(uuid) from public, anon, authenticated;

create or replace function public.fit_animation_to_board()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  closest text := case new.payload ->> 'transition_style'
    when 'rearrange' then 'constellation'
    when 'plus_one' then 'center_split'
    when 'fireworks' then 'pulse_ring'
    when 'heartbeat' then 'pulse_ring'
    when 'gravity' then 'top_drop'
    when 'slot_machine' then 'matrix_rain'
    when 'black_hole' then 'spiral_collapse'
    when 'water_drop' then 'pulse_ring'
    when 'equalizer' then 'bottom_rise'
    when 'snake' then 'comet_overwrite'
    when 'shooting_stars' then 'matrix_rain'
    when 'aurora' then 'diagonal_wave'
  end;
begin
  if closest is not null and not public.board_plays_new_animations(new.device_id) then
    new.payload := jsonb_set(new.payload, '{transition_style}', to_jsonb(closest));
  end if;

  return new;
end;
$$;

revoke all on function public.fit_animation_to_board() from public, anon, authenticated;

drop trigger if exists fit_animation_to_board on public.device_commands;
create trigger fit_animation_to_board
before insert on public.device_commands
for each row
when (new.kind = 'play_friend_celebration')
execute function public.fit_animation_to_board();

-- ---------------------------------------------------------------------------
-- New follows: a random one of what all the follower's boards can play
-- ---------------------------------------------------------------------------

create or replace function public.random_flash_transition(p_follower_user_id uuid)
returns text
language sql
volatile
security definer
set search_path = public
as $$
  select names.name
  from (
    select name, false as is_new from unnest(array[
      'column_wipe', 'reverse_wipe', 'center_split', 'top_drop',
      'diagonal_wave', 'constellation', 'bottom_rise', 'edge_close',
      'reverse_diagonal', 'matrix_rain', 'venetian', 'pulse_ring',
      'laser_scan', 'spiral_collapse', 'glitch_overwrite', 'comet_overwrite'
    ]) name
    union all
    select name, true from unnest(array[
      'rearrange', 'plus_one', 'fireworks', 'heartbeat',
      'gravity', 'slot_machine', 'black_hole', 'water_drop',
      'equalizer', 'snake', 'shooting_stars', 'aurora'
    ]) name
  ) names
  where not names.is_new
    or (
      select bool_and(public.board_plays_new_animations(owned.device_id))
      from public.device_memberships owned
      where owned.user_id = p_follower_user_id
        and owned.role = 'owner'
        and owned.status = 'approved'
    )
  order by random()
  limit 1;
$$;

commit;
