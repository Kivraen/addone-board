begin;

update public.email_stream_configs
set
  description = 'Board Progress emails anchored to the first completed full board week after first setup; history resets do not restart the account-level sequence.',
  metadata = metadata || jsonb_build_object(
    'trigger_model', 'completed_scorable_board_weeks_account_level',
    'resets_restart_sequence', false
  ),
  updated_at = now()
where stream = 'board_progress';

update public.email_sequence_definitions
set
  metadata = metadata || jsonb_build_object(
    'trigger_model', 'completed_scorable_board_weeks_account_level',
    'resets_restart_sequence', false
  ),
  updated_at = now()
where stream = 'board_progress';

comment on column public.email_sequence_definitions.day_offset is
  'For habit_tips this is the day offset from first habit. For board_progress this is a legacy approximate only; actual board-progress eligibility is based on metadata.checkpoint_week completed full board weeks.';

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
  local_habit_start date;
  setup_week_start date;
  first_scorable_week_start date;
  local_now date;
  local_end date;
  checkpoint_days integer;
  completed_week_count integer := 0;
  week_1_history_era integer;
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

  local_habit_start := coalesce(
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

  if local_habit_start is null or local_now is null then
    return null;
  end if;

  setup_week_start := public.history_week_start(local_habit_start, target_device.week_start);
  first_scorable_week_start := case
    when local_habit_start = setup_week_start then setup_week_start
    else setup_week_start + 7
  end;

  completed_week_count := greatest(
    0,
    floor(((local_now - first_scorable_week_start)::numeric) / 7)::integer
  );

  if completed_week_count < p_checkpoint_week then
    return null;
  end if;

  checkpoint_days := p_checkpoint_week * 7;
  local_end := first_scorable_week_start + (checkpoint_days - 1);

  with daily as (
    select
      states.local_date,
      bool_or(states.is_done) as is_done,
      max(states.history_era) as history_era
    from public.device_day_states states
    where states.device_id = lifecycle.first_habit_device_id
      and states.local_date between first_scorable_week_start and local_end
    group by states.local_date
  )
  select
    count(daily.local_date) filter (where daily.is_done),
    count(daily.local_date)
  into done_days, active_days
  from daily;

  done_days := coalesce(done_days, 0);
  active_days := coalesce(active_days, 0);

  if p_checkpoint_week = 1 then
    select max(states.history_era)
    into week_1_history_era
    from public.device_day_states states
    where states.device_id = lifecycle.first_habit_device_id
      and states.local_date between first_scorable_week_start and local_end;

    week_1_target := public.resolve_board_weekly_target_for_week(
      coalesce(lifecycle.first_habit_board_id, target_device.board_id),
      coalesce(week_1_history_era, lifecycle.first_habit_history_era, target_board.active_history_era, 1),
      public.history_week_start(first_scorable_week_start, target_device.week_start),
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
      'trigger_model', 'completed_scorable_board_weeks_account_level',
      'resets_restart_sequence', false,
      'completed_week_count', completed_week_count,
      'local_habit_start_date', local_habit_start,
      'partial_setup_week_start_date', setup_week_start,
      'first_scorable_week_start_date', first_scorable_week_start,
      'local_start_date', first_scorable_week_start,
      'local_end_date', local_end,
      'active_days', active_days,
      'done_days', done_days,
      'weekly_target', week_1_target
    );
  end if;

  with weeks as (
    select
      generated.week_index,
      first_scorable_week_start + (generated.week_index * 7) as period_start,
      first_scorable_week_start + (generated.week_index * 7) + 6 as period_end
    from generate_series(0, p_checkpoint_week - 1) as generated(week_index)
  ),
  daily as (
    select
      states.local_date,
      bool_or(states.is_done) as is_done,
      max(states.history_era) as history_era
    from public.device_day_states states
    where states.device_id = lifecycle.first_habit_device_id
      and states.local_date between first_scorable_week_start and local_end
    group by states.local_date
  ),
  week_stats as (
    select
      weeks.week_index,
      weeks.period_start,
      weeks.period_end,
      count(daily.local_date) filter (where daily.is_done) as week_done_days,
      count(daily.local_date) as week_active_days,
      coalesce(max(daily.history_era), lifecycle.first_habit_history_era, target_board.active_history_era, 1) as week_history_era
    from weeks
    left join daily
      on daily.local_date between weeks.period_start and weeks.period_end
    group by weeks.week_index, weeks.period_start, weeks.period_end
  ),
  scored_week_stats as (
    select
      week_stats.*,
      public.resolve_board_weekly_target_for_week(
        coalesce(lifecycle.first_habit_board_id, target_device.board_id),
        week_stats.week_history_era,
        public.history_week_start(week_stats.period_start, target_device.week_start),
        target_device.weekly_target
      ) as week_target
    from week_stats
  )
  select
    count(*) filter (where coalesce(week_active_days, 0) > 0 and coalesce(week_done_days, 0) >= week_target),
    count(*) filter (where coalesce(week_active_days, 0) > 0 and coalesce(week_done_days, 0) < week_target),
    count(*) filter (where coalesce(week_active_days, 0) = 0)
  into green_weeks, red_weeks, inactive_weeks
  from scored_week_stats;

  with daily as (
    select states.local_date
    from public.device_day_states states
    where states.device_id = lifecycle.first_habit_device_id
      and states.local_date between first_scorable_week_start and local_end
    group by states.local_date
  )
  select count(daily.local_date)
  into recent_active_days
  from daily
  where daily.local_date between greatest(first_scorable_week_start, local_end - 13) and local_end;

  with daily as (
    select states.local_date
    from public.device_day_states states
    where states.device_id = lifecycle.first_habit_device_id
      and states.local_date between first_scorable_week_start and local_end
    group by states.local_date
  )
  select count(daily.local_date)
  into prior_active_days
  from daily
  where daily.local_date between first_scorable_week_start and least(local_end, local_end - 14);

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
    'trigger_model', 'completed_scorable_board_weeks_account_level',
    'resets_restart_sequence', false,
    'completed_week_count', completed_week_count,
    'local_habit_start_date', local_habit_start,
    'partial_setup_week_start_date', setup_week_start,
    'first_scorable_week_start_date', first_scorable_week_start,
    'local_start_date', first_scorable_week_start,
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
          (21),
          (17),
          (11),
          (7),
          (3),
          (1)
        ) as checkpoints(checkpoint_week)
      loop
        candidate_snapshot := public.email_lifecycle_activity_snapshot(
          lifecycle_record.user_id,
          board_checkpoint.checkpoint_week,
          normalized_now
        );

        if candidate_snapshot is null then
          continue;
        end if;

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
  'Service-role lifecycle queue helper for approved AddOne non-service email streams. Board progress is account-level and based on completed full board weeks; streams and email definitions are disabled by default until owner approval.';

revoke all on function public.enqueue_due_lifecycle_emails(timestamptz, integer) from public;
revoke execute on function public.enqueue_due_lifecycle_emails(timestamptz, integer) from anon, authenticated;
grant execute on function public.enqueue_due_lifecycle_emails(timestamptz, integer) to service_role;

commit;
