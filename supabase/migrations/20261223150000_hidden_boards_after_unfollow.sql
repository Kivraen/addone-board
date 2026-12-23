-- When my follow of someone ends, my hidden boards leave their list again.
--
-- follow_ended_hides_boards (20261222200000) left them there in two cases:
-- - I still followed another board of theirs by share code. That kind of
--   follow never opens my hidden boards, so it must not keep them open.
-- - My board was still on 'by_request'. Only 'private' was cleaned up, and
--   the app shows both as hidden.
--
-- Follows by share code stay as they are, and so does every follow of a shown
-- board. Rows left behind earlier are not touched: they look the same as the
-- followers a board keeps when it is hidden.
--
-- Way back: run follow_ended_hides_boards from 20261222200000 again.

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

commit;
