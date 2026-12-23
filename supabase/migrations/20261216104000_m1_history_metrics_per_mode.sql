-- Board modes (recipes), cloud part 5 of 5: history metrics per mode.
--
-- list_device_history_metrics_for_user() and
-- list_shared_board_history_metrics_for_user(uuid[]) keep every column they
-- had, in the same order and with the same meaning for existing callers, and
-- add four at the end:
--   current_recipe_id   text     'simple' | 'weekly_goal': the mode the owner
--                                chose for the current habit; 'weekly_goal'
--                                for a board without a recipe engine. What the
--                                board confirms is devices.recipe_id and the
--                                snapshot's settings.recipe.
--   goal_weeks_total    bigint   weeks with a goal since the habit started:
--                                finished weeks, plus this week once its goal
--                                is met (so successful_weeks_total <= this).
--   current_streak_days integer  consecutive done days ending today, or
--                                ending yesterday while today is not done.
--   days_logged_total   bigint   done days in the current habit (the same
--                                count as recorded_days_total).
-- successful_weeks_total now leaves out weeks with no goal (Simple); weeks
-- with no goal count for neither success nor failure. For a board that was
-- never Simple nothing changes. current_weekly_target and
-- visible_week_targets keep answering 1..7 as old apps expect: for a week
-- with no goal they answer the remembered goal (devices.weekly_target).
--
-- A new return type needs drop and create; the grants are re-applied exactly
-- as they were.

begin;

drop function if exists public.list_device_history_metrics_for_user();
drop function if exists public.list_shared_board_history_metrics_for_user(uuid[]);

create function public.list_device_history_metrics_for_user()
returns table(
  device_id uuid,
  recorded_days_total bigint,
  successful_weeks_total bigint,
  history_era_started_at timestamptz,
  current_habit_name text,
  current_daily_minimum text,
  current_weekly_target integer,
  current_habit_started_on_local date,
  visible_week_targets jsonb,
  current_recipe_id text,
  goal_weeks_total bigint,
  current_streak_days integer,
  days_logged_total bigint
)
language plpgsql
security definer
set search_path = public
as $function$
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  return query
  with owned_devices as (
    select
      devices.id as device_id,
      devices.board_id,
      devices.name as device_name,
      devices.week_start,
      devices.weekly_target as live_weekly_target,
      devices.timezone,
      devices.day_reset_time,
      public.logical_local_date_for_timestamp(
        now(),
        devices.timezone,
        devices.day_reset_time
      ) as today_local,
      public.history_week_start(
        public.logical_local_date_for_timestamp(
          now(),
          devices.timezone,
          devices.day_reset_time
        ),
        devices.week_start
      ) as current_week_start,
      coalesce(boards.active_history_era, 1) as active_history_era,
      coalesce(boards.history_era_started_at, devices.created_at) as history_era_started_at,
      habit_eras.habit_name as era_habit_name,
      habit_eras.daily_minimum as era_daily_minimum,
      coalesce(habit_eras.weekly_target, devices.weekly_target) as era_weekly_target,
      habit_eras.habit_started_on_local as era_habit_started_on_local,
      public.history_week_start(
        coalesce(
          habit_eras.habit_started_on_local,
          public.logical_local_date_for_timestamp(
            coalesce(boards.history_era_started_at, devices.created_at),
            devices.timezone,
            devices.day_reset_time
          )
        ),
        devices.week_start
      ) as era_first_week_start,
      -- A board without a recipe engine is Weekly goal whatever was chosen.
      case
        when devices.recipe_engine >= 1 then coalesce(habit_eras.recipe ->> 'id', devices.recipe_id)
        else 'weekly_goal'
      end as era_recipe_id
    from public.device_memberships memberships
    join public.devices devices
      on devices.id = memberships.device_id
    left join public.boards boards
      on boards.id = devices.board_id
    left join public.board_habit_eras habit_eras
      on habit_eras.board_id = devices.board_id
     and habit_eras.history_era = coalesce(boards.active_history_era, 1)
    where memberships.user_id = auth.uid()
      and memberships.role = 'owner'
      and memberships.status = 'approved'
  ),
  day_totals as (
    select
      owned.device_id,
      count(*) filter (where states.is_done) as recorded_days_total
    from owned_devices owned
    left join public.device_day_states states
      on states.device_id = owned.device_id
     and states.history_era = owned.active_history_era
    group by owned.device_id
  ),
  weekly as (
    select
      owned.device_id,
      public.history_week_start(states.local_date, owned.week_start) as week_start,
      count(*) filter (where states.is_done) as done_days,
      -- null = no goal that week (Simple): neither a success nor a failure.
      public.resolve_board_goal_for_week(
        owned.board_id,
        owned.active_history_era,
        public.history_week_start(states.local_date, owned.week_start),
        case when owned.era_recipe_id = 'simple' then null else owned.era_weekly_target end
      ) as weekly_goal
    from owned_devices owned
    left join public.device_day_states states
      on states.device_id = owned.device_id
     and states.history_era = owned.active_history_era
    group by
      owned.device_id,
      owned.board_id,
      owned.active_history_era,
      owned.era_weekly_target,
      owned.era_recipe_id,
      public.history_week_start(states.local_date, owned.week_start)
  ),
  week_totals as (
    select
      weekly.device_id,
      count(*) filter (
        where weekly.week_start is not null
          and weekly.weekly_goal is not null
          and weekly.done_days >= weekly.weekly_goal
      ) as successful_weeks_total,
      -- Weeks with a goal since the habit started: finished ones, and this
      -- week once its goal is met.
      count(*) filter (
        where weekly.week_start is not null
          and weekly.weekly_goal is not null
          and weekly.week_start >= owned.era_first_week_start
          and (weekly.week_start < owned.current_week_start or weekly.done_days >= weekly.weekly_goal)
      ) as goal_weeks_total
    from weekly
    join owned_devices owned
      on owned.device_id = weekly.device_id
    group by weekly.device_id, owned.era_first_week_start, owned.current_week_start
  ),
  streaks as (
    -- Consecutive done days ending today, or ending yesterday while today is
    -- not done yet.
    select
      owned.device_id,
      (
        select count(*)::integer
        from (
          select
            states.local_date,
            row_number() over (order by states.local_date desc) - 1 as rn
          from public.device_day_states states
          where states.device_id = owned.device_id
            and states.history_era = owned.active_history_era
            and states.is_done
            and states.local_date <= owned.today_local
        ) done_days
        where done_days.local_date = (
          case
            when exists (
              select 1
              from public.device_day_states today_state
              where today_state.device_id = owned.device_id
                and today_state.history_era = owned.active_history_era
                and today_state.local_date = owned.today_local
                and today_state.is_done
            ) then owned.today_local
            else owned.today_local - 1
          end
        ) - done_days.rn::integer
      ) as current_streak_days
    from owned_devices owned
  ),
  week_target_timeline as (
    select
      owned.device_id,
      jsonb_agg(
        coalesce(
          public.resolve_board_goal_for_week(
            owned.board_id,
            owned.active_history_era,
            owned.current_week_start - (offsets.week_index * 7),
            owned.era_weekly_target
          ),
          greatest(1, least(coalesce(owned.live_weekly_target, 1), 7))
        )
        order by offsets.week_index
      ) as visible_week_targets
    from owned_devices owned
    cross join generate_series(0, 20) as offsets(week_index)
    group by owned.device_id
  )
  select
    owned.device_id,
    coalesce(day_totals.recorded_days_total, 0) as recorded_days_total,
    coalesce(week_totals.successful_weeks_total, 0) as successful_weeks_total,
    owned.history_era_started_at,
    coalesce(owned.era_habit_name, owned.device_name) as current_habit_name,
    owned.era_daily_minimum as current_daily_minimum,
    coalesce(
      public.resolve_board_goal_for_week(
        owned.board_id,
        owned.active_history_era,
        owned.current_week_start,
        owned.era_weekly_target
      ),
      greatest(1, least(coalesce(owned.live_weekly_target, 1), 7))
    )::integer as current_weekly_target,
    coalesce(
      owned.era_habit_started_on_local,
      public.logical_local_date_for_timestamp(
        owned.history_era_started_at,
        owned.timezone,
        owned.day_reset_time
      )
    ) as current_habit_started_on_local,
    week_target_timeline.visible_week_targets,
    owned.era_recipe_id as current_recipe_id,
    coalesce(week_totals.goal_weeks_total, 0) as goal_weeks_total,
    coalesce(streaks.current_streak_days, 0) as current_streak_days,
    coalesce(day_totals.recorded_days_total, 0) as days_logged_total
  from owned_devices owned
  left join day_totals
    on day_totals.device_id = owned.device_id
  left join week_totals
    on week_totals.device_id = owned.device_id
  left join streaks
    on streaks.device_id = owned.device_id
  left join week_target_timeline
    on week_target_timeline.device_id = owned.device_id;
end;
$function$;

create function public.list_shared_board_history_metrics_for_user(p_device_ids uuid[])
returns table(
  device_id uuid,
  recorded_days_total bigint,
  successful_weeks_total bigint,
  history_era_started_at timestamptz,
  current_habit_name text,
  current_daily_minimum text,
  current_weekly_target integer,
  current_habit_started_on_local date,
  visible_week_targets jsonb,
  current_recipe_id text,
  goal_weeks_total bigint,
  current_streak_days integer,
  days_logged_total bigint
)
language plpgsql
security definer
set search_path = public
as $function$
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;

  return query
  with accessible_devices as (
    select
      devices.id as device_id,
      devices.board_id,
      devices.name as device_name,
      devices.week_start,
      devices.weekly_target as live_weekly_target,
      devices.timezone,
      devices.day_reset_time,
      public.logical_local_date_for_timestamp(
        now(),
        devices.timezone,
        devices.day_reset_time
      ) as today_local,
      public.history_week_start(
        public.logical_local_date_for_timestamp(
          now(),
          devices.timezone,
          devices.day_reset_time
        ),
        devices.week_start
      ) as current_week_start,
      coalesce(boards.active_history_era, 1) as active_history_era,
      coalesce(boards.history_era_started_at, devices.created_at) as history_era_started_at,
      habit_eras.habit_name as era_habit_name,
      habit_eras.daily_minimum as era_daily_minimum,
      coalesce(habit_eras.weekly_target, devices.weekly_target) as era_weekly_target,
      habit_eras.habit_started_on_local as era_habit_started_on_local,
      public.history_week_start(
        coalesce(
          habit_eras.habit_started_on_local,
          public.logical_local_date_for_timestamp(
            coalesce(boards.history_era_started_at, devices.created_at),
            devices.timezone,
            devices.day_reset_time
          )
        ),
        devices.week_start
      ) as era_first_week_start,
      -- A board without a recipe engine is Weekly goal whatever was chosen.
      case
        when devices.recipe_engine >= 1 then coalesce(habit_eras.recipe ->> 'id', devices.recipe_id)
        else 'weekly_goal'
      end as era_recipe_id
    from public.device_memberships memberships
    join public.devices devices
      on devices.id = memberships.device_id
    left join public.boards boards
      on boards.id = devices.board_id
    left join public.board_habit_eras habit_eras
      on habit_eras.board_id = devices.board_id
     and habit_eras.history_era = coalesce(boards.active_history_era, 1)
    where memberships.user_id = auth.uid()
      and memberships.status = 'approved'
      -- Community second review, N2: a community follow reads the board
      -- through the community RPCs only.
      and not memberships.via_community
      and devices.id = any(p_device_ids)
  ),
  day_totals as (
    select
      accessible.device_id,
      count(*) filter (where states.is_done) as recorded_days_total
    from accessible_devices accessible
    left join public.device_day_states states
      on states.device_id = accessible.device_id
     and states.history_era = accessible.active_history_era
    group by accessible.device_id
  ),
  weekly as (
    select
      accessible.device_id,
      public.history_week_start(states.local_date, accessible.week_start) as week_start,
      count(*) filter (where states.is_done) as done_days,
      -- null = no goal that week (Simple): neither a success nor a failure.
      public.resolve_board_goal_for_week(
        accessible.board_id,
        accessible.active_history_era,
        public.history_week_start(states.local_date, accessible.week_start),
        case when accessible.era_recipe_id = 'simple' then null else accessible.era_weekly_target end
      ) as weekly_goal
    from accessible_devices accessible
    left join public.device_day_states states
      on states.device_id = accessible.device_id
     and states.history_era = accessible.active_history_era
    group by
      accessible.device_id,
      accessible.board_id,
      accessible.active_history_era,
      accessible.era_weekly_target,
      accessible.era_recipe_id,
      public.history_week_start(states.local_date, accessible.week_start)
  ),
  week_totals as (
    select
      weekly.device_id,
      count(*) filter (
        where weekly.week_start is not null
          and weekly.weekly_goal is not null
          and weekly.done_days >= weekly.weekly_goal
      ) as successful_weeks_total,
      -- Weeks with a goal since the habit started: finished ones, and this
      -- week once its goal is met.
      count(*) filter (
        where weekly.week_start is not null
          and weekly.weekly_goal is not null
          and weekly.week_start >= accessible.era_first_week_start
          and (weekly.week_start < accessible.current_week_start or weekly.done_days >= weekly.weekly_goal)
      ) as goal_weeks_total
    from weekly
    join accessible_devices accessible
      on accessible.device_id = weekly.device_id
    group by weekly.device_id, accessible.era_first_week_start, accessible.current_week_start
  ),
  streaks as (
    -- Consecutive done days ending today, or ending yesterday while today is
    -- not done yet.
    select
      accessible.device_id,
      (
        select count(*)::integer
        from (
          select
            states.local_date,
            row_number() over (order by states.local_date desc) - 1 as rn
          from public.device_day_states states
          where states.device_id = accessible.device_id
            and states.history_era = accessible.active_history_era
            and states.is_done
            and states.local_date <= accessible.today_local
        ) done_days
        where done_days.local_date = (
          case
            when exists (
              select 1
              from public.device_day_states today_state
              where today_state.device_id = accessible.device_id
                and today_state.history_era = accessible.active_history_era
                and today_state.local_date = accessible.today_local
                and today_state.is_done
            ) then accessible.today_local
            else accessible.today_local - 1
          end
        ) - done_days.rn::integer
      ) as current_streak_days
    from accessible_devices accessible
  ),
  week_target_timeline as (
    select
      accessible.device_id,
      jsonb_agg(
        coalesce(
          public.resolve_board_goal_for_week(
            accessible.board_id,
            accessible.active_history_era,
            accessible.current_week_start - (offsets.week_index * 7),
            accessible.era_weekly_target
          ),
          greatest(1, least(coalesce(accessible.live_weekly_target, 1), 7))
        )
        order by offsets.week_index
      ) as visible_week_targets
    from accessible_devices accessible
    cross join generate_series(0, 20) as offsets(week_index)
    group by accessible.device_id
  )
  select
    accessible.device_id,
    coalesce(day_totals.recorded_days_total, 0) as recorded_days_total,
    coalesce(week_totals.successful_weeks_total, 0) as successful_weeks_total,
    accessible.history_era_started_at,
    coalesce(accessible.era_habit_name, accessible.device_name) as current_habit_name,
    accessible.era_daily_minimum as current_daily_minimum,
    coalesce(
      public.resolve_board_goal_for_week(
        accessible.board_id,
        accessible.active_history_era,
        accessible.current_week_start,
        accessible.era_weekly_target
      ),
      greatest(1, least(coalesce(accessible.live_weekly_target, 1), 7))
    )::integer as current_weekly_target,
    coalesce(
      accessible.era_habit_started_on_local,
      public.logical_local_date_for_timestamp(
        accessible.history_era_started_at,
        accessible.timezone,
        accessible.day_reset_time
      )
    ) as current_habit_started_on_local,
    week_target_timeline.visible_week_targets,
    accessible.era_recipe_id as current_recipe_id,
    coalesce(week_totals.goal_weeks_total, 0) as goal_weeks_total,
    coalesce(streaks.current_streak_days, 0) as current_streak_days,
    coalesce(day_totals.recorded_days_total, 0) as days_logged_total
  from accessible_devices accessible
  left join day_totals
    on day_totals.device_id = accessible.device_id
  left join week_totals
    on week_totals.device_id = accessible.device_id
  left join streaks
    on streaks.device_id = accessible.device_id
  left join week_target_timeline
    on week_target_timeline.device_id = accessible.device_id;
end;
$function$;

revoke all on function public.list_device_history_metrics_for_user() from public, anon, authenticated, service_role;
grant execute on function public.list_device_history_metrics_for_user() to public, anon, authenticated, service_role;

revoke all on function public.list_shared_board_history_metrics_for_user(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.list_shared_board_history_metrics_for_user(uuid[]) to anon, authenticated, service_role;

commit;
