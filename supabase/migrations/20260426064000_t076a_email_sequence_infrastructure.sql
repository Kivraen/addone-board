begin;

create table if not exists public.email_stream_configs (
  stream text primary key,
  display_name text not null,
  description text not null,
  queue_enabled boolean not null default false,
  cooldown_hours integer not null default 48 check (cooldown_hours between 0 and 336),
  rollout_started_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint email_stream_configs_stream_check check (stream in ('board_progress', 'habit_tips', 'product_news'))
);

create table if not exists public.email_sequence_definitions (
  email_kind text primary key,
  stream text not null references public.email_stream_configs(stream) on delete restrict,
  stage_key text not null,
  sequence_order integer not null,
  day_offset integer not null check (day_offset >= 0),
  priority integer not null default 100,
  brevo_template_id integer,
  queue_enabled boolean not null default false,
  send_enabled boolean not null default false,
  owner_approved_at timestamptz,
  subject_theme text not null,
  content_theme text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint email_sequence_definitions_email_kind_check check (email_kind ~ '^[a-z0-9_]+_v[0-9]+$'),
  constraint email_sequence_definitions_send_requires_template check (not send_enabled or brevo_template_id is not null),
  constraint email_sequence_definitions_send_requires_approval check (not send_enabled or owner_approved_at is not null)
);

create index if not exists email_sequence_definitions_enabled_idx
  on public.email_sequence_definitions (stream, day_offset, sequence_order)
  where queue_enabled and send_enabled;

create index if not exists email_lifecycle_state_first_habit_due_idx
  on public.email_lifecycle_state (first_habit_created_at, user_id)
  where first_habit_created_at is not null and suppressed_at is null;

drop trigger if exists email_stream_configs_set_updated_at on public.email_stream_configs;
create trigger email_stream_configs_set_updated_at
before update on public.email_stream_configs
for each row
execute function public.set_updated_at();

drop trigger if exists email_sequence_definitions_set_updated_at on public.email_sequence_definitions;
create trigger email_sequence_definitions_set_updated_at
before update on public.email_sequence_definitions
for each row
execute function public.set_updated_at();

alter table public.email_stream_configs enable row level security;
alter table public.email_sequence_definitions enable row level security;

revoke all on public.email_stream_configs from anon, authenticated;
revoke all on public.email_sequence_definitions from anon, authenticated;
grant all on public.email_stream_configs to service_role;
grant all on public.email_sequence_definitions to service_role;

insert into public.email_stream_configs (stream, display_name, description, queue_enabled, cooldown_hours, metadata)
values
  (
    'board_progress',
    'Board Progress',
    'Calendar-time and milestone emails anchored to the first completed habit setup.',
    false,
    48,
    jsonb_build_object('owner_rollout_gate', 'disabled_until_copy_and_templates_are_approved')
  ),
  (
    'habit_tips',
    'Habit Tips',
    'A per-user biweekly sequence of practical habit ideas that starts after the first habit.',
    false,
    48,
    jsonb_build_object('owner_rollout_gate', 'disabled_until_copy_and_templates_are_approved')
  ),
  (
    'product_news',
    'Product News',
    'Latest-only product and app update emails, not a per-user catch-up sequence.',
    false,
    72,
    jsonb_build_object('latest_only', true, 'owner_rollout_gate', 'disabled_until_copy_and_templates_are_approved')
  )
on conflict (stream)
do update
set
  display_name = excluded.display_name,
  description = excluded.description,
  metadata = public.email_stream_configs.metadata || excluded.metadata,
  updated_at = now();

insert into public.email_sequence_definitions (
  email_kind,
  stream,
  stage_key,
  sequence_order,
  day_offset,
  priority,
  subject_theme,
  content_theme,
  metadata
)
values
  ('board_week_1_green_v1', 'board_progress', 'week_1_green', 101, 7, 10, 'First week reached', 'Acknowledge the first green week and reinforce the minimum as the system working.', jsonb_build_object('checkpoint_week', 1, 'branch', 'green')),
  ('board_week_1_red_v1', 'board_progress', 'week_1_red', 102, 7, 10, 'First week missed', 'Normalize the first result, suggest lowering friction, and invite one tiny restart.', jsonb_build_object('checkpoint_week', 1, 'branch', 'red')),
  ('board_week_1_inactive_v1', 'board_progress', 'week_1_inactive', 103, 7, 10, 'First week restart', 'Check whether the board is connected and offer a gentle path back without pressure.', jsonb_build_object('checkpoint_week', 1, 'branch', 'inactive')),

  ('board_week_3_mostly_green_v1', 'board_progress', 'week_3_mostly_green', 301, 21, 10, 'Three-week progress', 'Celebrate consistency and encourage protecting the minimum instead of expanding too fast.', jsonb_build_object('checkpoint_week', 3, 'branch', 'mostly_green')),
  ('board_week_3_mixed_v1', 'board_progress', 'week_3_mixed', 302, 21, 10, 'Three-week mixed pattern', 'Reflect on green/red variation and suggest identifying the easiest repeatable cue.', jsonb_build_object('checkpoint_week', 3, 'branch', 'mixed')),
  ('board_week_3_struggling_active_v1', 'board_progress', 'week_3_struggling_active', 303, 21, 10, 'Three-week active struggle', 'Support users who are trying but missing minimums, with a smaller target and recovery framing.', jsonb_build_object('checkpoint_week', 3, 'branch', 'struggling_active')),
  ('board_week_3_restart_after_gap_v1', 'board_progress', 'week_3_restart_after_gap', 304, 21, 10, 'Three-week restart', 'Recognize returning after a gap and make the next seven days feel lightweight.', jsonb_build_object('checkpoint_week', 3, 'branch', 'restart_after_gap')),
  ('board_week_3_inactive_v1', 'board_progress', 'week_3_inactive', 305, 21, 10, 'Three-week inactive', 'Invite a clean restart and point to support if setup or board connection blocked use.', jsonb_build_object('checkpoint_week', 3, 'branch', 'inactive')),

  ('board_week_7_mostly_green_v1', 'board_progress', 'week_7_mostly_green', 701, 49, 10, 'Seven-week progress', 'Connect sustained green weeks to identity and system trust, without over-celebrating.', jsonb_build_object('checkpoint_week', 7, 'branch', 'mostly_green')),
  ('board_week_7_mixed_v1', 'board_progress', 'week_7_mixed', 702, 49, 10, 'Seven-week mixed pattern', 'Help users read the pattern and choose one adjustment to stabilize the habit.', jsonb_build_object('checkpoint_week', 7, 'branch', 'mixed')),
  ('board_week_7_struggling_active_v1', 'board_progress', 'week_7_struggling_active', 703, 49, 10, 'Seven-week active struggle', 'Encourage a reset of the minimum and reassure that active attempts still matter.', jsonb_build_object('checkpoint_week', 7, 'branch', 'struggling_active')),
  ('board_week_7_restart_after_gap_v1', 'board_progress', 'week_7_restart_after_gap', 704, 49, 10, 'Seven-week restart', 'Support a comeback after a gap and ask for one very concrete next action.', jsonb_build_object('checkpoint_week', 7, 'branch', 'restart_after_gap')),
  ('board_week_7_inactive_v1', 'board_progress', 'week_7_inactive', 705, 49, 10, 'Seven-week inactive', 'Offer a no-blame restart and a clear support path if the device or app is the blocker.', jsonb_build_object('checkpoint_week', 7, 'branch', 'inactive')),

  ('board_week_11_mostly_green_v1', 'board_progress', 'week_11_mostly_green', 1101, 77, 10, 'Eleven-week progress', 'The middle-stage email: reinforce durable progress and invite a thoughtful next constraint.', jsonb_build_object('checkpoint_week', 11, 'branch', 'mostly_green')),
  ('board_week_11_mixed_v1', 'board_progress', 'week_11_mixed', 1102, 77, 10, 'Eleven-week mixed pattern', 'Use the midpoint to help users adjust strategy instead of interpreting misses as failure.', jsonb_build_object('checkpoint_week', 11, 'branch', 'mixed')),
  ('board_week_11_struggling_active_v1', 'board_progress', 'week_11_struggling_active', 1103, 77, 10, 'Eleven-week active struggle', 'Nudge users toward a smaller, more repeatable version of the habit.', jsonb_build_object('checkpoint_week', 11, 'branch', 'struggling_active')),
  ('board_week_11_restart_after_gap_v1', 'board_progress', 'week_11_restart_after_gap', 1104, 77, 10, 'Eleven-week restart', 'Treat the return as the important event and suggest rebuilding the week around it.', jsonb_build_object('checkpoint_week', 11, 'branch', 'restart_after_gap')),
  ('board_week_11_inactive_v1', 'board_progress', 'week_11_inactive', 1105, 77, 10, 'Eleven-week inactive', 'Offer a clean restart and ask whether AddOne should help with setup or expectations.', jsonb_build_object('checkpoint_week', 11, 'branch', 'inactive')),

  ('board_week_17_mostly_green_v1', 'board_progress', 'week_17_mostly_green', 1701, 119, 10, 'Seventeen-week progress', 'Late-stage encouragement for active users, plus a short next-cycle expectation survey before the 21-week checkpoint.', jsonb_build_object('checkpoint_week', 17, 'branch', 'mostly_green', 'active_only', true)),
  ('board_week_17_mixed_v1', 'board_progress', 'week_17_mixed', 1702, 119, 10, 'Seventeen-week mixed pattern', 'Recognize that the user is still in the loop after 17 weeks and ask what should happen at the 21-week checkpoint.', jsonb_build_object('checkpoint_week', 17, 'branch', 'mixed', 'active_only', true)),
  ('board_week_17_struggling_active_v1', 'board_progress', 'week_17_struggling_active', 1703, 119, 10, 'Seventeen-week active struggle', 'Affirm ongoing interaction with the board, suggest making the system easier, and ask next-cycle expectations.', jsonb_build_object('checkpoint_week', 17, 'branch', 'struggling_active', 'active_only', true)),
  ('board_week_17_restart_after_gap_v1', 'board_progress', 'week_17_restart_after_gap', 1704, 119, 10, 'Seventeen-week restart', 'Recognize a late-stage comeback and ask what the next board cycle should make easier.', jsonb_build_object('checkpoint_week', 17, 'branch', 'restart_after_gap', 'active_only', true)),

  ('board_week_21_mostly_green_v1', 'board_progress', 'week_21_mostly_green', 2101, 147, 10, 'Twenty-one-week progress', 'Mark the 21+ week horizon and invite reflection on what changed because of the system.', jsonb_build_object('checkpoint_week', 21, 'branch', 'mostly_green')),
  ('board_week_21_mixed_v1', 'board_progress', 'week_21_mixed', 2102, 147, 10, 'Twenty-one-week mixed pattern', 'Recognize long-term engagement and help users simplify the pattern that still breaks.', jsonb_build_object('checkpoint_week', 21, 'branch', 'mixed')),
  ('board_week_21_struggling_active_v1', 'board_progress', 'week_21_struggling_active', 2103, 147, 10, 'Twenty-one-week active struggle', 'Affirm persistence and suggest redesigning the minimum rather than pushing harder.', jsonb_build_object('checkpoint_week', 21, 'branch', 'struggling_active')),
  ('board_week_21_restart_after_gap_v1', 'board_progress', 'week_21_restart_after_gap', 2104, 147, 10, 'Twenty-one-week restart', 'Frame the comeback as evidence that the system remains available after a break.', jsonb_build_object('checkpoint_week', 21, 'branch', 'restart_after_gap')),
  ('board_week_21_inactive_v1', 'board_progress', 'week_21_inactive', 2105, 147, 10, 'Twenty-one-week inactive', 'Close the long inactive loop with an easy restart path, support, and preference control.', jsonb_build_object('checkpoint_week', 21, 'branch', 'inactive')),

  ('habit_tip_01_minimum_floor_v1', 'habit_tips', 'tip_01_minimum_floor', 1, 14, 30, 'Minimum floor', 'Explain why the minimum should be easy enough to survive real life.', jsonb_build_object('tip_number', 1)),
  ('habit_tip_02_cues_environment_v1', 'habit_tips', 'tip_02_cues_environment', 2, 28, 30, 'Cues and environment', 'Help users attach the habit to an obvious cue and reduce setup friction.', jsonb_build_object('tip_number', 2)),
  ('habit_tip_03_restart_without_shame_v1', 'habit_tips', 'tip_03_restart_without_shame', 3, 42, 30, 'Restart without shame', 'Teach a restart pattern after a missed day or week.', jsonb_build_object('tip_number', 3)),
  ('habit_tip_04_avoid_overreach_v1', 'habit_tips', 'tip_04_avoid_overreach', 4, 56, 30, 'Avoid overreach', 'Warn against increasing the minimum too early and protect consistency.', jsonb_build_object('tip_number', 4)),
  ('habit_tip_05_red_week_recovery_v1', 'habit_tips', 'tip_05_red_week_recovery', 5, 70, 30, 'Red week recovery', 'Give a practical plan for turning a red week into the next green attempt.', jsonb_build_object('tip_number', 5)),
  ('habit_tip_06_visible_progress_v1', 'habit_tips', 'tip_06_visible_progress', 6, 84, 30, 'Visible progress', 'Use the board as environmental feedback rather than motivation alone.', jsonb_build_object('tip_number', 6)),
  ('habit_tip_07_protect_the_minimum_v1', 'habit_tips', 'tip_07_protect_the_minimum', 7, 98, 30, 'Protect the minimum', 'Help users keep a baseline version for travel, stress, and disrupted weeks.', jsonb_build_object('tip_number', 7)),
  ('habit_tip_08_make_it_easy_v1', 'habit_tips', 'tip_08_make_it_easy', 8, 112, 30, 'Make it easy', 'Ask users to remove one practical obstacle before changing the goal.', jsonb_build_object('tip_number', 8)),
  ('habit_tip_09_review_your_pattern_v1', 'habit_tips', 'tip_09_review_your_pattern', 9, 126, 30, 'Review the pattern', 'Invite a simple pattern review based on green, red, and inactive weeks.', jsonb_build_object('tip_number', 9)),
  ('habit_tip_10_next_21_weeks_v1', 'habit_tips', 'tip_10_next_21_weeks', 10, 140, 30, 'Completion review', 'Help users keep the final stretch simple; next-cycle expectations are handled by the Week 17 board email.', jsonb_build_object('tip_number', 10)),

  ('product_news_latest_v1', 'product_news', 'latest_product_news', 1, 0, 60, 'Latest AddOne update', 'Owner-approved latest-only product update; do not send older news as a catch-up sequence.', jsonb_build_object('latest_only', true))
on conflict (email_kind)
do update
set
  stream = excluded.stream,
  stage_key = excluded.stage_key,
  sequence_order = excluded.sequence_order,
  day_offset = excluded.day_offset,
  priority = excluded.priority,
  subject_theme = excluded.subject_theme,
  content_theme = excluded.content_theme,
  metadata = public.email_sequence_definitions.metadata || excluded.metadata,
  updated_at = now();

create or replace function public.email_lifecycle_activity_snapshot(
  p_user_id uuid,
  p_checkpoint_week integer,
  p_now timestamptz default now()
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  lifecycle public.email_lifecycle_state;
  target_device public.devices;
  target_board public.boards;
  resolved_history_era integer;
  local_start date;
  local_now date;
  local_end date;
  checkpoint_days integer;
  week_1_target integer;
  done_days integer := 0;
  active_days integer := 0;
  green_weeks integer := 0;
  red_weeks integer := 0;
  inactive_weeks integer := 0;
  recent_active_days integer := 0;
  prior_active_days integer := 0;
  branch text;
begin
  if p_user_id is null or p_checkpoint_week is null or p_checkpoint_week < 1 then
    return null;
  end if;

  select *
  into lifecycle
  from public.email_lifecycle_state state
  where state.user_id = p_user_id;

  if not found or lifecycle.first_habit_created_at is null or lifecycle.first_habit_device_id is null then
    return null;
  end if;

  select *
  into target_device
  from public.devices devices
  where devices.id = lifecycle.first_habit_device_id;

  if not found then
    return null;
  end if;

  if lifecycle.first_habit_board_id is not null then
    select *
    into target_board
    from public.boards boards
    where boards.id = lifecycle.first_habit_board_id;
  end if;

  resolved_history_era := coalesce(lifecycle.first_habit_history_era, target_board.active_history_era, 1);
  local_start := coalesce(
    nullif(lifecycle.metadata ->> 'habit_started_on_local', '')::date,
    public.logical_local_date_for_timestamp(
      lifecycle.first_habit_created_at,
      target_device.timezone,
      target_device.day_reset_time
    )
  );
  local_now := public.logical_local_date_for_timestamp(
    coalesce(p_now, now()),
    target_device.timezone,
    target_device.day_reset_time
  );
  checkpoint_days := p_checkpoint_week * 7;
  local_end := local_start + (checkpoint_days - 1);

  if local_start is null or local_now is null or local_now < local_end then
    return null;
  end if;

  select
    count(states.local_date) filter (where states.is_done),
    count(states.local_date)
  into done_days, active_days
  from public.device_day_states states
  where states.device_id = lifecycle.first_habit_device_id
    and states.history_era = resolved_history_era
    and states.local_date between local_start and local_end;

  done_days := coalesce(done_days, 0);
  active_days := coalesce(active_days, 0);

  if p_checkpoint_week = 1 then
    week_1_target := public.resolve_board_weekly_target_for_week(
      coalesce(lifecycle.first_habit_board_id, target_device.board_id),
      resolved_history_era,
      public.history_week_start(local_start, target_device.week_start),
      target_device.weekly_target
    );

    if active_days = 0 then
      branch := 'inactive';
    elsif done_days >= week_1_target then
      branch := 'green';
    else
      branch := 'red';
    end if;

    return jsonb_build_object(
      'checkpoint_week', p_checkpoint_week,
      'branch', branch,
      'local_start_date', local_start,
      'local_end_date', local_end,
      'active_days', active_days,
      'done_days', done_days,
      'weekly_target', week_1_target
    );
  end if;

  with weeks as (
    select
      generated.week_index,
      local_start + (generated.week_index * 7) as period_start,
      local_start + (generated.week_index * 7) + 6 as period_end
    from generate_series(0, p_checkpoint_week - 1) as generated(week_index)
  ),
  week_stats as (
    select
      weeks.week_index,
      count(states.local_date) filter (where states.is_done) as week_done_days,
      count(states.local_date) as week_active_days,
      public.resolve_board_weekly_target_for_week(
        coalesce(lifecycle.first_habit_board_id, target_device.board_id),
        resolved_history_era,
        public.history_week_start(weeks.period_start, target_device.week_start),
        target_device.weekly_target
      ) as week_target
    from weeks
    left join public.device_day_states states
      on states.device_id = lifecycle.first_habit_device_id
     and states.history_era = resolved_history_era
     and states.local_date between weeks.period_start and weeks.period_end
    group by weeks.week_index, weeks.period_start
  )
  select
    count(*) filter (where coalesce(week_active_days, 0) > 0 and coalesce(week_done_days, 0) >= week_target),
    count(*) filter (where coalesce(week_active_days, 0) > 0 and coalesce(week_done_days, 0) < week_target),
    count(*) filter (where coalesce(week_active_days, 0) = 0)
  into green_weeks, red_weeks, inactive_weeks
  from week_stats;

  select count(states.local_date)
  into recent_active_days
  from public.device_day_states states
  where states.device_id = lifecycle.first_habit_device_id
    and states.history_era = resolved_history_era
    and states.local_date between greatest(local_start, local_end - 13) and local_end;

  select count(states.local_date)
  into prior_active_days
  from public.device_day_states states
  where states.device_id = lifecycle.first_habit_device_id
    and states.history_era = resolved_history_era
    and states.local_date between local_start and least(local_end, local_end - 14);

  green_weeks := coalesce(green_weeks, 0);
  red_weeks := coalesce(red_weeks, 0);
  inactive_weeks := coalesce(inactive_weeks, 0);
  recent_active_days := coalesce(recent_active_days, 0);
  prior_active_days := coalesce(prior_active_days, 0);

  if (green_weeks + red_weeks) = 0 or recent_active_days = 0 then
    branch := 'inactive';
  elsif inactive_weeks >= greatest(1, floor(p_checkpoint_week::numeric / 4)::integer)
    and prior_active_days > 0
    and recent_active_days > 0 then
    branch := 'restart_after_gap';
  elsif green_weeks * 100 >= p_checkpoint_week * 60 then
    branch := 'mostly_green';
  elsif green_weeks > 0 and red_weeks > 0 then
    branch := 'mixed';
  else
    branch := 'struggling_active';
  end if;

  return jsonb_build_object(
    'checkpoint_week', p_checkpoint_week,
    'branch', branch,
    'local_start_date', local_start,
    'local_end_date', local_end,
    'active_days', active_days,
    'done_days', done_days,
    'green_weeks', green_weeks,
    'red_weeks', red_weeks,
    'inactive_weeks', inactive_weeks,
    'recent_active_days', recent_active_days
  );
end;
$$;

revoke all on function public.email_lifecycle_activity_snapshot(uuid, integer, timestamptz) from public;
revoke execute on function public.email_lifecycle_activity_snapshot(uuid, integer, timestamptz) from anon, authenticated;
grant execute on function public.email_lifecycle_activity_snapshot(uuid, integer, timestamptz) to service_role;

create or replace function public.enqueue_due_lifecycle_emails(
  p_now timestamptz default now(),
  p_limit integer default 100
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  normalized_now timestamptz := coalesce(p_now, now());
  normalized_limit integer := greatest(1, least(coalesce(p_limit, 100), 1000));
  lifecycle_record record;
  board_checkpoint record;
  candidate_definition public.email_sequence_definitions;
  candidate_snapshot jsonb;
  candidate_found boolean;
  candidate_kind text;
  queued_id uuid;
  candidate_dedupe_key text;
  cooldown_until timestamptz;
  available_at timestamptz;
  considered_count integer := 0;
  queued_count integer := 0;
  skipped_count integer := 0;
  results jsonb := '[]'::jsonb;
begin
  for lifecycle_record in
    select
      state.user_id,
      state.first_habit_created_at,
      preferences.board_progress_enabled,
      preferences.habit_coaching_enabled,
      preferences.product_news_enabled
    from public.email_lifecycle_state state
    join public.email_preferences preferences
      on preferences.user_id = state.user_id
    where state.first_habit_created_at is not null
      and state.suppressed_at is null
      and preferences.all_non_service_email_enabled
      and (
        preferences.board_progress_enabled
        or preferences.habit_coaching_enabled
        or preferences.product_news_enabled
      )
      and not exists (
        select 1
        from public.account_deletion_requests requests
        where requests.user_id = state.user_id
          and requests.status in ('pending', 'in_review')
      )
    order by state.first_habit_created_at
    limit normalized_limit
  loop
    considered_count := considered_count + 1;
    candidate_definition := null;
    candidate_snapshot := null;
    candidate_found := false;

    if exists (
      select 1
      from public.email_outbox pending
      where pending.user_id = lifecycle_record.user_id
        and pending.status in ('queued', 'processing')
      limit 1
    ) then
      skipped_count := skipped_count + 1;
      results := results || jsonb_build_array(jsonb_build_object(
        'user_id', lifecycle_record.user_id,
        'queued', false,
        'reason', 'pending_outbox_exists'
      ));
      continue;
    end if;

    if lifecycle_record.board_progress_enabled then
      for board_checkpoint in
        select *
        from (values
          (21, 147),
          (17, 119),
          (11, 77),
          (7, 49),
          (3, 21),
          (1, 7)
        ) as checkpoints(checkpoint_week, day_offset)
      loop
        if normalized_now >= lifecycle_record.first_habit_created_at + (board_checkpoint.day_offset || ' days')::interval then
          candidate_snapshot := public.email_lifecycle_activity_snapshot(
            lifecycle_record.user_id,
            board_checkpoint.checkpoint_week,
            normalized_now
          );

          candidate_kind := 'board_week_'
            || board_checkpoint.checkpoint_week::text
            || '_'
            || coalesce(candidate_snapshot ->> 'branch', 'inactive')
            || '_v1';

          select definitions.*
          into candidate_definition
          from public.email_sequence_definitions definitions
          join public.email_stream_configs configs
            on configs.stream = definitions.stream
          where definitions.email_kind = candidate_kind
            and definitions.queue_enabled
            and definitions.send_enabled
            and definitions.owner_approved_at is not null
            and definitions.brevo_template_id is not null
            and configs.queue_enabled
            and (
              configs.rollout_started_at is null
              or lifecycle_record.first_habit_created_at >= configs.rollout_started_at
            )
            and not exists (
              select 1
              from public.email_outbox outbox
              where outbox.dedupe_key = definitions.email_kind || ':' || lifecycle_record.user_id::text
            )
          limit 1;

          if found then
            candidate_found := true;
            exit;
          end if;
        end if;
      end loop;
    end if;

    if not candidate_found and lifecycle_record.product_news_enabled then
      select definitions.*
      into candidate_definition
      from public.email_sequence_definitions definitions
      join public.email_stream_configs configs
        on configs.stream = definitions.stream
      where definitions.stream = 'product_news'
        and definitions.queue_enabled
        and definitions.send_enabled
        and definitions.owner_approved_at is not null
        and definitions.brevo_template_id is not null
        and configs.queue_enabled
        and (
          configs.rollout_started_at is null
          or lifecycle_record.first_habit_created_at >= configs.rollout_started_at
        )
        and (
          nullif(definitions.metadata ->> 'published_at', '') is null
          or nullif(definitions.metadata ->> 'published_at', '')::timestamptz <= normalized_now
        )
        and not exists (
          select 1
          from public.email_outbox outbox
          where outbox.dedupe_key = definitions.email_kind || ':' || lifecycle_record.user_id::text
        )
      order by
        nullif(definitions.metadata ->> 'published_at', '')::timestamptz desc nulls last,
        definitions.sequence_order desc
      limit 1;

      if found then
        candidate_found := true;
        candidate_snapshot := jsonb_build_object('latest_only', true);
      end if;
    end if;

    if not candidate_found and lifecycle_record.habit_coaching_enabled then
      select definitions.*
      into candidate_definition
      from public.email_sequence_definitions definitions
      join public.email_stream_configs configs
        on configs.stream = definitions.stream
      where definitions.stream = 'habit_tips'
        and definitions.queue_enabled
        and definitions.send_enabled
        and definitions.owner_approved_at is not null
        and definitions.brevo_template_id is not null
        and configs.queue_enabled
        and (
          configs.rollout_started_at is null
          or lifecycle_record.first_habit_created_at >= configs.rollout_started_at
        )
        and normalized_now >= lifecycle_record.first_habit_created_at + (definitions.day_offset || ' days')::interval
        and not exists (
          select 1
          from public.email_outbox outbox
          where outbox.dedupe_key = definitions.email_kind || ':' || lifecycle_record.user_id::text
        )
      order by definitions.sequence_order
      limit 1;

      if found then
        candidate_found := true;
        candidate_snapshot := jsonb_build_object(
          'tip_number', candidate_definition.metadata ->> 'tip_number'
        );
      end if;
    end if;

    if not candidate_found then
      skipped_count := skipped_count + 1;
      results := results || jsonb_build_array(jsonb_build_object(
        'user_id', lifecycle_record.user_id,
        'queued', false,
        'reason', 'no_due_enabled_email'
      ));
      continue;
    end if;

    select max(coalesce(outbox.processed_at, outbox.created_at))
    into cooldown_until
    from public.email_outbox outbox
    where outbox.user_id = lifecycle_record.user_id
      and outbox.status in ('sent', 'skipped', 'suppressed')
      and outbox.email_kind <> candidate_definition.email_kind;

    if cooldown_until is not null then
      select cooldown_until + (configs.cooldown_hours || ' hours')::interval
      into cooldown_until
      from public.email_stream_configs configs
      where configs.stream = candidate_definition.stream;
    end if;

    available_at := greatest(normalized_now, coalesce(cooldown_until, normalized_now));
    candidate_dedupe_key := candidate_definition.email_kind || ':' || lifecycle_record.user_id::text;

    insert into public.email_outbox (
      user_id,
      email_kind,
      dedupe_key,
      status,
      brevo_template_id,
      payload,
      available_at
    )
    values (
      lifecycle_record.user_id,
      candidate_definition.email_kind,
      candidate_dedupe_key,
      'queued',
      candidate_definition.brevo_template_id,
      jsonb_build_object(
        'stream', candidate_definition.stream,
        'stage_key', candidate_definition.stage_key,
        'sequence_order', candidate_definition.sequence_order,
        'day_offset', candidate_definition.day_offset,
        'activity_snapshot', coalesce(candidate_snapshot, '{}'::jsonb)
      ),
      available_at
    )
    on conflict (dedupe_key) do nothing
    returning id into queued_id;

    if queued_id is null then
      skipped_count := skipped_count + 1;
      results := results || jsonb_build_array(jsonb_build_object(
        'user_id', lifecycle_record.user_id,
        'queued', false,
        'email_kind', candidate_definition.email_kind,
        'reason', 'outbox_duplicate'
      ));
    else
      queued_count := queued_count + 1;
      results := results || jsonb_build_array(jsonb_build_object(
        'user_id', lifecycle_record.user_id,
        'queued', true,
        'outbox_id', queued_id,
        'email_kind', candidate_definition.email_kind,
        'available_at', available_at,
        'stream', candidate_definition.stream
      ));
    end if;
  end loop;

  return jsonb_build_object(
    'considered', considered_count,
    'queued', queued_count,
    'skipped', skipped_count,
    'results', results
  );
end;
$$;

comment on function public.enqueue_due_lifecycle_emails(timestamptz, integer) is
  'Service-role lifecycle queue helper for approved AddOne non-service email streams. Streams and email definitions are disabled by default until owner approval.';

revoke all on function public.enqueue_due_lifecycle_emails(timestamptz, integer) from public;
revoke execute on function public.enqueue_due_lifecycle_emails(timestamptz, integer) from anon, authenticated;
grant execute on function public.enqueue_due_lifecycle_emails(timestamptz, integer) to service_role;

commit;
