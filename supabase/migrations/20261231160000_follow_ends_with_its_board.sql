begin;

-- Better to stop and be run again than to hold up the app.
set local lock_timeout = '5s';

-- Who follows only one board of a person (20261231150000) loses that follow
-- when the board's row is deleted, for example when its owner moves a habit onto
-- it. With the last follow through People the owner no longer sees the other's
-- hidden boards (follow_ended_hides_boards), but that looks the owner up in the
-- row that is gone. So the follows end first, while the row is still there.
--
-- Also: unfollowing a person and removing a follower wait for the devices of
-- both people and for a choice that is being made at that moment, as following
-- does. A board that arrives in the same second no longer stays followed.
--
-- Changes no rows when applied.
--
-- Way back: drop trigger board_ends_its_follows on public.boards, then
-- drop function public.board_ends_its_follows(), and run unfollow_person and
-- remove_follower from 20261215104000 again.

create function public.board_ends_its_follows()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from public.board_follows follows where follows.board_id = old.id;
  return old;
end;
$$;

revoke all on function public.board_ends_its_follows() from public, anon, authenticated;

create trigger board_ends_its_follows
before delete on public.boards
for each row execute function public.board_ends_its_follows();

do $$
declare
  change text[];
  body text;
begin
  foreach change slice 1 in array array[
    ['public.unfollow_person(uuid)', 'array[p_owner_user_id]', 'p_owner_user_id'],
    ['public.remove_follower(uuid)', 'array[auth.uid()]', 'p_follower_user_id']
  ] loop
    body := pg_get_functiondef(change[1]::regprocedure);
    if (length(body) - length(replace(body, format('community_devices_of_owners(%s));', change[2]), '')))
      <> length(format('community_devices_of_owners(%s));', change[2]))
    then
      raise exception '% is not the version this migration changes.', change[1];
    end if;
    -- Both of them, always in the same order.
    execute replace(
      body,
      format('community_devices_of_owners(%s));', change[2]),
      format(
        E'community_devices_of_owners(array[auth.uid(), %1$s]));\n  perform public.community_hold_choice(least(auth.uid(), %1$s));\n  perform public.community_hold_choice(greatest(auth.uid(), %1$s));',
        change[3]
      )
    );
  end loop;
end;
$$;

commit;
