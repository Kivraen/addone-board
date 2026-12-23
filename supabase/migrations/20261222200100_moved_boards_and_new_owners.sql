begin;

-- Three faults from the pre-launch review (D1 to D3). After 20261222200000,
-- because it changes the board card as that file leaves it.
--
-- D1 Moving a shown habit onto a hidden board showed the hidden board's days
--    under the shown habit until the board had taken over the habit.
-- D2 Someone who followed a board and later owned that same board could not
--    use it: their row stayed marked as a follower's.
-- D3 A request key found a command of any board, also someone else's.

-- Changes one passage of a function and keeps the rest, its signature and its
-- grants. Fails when the passage is not there exactly once.
create or replace function pg_temp.change_function(p_function regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  body text := pg_get_functiondef(p_function);
begin
  if (length(body) - length(replace(body, p_old, ''))) / length(p_old) <> 1 then
    raise exception '% is not the version this migration changes.', p_function;
  end if;
  execute replace(body, p_old, p_new);
end;
$$;

-- ---------------------------------------------------------------------------
-- D1
-- ---------------------------------------------------------------------------

alter table public.devices add column if not exists carries_board_since timestamptz;

comment on column public.devices.carries_board_since is
  'When this device got the board it carries. Its snapshots from before belong to another board. Null: since before 20261222200100.';

create or replace function public.device_got_a_board()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.carries_board_since := now();
  return new;
end;
$$;

revoke all on function public.device_got_a_board() from public, anon, authenticated;

drop trigger if exists device_got_a_board on public.devices;
create trigger device_got_a_board
before update of board_id on public.devices
for each row
when (new.board_id is distinct from old.board_id)
execute function public.device_got_a_board();

-- A snapshot counts when the device carried this board, and after a restore
-- only once the board has taken it over: it then reports a higher revision
-- than the restore carried.
select pg_temp.change_function(
  'public.community_board_card_rows(uuid[])',
  $old$          >= coalesce(greatest(carrier.last_factory_reset_at, boards.history_era_started_at), '-infinity'::timestamptz)
$old$,
  $new$          >= coalesce(greatest(carrier.last_factory_reset_at, boards.history_era_started_at, carrier.carries_board_since), '-infinity'::timestamptz)
      and carrier.recovery_state is distinct from 'recovering'
      and snapshots.revision > coalesce((
        select (restores.payload ->> 'source_snapshot_revision')::bigint
        from public.device_commands restores
        where restores.device_id = carrier.id
          and restores.kind = 'restore_board_backup'
          -- One that will never be applied leaves the board 'recovering', and
          -- must not hide it for good once the owner chose otherwise.
          and restores.status not in ('failed', 'cancelled')
          and restores.requested_at >= coalesce(greatest(carrier.last_factory_reset_at, carrier.carries_board_since), '-infinity'::timestamptz)
        order by restores.requested_at desc
        limit 1
      ), -1)
$new$
);

-- ---------------------------------------------------------------------------
-- D2
-- ---------------------------------------------------------------------------

create or replace function public.owner_is_not_a_follower()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.via_community := false;
  return new;
end;
$$;

revoke all on function public.owner_is_not_a_follower() from public, anon, authenticated;

drop trigger if exists owner_is_not_a_follower on public.device_memberships;
create trigger owner_is_not_a_follower
before insert or update on public.device_memberships
for each row
when (new.role = 'owner' and new.via_community)
execute function public.owner_is_not_a_follower();

update public.device_memberships memberships
set via_community = false
where memberships.role = 'owner'
  and memberships.via_community;

-- ---------------------------------------------------------------------------
-- D3
-- ---------------------------------------------------------------------------

select pg_temp.change_function(
  'public.queue_device_command(uuid, public.device_command_kind, jsonb, text)',
  'where commands.request_key = p_request_key;',
  'where commands.request_key = p_request_key
      and commands.device_id = p_device_id;'
);

commit;
