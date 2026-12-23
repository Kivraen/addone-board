-- Only the end of a follow through People closes my hidden boards.
--
-- Since 20261223150000 only follows through People count as "still follows",
-- but the function also ran when a share-code follow ended. Someone I had only
-- ever followed by share code then lost my hidden board, although they had
-- followed it while it was shown and hiding a board keeps its followers.
--
-- So a share-code follow that ends changes nothing here. That needs its other
-- half: approving a share-code request turns a follow through People into a
-- share-code follow (approve_device_view_request). That is where the follow
-- through People ends, and its later removal would close nothing any more, so
-- the function runs at that moment too.
--
-- Changes no rows when applied.
--
-- Way back: run follow_ended_hides_boards from 20261223150000 and its trigger
-- from 20261222200000 again.

begin;

create or replace function public.follow_ended_hides_boards()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  person uuid;
begin
  if old.source <> 'community' or (tg_op = 'UPDATE' and new.source = 'community') then
    return null;
  end if;

  select boards.owner_user_id into person from public.boards boards where boards.id = old.board_id;

  if person is null or exists (
    select 1
    from public.board_follows follows
    join public.boards boards on boards.id = follows.board_id
    where follows.follower_user_id = old.follower_user_id
      and boards.owner_user_id = person
      and follows.source = 'community'
  ) then
    return null;
  end if;

  delete from public.board_follows follows
  using public.boards boards
  where boards.id = follows.board_id
    and boards.owner_user_id = old.follower_user_id
    and boards.visibility <> 'public'
    and follows.follower_user_id = person
    and follows.source = 'community';

  return null;
end;
$$;

revoke all on function public.follow_ended_hides_boards() from public, anon, authenticated;

drop trigger if exists follow_ended_hides_boards on public.board_follows;
create trigger follow_ended_hides_boards
after delete or update of source on public.board_follows
for each row execute function public.follow_ended_hides_boards();

commit;
