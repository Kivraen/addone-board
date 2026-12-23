-- Board modes (recipes), cloud part 2 of 5: schema, validators, goal timeline.
--
-- Contract: Docs/plans/board-recipes-design.md, "Contract (v1)". Summary:
--   * A mode is a recipe. v1 knows exactly two: Simple and Weekly goal.
--   * board_habit_eras.recipe is what the owner wants for that habit.
--   * devices.recipe_id and devices.recipe_engine mirror what the board
--     confirms in its snapshot (settings.recipe, settings.recipe_caps).
--   * board_weekly_target_changes.weekly_target null = no goal from that week.
--   * devices.weekly_target and board_habit_eras.weekly_target stay 1..7: the
--     remembered goal, kept while the board is in Simple.
--   * A snapshot's week_targets may hold 0 (no goal that week).
--   * A snapshot may carry day_log: 168 dated days, mode-independent.
--
-- Old boards and old apps keep working unchanged: every existing row is
-- Weekly goal, a board that reports no recipe_caps is engine 0 (Weekly goal
-- only), and nothing here changes week_targets_json_is_valid, which the app's
-- history draft, the flash RPC and the backup validator still use.

begin;

-- ---------------------------------------------------------------------------
-- Recipes
-- ---------------------------------------------------------------------------

-- The canonical recipe for an id, or null for an unknown id.
create or replace function public.board_recipe_for_id(p_recipe_id text)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select case p_recipe_id
    when 'simple' then
      '{"v":1,"id":"simple","step":"day","mark":"toggle","layout":{"rows":8,"block":8,"align":"anchor"},"goal":null}'::jsonb
    when 'weekly_goal' then
      '{"v":1,"id":"weekly_goal","step":"day","mark":"toggle","layout":{"rows":7,"block":7,"align":"monday"},"goal":{"per":"week"}}'::jsonb
    else null
  end
$$;

-- True only for one of the two v1 recipes exactly: all keys, no others, the
-- same values with the same number spelling (1, not 1.0), at most 256 bytes.
-- Comparing the jsonb text form ignores key order and whitespace only.
create or replace function public.board_recipe_is_valid(p_recipe jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(
    p_recipe is not null
    and jsonb_typeof(p_recipe) = 'object'
    and octet_length(p_recipe::text) <= 256
    and p_recipe::text in (
      public.board_recipe_for_id('simple')::text,
      public.board_recipe_for_id('weekly_goal')::text
    ),
    false
  )
$$;

-- Day log: {"end":"YYYY-MM-DD","n":168,"bits":"<42 lowercase hex chars>"}.
-- Bit i (byte i div 8, mask 1 << (i mod 8)) is day end - i. SQL null (no day
-- log sent) is valid; JSON null and every other shape are not.
create or replace function public.day_log_json_is_valid(p_day_log jsonb)
returns boolean
language plpgsql
immutable
set search_path = public
as $$
declare
  end_text text;
  end_date date;
begin
  if p_day_log is null then
    return true;
  end if;

  if jsonb_typeof(p_day_log) <> 'object' then
    return false;
  end if;

  if (select array_agg(key order by key) from jsonb_object_keys(p_day_log) as keys(key)) is distinct from array['bits', 'end', 'n'] then
    return false;
  end if;

  if jsonb_typeof(p_day_log -> 'end') <> 'string'
    or jsonb_typeof(p_day_log -> 'n') <> 'number'
    or jsonb_typeof(p_day_log -> 'bits') <> 'string'
  then
    return false;
  end if;

  if (p_day_log ->> 'n') <> '168' then
    return false;
  end if;

  if (p_day_log ->> 'bits') !~ '^[0-9a-f]{42}$' then
    return false;
  end if;

  end_text := p_day_log ->> 'end';
  if end_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    return false;
  end if;

  begin
    end_date := end_text::date;
  exception when others then
    return false;
  end;

  -- Rejects dates the cast normalises (none for this pattern today) and keeps
  -- the check exact.
  return to_char(end_date, 'YYYY-MM-DD') = end_text;
end;
$$;

-- The snapshot's week_targets: null, or 21 integers 0..7 (0 = no goal that
-- week). week_targets_json_is_valid (1..7) is left as it is for its other
-- callers.
create or replace function public.runtime_week_targets_json_is_valid(p_week_targets jsonb)
returns boolean
language sql
immutable
as $$
  select
    p_week_targets is null
    or (
      jsonb_typeof(p_week_targets) = 'array'
      and jsonb_array_length(p_week_targets) = 21
      and not exists (
        select 1
        from jsonb_array_elements_text(p_week_targets) as entry(value)
        where entry.value !~ '^\d{1,2}$'
          or entry.value::integer > 7
      )
    )
$$;

revoke all on function public.board_recipe_for_id(text) from public, anon, authenticated, service_role;
revoke all on function public.board_recipe_is_valid(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.day_log_json_is_valid(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.runtime_week_targets_json_is_valid(jsonb) from public, anon, authenticated, service_role;
-- Pure functions with no data access, used in table constraints; the same
-- grants as week_targets_json_is_valid and board_days_json_is_valid.
grant execute on function public.board_recipe_for_id(text) to public, anon, authenticated, service_role;
grant execute on function public.board_recipe_is_valid(jsonb) to public, anon, authenticated, service_role;
grant execute on function public.day_log_json_is_valid(jsonb) to public, anon, authenticated, service_role;
grant execute on function public.runtime_week_targets_json_is_valid(jsonb) to public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The default for new boards: one setting, so making Simple the default later
-- is one update (device_identity_settings is the one-row, service-role-only
-- settings table):
--   update public.device_identity_settings set default_recipe_for_new_boards = 'simple';
-- ---------------------------------------------------------------------------

alter table public.device_identity_settings
  add column if not exists default_recipe_for_new_boards text not null default 'weekly_goal';

alter table public.device_identity_settings
  drop constraint if exists device_identity_settings_default_recipe_check;
alter table public.device_identity_settings
  add constraint device_identity_settings_default_recipe_check
  check (default_recipe_for_new_boards in ('simple', 'weekly_goal'));

comment on column public.device_identity_settings.default_recipe_for_new_boards is
  'Board modes. The recipe a new habit era gets when nobody chose one (a new claim). weekly_goal until the app that can show Simple is the floor.';

create or replace function public.default_board_recipe()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select public.board_recipe_for_id(
    coalesce(
      (select settings.default_recipe_for_new_boards from public.device_identity_settings settings where settings.id),
      'weekly_goal'
    )
  )
$$;

revoke all on function public.default_board_recipe() from public, anon, authenticated, service_role;
grant execute on function public.default_board_recipe() to service_role;

-- ---------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------

-- What the owner wants for this habit. Existing rows are Weekly goal (the
-- only mode there was); new rows take the default above.
alter table public.board_habit_eras
  add column if not exists recipe jsonb not null
  default '{"v":1,"id":"weekly_goal","step":"day","mark":"toggle","layout":{"rows":7,"block":7,"align":"monday"},"goal":{"per":"week"}}'::jsonb;
alter table public.board_habit_eras
  alter column recipe set default public.default_board_recipe();
alter table public.board_habit_eras
  drop constraint if exists board_habit_eras_recipe_check;
alter table public.board_habit_eras
  add constraint board_habit_eras_recipe_check check (public.board_recipe_is_valid(recipe));

-- When the owner last chose the recipe. Part of the apply_board_recipe
-- request key, so each choice is sent to the board at most once by the
-- snapshot reconciliation.
alter table public.board_habit_eras
  add column if not exists recipe_requested_at timestamptz;

comment on column public.board_habit_eras.recipe is
  'Board modes. The recipe the owner wants for this habit (board_recipe_is_valid). devices.recipe_id is what the board confirms.';
comment on column public.board_habit_eras.weekly_target is
  'The goal for this habit, 1..7. In Simple it is the remembered goal; board_weekly_target_changes holds the per-week goal (null = none).';

-- What the board confirms.
alter table public.devices
  add column if not exists recipe_id text not null default 'weekly_goal';
alter table public.devices
  add column if not exists recipe_engine smallint not null default 0;
alter table public.devices
  drop constraint if exists devices_recipe_id_check;
alter table public.devices
  add constraint devices_recipe_id_check check (recipe_id in ('simple', 'weekly_goal'));
alter table public.devices
  drop constraint if exists devices_recipe_engine_check;
alter table public.devices
  add constraint devices_recipe_engine_check check (recipe_engine >= 0);

comment on column public.devices.recipe_id is
  'Board modes. The recipe id the board last confirmed (snapshot settings.recipe). weekly_goal for boards on firmware without recipes.';
comment on column public.devices.recipe_engine is
  'Board modes. The recipe engine version the board reports (snapshot settings.recipe_caps). 0 = firmware without recipes: Weekly goal only, no apply_board_recipe.';

-- Per-week goal: null = no goal from that week (Simple).
alter table public.board_weekly_target_changes
  alter column weekly_target drop not null;
-- The existing check (weekly_target between 1 and 7) already lets null through.

comment on column public.board_weekly_target_changes.weekly_target is
  'The goal from effective_week_start on, 1..7, or null for no goal (Simple). Read it with resolve_board_goal_for_week.';

-- The board's dated day log, as sent.
alter table public.device_runtime_snapshots
  add column if not exists day_log jsonb;
alter table public.device_runtime_snapshots
  drop constraint if exists device_runtime_snapshots_day_log_check;
alter table public.device_runtime_snapshots
  add constraint device_runtime_snapshots_day_log_check check (public.day_log_json_is_valid(day_log));

alter table public.board_backups
  add column if not exists day_log jsonb;
alter table public.board_backups
  drop constraint if exists board_backups_day_log_check;
alter table public.board_backups
  add constraint board_backups_day_log_check check (public.day_log_json_is_valid(day_log));

-- ---------------------------------------------------------------------------
-- Goal timeline
-- ---------------------------------------------------------------------------

-- The goal for a week, or null when the week has no goal. The newest change
-- at or before the week wins, null included; with no change the fallback is
-- used (null fallback = no goal). resolve_board_weekly_target_for_week is
-- unchanged and still answers 1..7 (it treats a null change as "use the
-- fallback") for the callers that send a number to old boards.
create or replace function public.resolve_board_goal_for_week(
  p_board_id uuid,
  p_history_era integer,
  p_week_start date,
  p_fallback_weekly_target integer
)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  with latest as (
    select changes.weekly_target
    from public.board_weekly_target_changes changes
    where changes.board_id = p_board_id
      and changes.history_era = p_history_era
      and changes.effective_week_start <= p_week_start
    order by changes.effective_week_start desc
    limit 1
  )
  select case
    when exists (select 1 from latest) then
      (select case when latest.weekly_target is null then null else greatest(1, least(latest.weekly_target, 7)) end from latest)
    when p_fallback_weekly_target is null then null
    else greatest(1, least(p_fallback_weekly_target, 7))
  end
$$;

revoke all on function public.resolve_board_goal_for_week(uuid, integer, date, integer) from public, anon, authenticated, service_role;
grant execute on function public.resolve_board_goal_for_week(uuid, integer, date, integer) to service_role;

-- Same signature and grants as before (create or replace keeps them). Now
-- accepts 0 in week_targets and stores it as null (no goal that week).
create or replace function public.persist_visible_week_targets_for_history_era(
  p_board_id uuid,
  p_history_era integer,
  p_current_week_start date,
  p_week_targets jsonb,
  p_fallback_weekly_target integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_fallback_weekly_target integer := greatest(1, least(coalesce(p_fallback_weekly_target, 1), 7));
  oldest_visible_week_start date := p_current_week_start - 140;
  target_before_visible integer;
begin
  if p_board_id is null or p_history_era is null or p_current_week_start is null or p_week_targets is null then
    return;
  end if;

  if not public.runtime_week_targets_json_is_valid(p_week_targets) then
    raise exception 'week_targets must be a 21-entry array of weekly targets between 0 and 7.';
  end if;

  delete from public.board_weekly_target_changes changes
  where changes.board_id = p_board_id
    and changes.history_era = p_history_era
    and changes.effective_week_start between oldest_visible_week_start and p_current_week_start;

  target_before_visible := public.resolve_board_goal_for_week(
    p_board_id,
    p_history_era,
    oldest_visible_week_start - 7,
    normalized_fallback_weekly_target
  );

  insert into public.board_weekly_target_changes as changes (
    board_id,
    history_era,
    effective_week_start,
    weekly_target
  )
  with desired_window as (
    select
      p_current_week_start - (week_index * 7) as week_start,
      case
        when (p_week_targets ->> week_index)::integer = 0 then null
        else greatest(
          1,
          least(
            coalesce((p_week_targets ->> week_index)::integer, normalized_fallback_weekly_target),
            7
          )
        )
      end as desired_target
    from generate_series(20, 0, -1) as week_index
  ),
  change_points as (
    select
      desired_window.week_start,
      desired_window.desired_target,
      lag(desired_window.desired_target, 1, target_before_visible) over (order by desired_window.week_start) as previous_target
    from desired_window
  )
  select
    p_board_id,
    p_history_era,
    change_points.week_start,
    change_points.desired_target
  from change_points
  where change_points.desired_target is distinct from change_points.previous_target
  on conflict (board_id, history_era, effective_week_start)
  do update
  set
    weekly_target = excluded.weekly_target,
    updated_at = now();
end;
$$;

-- ---------------------------------------------------------------------------
-- apply_board_recipe helpers
-- ---------------------------------------------------------------------------

-- The anchor (era start, the board's logical date) of a habit era.
create or replace function public.board_habit_era_anchor_date(p_board_id uuid, p_history_era integer, p_device_id uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    eras.habit_started_on_local,
    public.logical_local_date_for_timestamp(eras.started_at, devices.timezone, devices.day_reset_time)
  )
  from public.board_habit_eras eras
  join public.devices devices
    on devices.id = p_device_id
  where eras.board_id = p_board_id
    and eras.history_era = p_history_era
$$;

-- The habit era's stored start (the owner's choice), never clamped to the
-- board's today. Third review (P6.3): request keys use this one, so a key
-- does not change while the clamped anchor follows the board's today.
create or replace function public.board_habit_era_start_date(p_board_id uuid, p_history_era integer, p_device_id uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    eras.habit_started_on_local,
    public.logical_local_date_for_timestamp(eras.started_at, devices.timezone, devices.day_reset_time)
  )
  from public.board_habit_eras eras
  join public.devices devices
    on devices.id = p_device_id
  where eras.board_id = p_board_id
    and eras.history_era = p_history_era
$$;

revoke all on function public.board_habit_era_start_date(uuid, integer, uuid) from public, anon, authenticated, service_role;
grant execute on function public.board_habit_era_start_date(uuid, integer, uuid) to service_role;

-- One request key per owner choice (era, recipe, anchor, time of the choice),
-- shared by the app RPCs and the snapshot reconciliation, so a choice is
-- queued at most once and a refused recipe is not sent again and again.
-- Confirmation review: p_anchor_clamped (the anchor sent is the board's
-- today, before the stored start) is part of the key, so a choice is sent
-- at most twice: once clamped, and once more with the real start when the
-- board reaches it.
create or replace function public.board_recipe_request_key(
  p_device_id uuid,
  p_history_era integer,
  p_recipe_id text,
  p_anchor_date date,
  p_requested_at timestamptz,
  p_anchor_clamped boolean default false
)
returns text
language sql
immutable
set search_path = public
as $$
  select 'apply_board_recipe:' || p_device_id::text
    || ':' || p_history_era::text
    || ':' || coalesce(p_recipe_id, '')
    || ':' || coalesce(p_anchor_date::text, '')
    || ':' || coalesce(to_char(p_requested_at at time zone 'UTC', 'YYYYMMDDHH24MISSUS'), '')
    || case when coalesce(p_anchor_clamped, false) then ':clamped' else '' end
$$;

revoke all on function public.board_habit_era_anchor_date(uuid, integer, uuid) from public, anon, authenticated, service_role;
revoke all on function public.board_recipe_request_key(uuid, integer, text, date, timestamptz, boolean) from public, anon, authenticated, service_role;
grant execute on function public.board_habit_era_anchor_date(uuid, integer, uuid) to service_role;
grant execute on function public.board_recipe_request_key(uuid, integer, text, date, timestamptz, boolean) to service_role;

commit;
