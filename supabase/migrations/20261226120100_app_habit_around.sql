begin;

-- What else changes with habits in the app (20261226120000_app_habit.sql):
-- where they count and where they don't.

create or replace function pg_temp.change_passage(p_function regprocedure, p_old text, p_new text, p_times integer default 1)
returns void
language plpgsql
as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) / length(p_old) <> p_times then
    raise exception '% is not the version this migration changes.', p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

-- ---------------------------------------------------------------------------
-- Everyone lists boards people built. A habit in the app is found by its
-- owner's name, their page or a link, and can be followed like any other.
-- ---------------------------------------------------------------------------

select pg_temp.change_passage(
  'public.list_community_boards(timestamptz, uuid)',
  $old$         and owners.user_id = boards.owner_user_id
        where devices.board_id = boards.id
$old$,
  $new$         and owners.user_id = boards.owner_user_id
        where devices.board_id = boards.id
          and not devices.in_app
$new$,
  2
);

-- Seen by others as it is today, also when its owner has not opened the app
-- for a while: a real board reports every night, an app habit has nobody to.
select pg_temp.change_passage(
  'public.community_board_card_rows(uuid[])',
  $old$  ) snapshot on true
$old$,
  $new$  ) snapshot on true
  left join lateral (
    select drawing.board_days, drawing.current_week_start, drawing.today_row, drawing.day_log
    from public.app_habit_drawing(carrier.id) drawing
    where carrier.in_app
  ) app_habit on true
$new$
);
select pg_temp.change_passage(
  'public.community_board_card_rows(uuid[])',
  $old$    snapshot.board_days,
    snapshot.current_week_start,
    snapshot.today_row,
    boards.last_activity_at,$old$,
  $new$    coalesce(app_habit.board_days, snapshot.board_days),
    coalesce(app_habit.current_week_start, snapshot.current_week_start),
    coalesce(app_habit.today_row, snapshot.today_row),
    boards.last_activity_at,$new$
);
select pg_temp.change_passage(
  'public.community_board_card_rows(uuid[])',
  $old$    snapshot.day_log,
$old$,
  $new$    coalesce(app_habit.day_log, snapshot.day_log),
$new$
);
-- "Show your board to everyone?" is asked once someone has a board.
select pg_temp.change_passage(
  'public.get_my_board_choice()',
  $old$      from public.community_owner_boards(me, array['private', 'by_request', 'public']::public.board_visibility[])
    ),$old$,
  $new$      from public.community_owner_boards(me, array['private', 'by_request', 'public']::public.board_visibility[]) owned(board_id)
      where not exists (select 1 from public.devices devices where devices.board_id = owned.board_id and devices.in_app)
    ),$new$
);
select pg_temp.change_passage(
  'public.get_my_board_choice()',
  $old$      from public.boards boards
      where boards.owner_user_id = me
$old$,
  $new$      from public.boards boards
      where boards.owner_user_id = me
        and not exists (select 1 from public.devices devices where devices.board_id = boards.id and devices.in_app)
$new$
);

-- The answer "show" is for boards. A habit in the app next to them stays as it
-- is; "keep hidden" hides everything.
select pg_temp.change_passage(
  'public.set_my_boards_shown(boolean, text)',
  $old$      and (boards.visibility = 'public') is distinct from p_shown
$old$,
  $new$      and (boards.visibility = 'public') is distinct from p_shown
      and not (p_shown and exists (select 1 from public.devices devices where devices.board_id = boards.id and devices.in_app))
$new$
);

-- The habit's own "show", in its settings. It says nothing about boards, so
-- People still asks about the first one.
create function public.show_app_habit(p_device_id uuid, p_display_name text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  profile_row public.profiles;
  answer jsonb;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  if not public.is_device_owner(p_device_id)
    or not exists (select 1 from public.devices devices where devices.id = p_device_id and devices.in_app)
  then
    raise exception 'Only the owner can show this habit.';
  end if;

  select * into profile_row from public.profiles profiles where profiles.user_id = me;

  if profile_row.community_status = 'suspended' then
    return jsonb_build_object('status', 'unavailable');
  end if;

  -- The person's page, as in set_my_boards_shown.
  if profile_row.community_joined_at is null then
    answer := public.community_apply_profile(
      me,
      case
        when public.community_handle_problem(me, profile_row.username) is null then profile_row.username
        else 'a' || left(replace(gen_random_uuid()::text, '-', ''), 12)
      end,
      p_display_name,
      true
    );
    if answer ->> 'status' <> 'ok' then
      return answer;
    end if;
  end if;

  perform public.set_board_visibility(p_device_id, 'public');
  return jsonb_build_object('status', 'ok');
end;
$$;

-- Callable only while the community is on, like every function that shows something.
revoke all on function public.show_app_habit(uuid, text) from public, anon, authenticated;
select pg_temp.change_passage(
  'public.community_switch_functions()',
  $old$    'set_my_boards_shown',
$old$,
  $new$    'set_my_boards_shown',
    'show_app_habit',
$new$
);
select public.apply_community_switch();

-- A habit in the app takes no place among the boards of an account.
select pg_temp.change_passage(
  'public.redeem_device_claim_internal(boolean, text, text, text, bigint, text, text, text, text, text, text)',
  $old$        and memberships.role = 'owner'
        and memberships.status = 'approved'
    ) >= settings.max_owned_devices_per_account then$old$,
  $new$        and memberships.role = 'owner'
        and memberships.status = 'approved'
        and not exists (select 1 from public.devices devices where devices.id = memberships.device_id and devices.in_app)
    ) >= settings.max_owned_devices_per_account then$new$
);

-- ---------------------------------------------------------------------------
-- The boards of friends light up for a habit done in the app too. The part of
-- queue_friend_celebration_from_device after the board has proven itself
-- becomes a function of its own, which both use.
-- ---------------------------------------------------------------------------

do $$
declare
  body text := pg_get_functiondef(
    'public.queue_friend_celebration_from_device(text, text, date, date, integer, integer, jsonb, text, jsonb, text, jsonb, jsonb, jsonb)'::regprocedure
  );
  old_head constant text := 'public.queue_friend_celebration_from_device(p_hardware_uid text, p_device_auth_token text, ';
  new_head constant text := 'public.queue_friend_celebration(p_source public.devices, ';
  old_proof constant text := 'authenticated_device := public.authenticate_device(p_hardware_uid, p_device_auth_token);';
  new_proof constant text := 'authenticated_device := p_source;';
begin
  if (length(body) - length(replace(body, old_head, ''))) / length(old_head) <> 1
    or (length(body) - length(replace(body, old_proof, ''))) / length(old_proof) <> 1
  then
    raise exception 'queue_friend_celebration_from_device is not the version this migration changes.';
  end if;
  execute replace(replace(body, old_head, new_head), old_proof, new_proof);
end;
$$;

revoke all on function public.queue_friend_celebration(public.devices, date, date, integer, integer, jsonb, text, jsonb, text, jsonb, jsonb, jsonb)
  from public, anon, authenticated;

create or replace function public.queue_friend_celebration_from_device(
  p_hardware_uid text,
  p_device_auth_token text,
  p_source_local_date date,
  p_current_week_start date,
  p_today_row integer,
  p_weekly_target integer,
  p_board_days jsonb,
  p_palette_preset text,
  p_palette_custom jsonb default '{}'::jsonb,
  p_emitted_at text default null,
  p_week_targets jsonb default null,
  p_recipe jsonb default null,
  p_day_log jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  return public.queue_friend_celebration(
    public.authenticate_device(p_hardware_uid, p_device_auth_token),
    p_source_local_date, p_current_week_start, p_today_row, p_weekly_target, p_board_days, p_palette_preset,
    p_palette_custom, p_emitted_at, p_week_targets, p_recipe, p_day_log
  );
end;
$$;

create function public.flash_followers_of_app_habit(p_device_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  habit public.devices;
  drawing record;
begin
  -- Nobody follows most habits.
  if not exists (
    select 1 from public.device_memberships viewers
    where viewers.device_id = p_device_id and viewers.role = 'viewer' and viewers.status = 'approved' and viewers.celebration_enabled
  ) then
    return;
  end if;

  select * into habit from public.devices devices where devices.id = p_device_id;
  select * into drawing from public.app_habit_drawing(p_device_id);
  perform public.queue_friend_celebration(
    habit, drawing.current_week_start + drawing.today_row, drawing.current_week_start, drawing.today_row, habit.weekly_target,
    drawing.board_days, habit.palette_preset, habit.palette_custom, null, drawing.week_targets, drawing.recipe, drawing.day_log
  );
end;
$$;

revoke all on function public.flash_followers_of_app_habit(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Room in the database, and the numbers in the status mail
-- ---------------------------------------------------------------------------

-- Every press on the screen leaves a command. The limits look back one day.
create or replace function public.purge_aged_device_commands()
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.device_commands
  where requested_at < now() - interval '7 days'
    and status in ('delivered', 'applied', 'failed', 'cancelled');

  delete from public.device_commands commands
  using public.devices devices
  where devices.id = commands.device_id
    and devices.in_app
    and commands.requested_at < now() - interval '2 days';
end;
$$;

select pg_temp.change_passage(
  'public.ops_status(timestamptz)',
  $old$    where not exists (select 1 from public.ops_ignored_users as ours where ours.user_id = memberships.user_id)
    group by devices.id$old$,
  $new$    where not exists (select 1 from public.ops_ignored_users as ours where ours.user_id = memberships.user_id)
      and not devices.in_app
    group by devices.id$new$
);
select pg_temp.change_passage(
  'public.ops_status(timestamptz)',
  $old$    'seen_2d', (select count(*) from public.devices where last_seen_at > now() - interval '2 days'),
    'seen_3h', (select count(*) from public.devices where last_seen_at > now() - interval '3 hours'),$old$,
  $new$    'seen_2d', (select count(*) from public.devices where last_seen_at > now() - interval '2 days' and not in_app),
    'seen_3h', (select count(*) from public.devices where last_seen_at > now() - interval '3 hours' and not in_app),
    'app_habits', (select count(*) from public.devices where in_app),
    'app_habits_used_7d', (select count(*) from public.devices where in_app and last_snapshot_at > now() - interval '7 days'),
    'app_habits_room', (select greatest(0, settings.max_habits - (select count(*) from public.devices where in_app)) from public.app_habit_settings as settings),$new$
);

commit;
