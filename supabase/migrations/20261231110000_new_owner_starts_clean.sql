begin;

-- A board that gets a new owner brings no commands along.
--
-- An owner can read the commands of their board, and those stay for seven days:
-- the boards of the friends of the owner before, their drawings, the names of
-- their habits. The claim already cancels what was still waiting; now the rest
-- goes, too. What the new owner sent themselves stays, for example a drawing,
-- when somebody takes their own board back.
--
-- Way back: drop the trigger and the function.

create or replace function public.new_owner_starts_clean()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.device_commands commands
  where commands.device_id = new.device_id
    and commands.requested_by_user_id is distinct from new.user_id
    -- Not what the same claim sends.
    and commands.requested_at < now();
  return null;
end;
$$;
revoke all on function public.new_owner_starts_clean() from public, anon, authenticated;

drop trigger if exists new_owner_starts_clean on public.device_memberships;
create trigger new_owner_starts_clean
after insert on public.device_memberships
for each row when (new.role = 'owner' and new.status = 'approved')
execute function public.new_owner_starts_clean();

drop trigger if exists owner_again_starts_clean on public.device_memberships;
create trigger owner_again_starts_clean
after update on public.device_memberships
for each row when (
  new.role = 'owner' and new.status = 'approved'
  and (old.role is distinct from new.role or old.status is distinct from new.status)
)
execute function public.new_owner_starts_clean();

-- Boards that changed hands in the last seven days.
delete from public.device_commands commands
using public.device_memberships owners
where owners.device_id = commands.device_id
  and owners.role = 'owner'
  and owners.status = 'approved'
  and commands.requested_by_user_id is distinct from owners.user_id
  and exists (
    select 1 from public.device_memberships before
    where before.device_id = commands.device_id
      and before.role = 'owner'
      and before.status <> 'approved'
      and before.user_id <> owners.user_id
  )
  and commands.requested_at < (
    select devices.carries_board_since from public.devices devices where devices.id = commands.device_id
  );

commit;
