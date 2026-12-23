-- People: is this the account's first board ever? (Pre-launch review, B2.)
--
-- The app shows a new person's first board without asking. An owner from
-- before who reset their only board and added it again looked like a new
-- person. get_my_board_choice is as in 20261222200000, with first_board: the
-- account's only board, removed ones counted, and added in the last day.

CREATE OR REPLACE FUNCTION public.get_my_board_choice()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  me uuid := auth.uid();
  my_name text;
  needs_name boolean;
begin
  if me is null then
    raise exception 'Authentication required.';
  end if;

  -- Also asked when the name they have isn't one that can be shown.
  select btrim(profiles.display_name) into my_name from public.profiles profiles where profiles.user_id = me;
  begin
    needs_name := coalesce(my_name, '') in ('', 'AddOne User') or public.community_clean_display_name(my_name) is null;
  exception when sqlstate '22023' then
    needs_name := true;
  end;

  return jsonb_build_object(
    'answered', exists (select 1 from public.board_choices choices where choices.user_id = me),
    'shown', coalesce((select choices.shown from public.board_choices choices where choices.user_id = me), false),
    'boards', (
      select count(*)
      from public.community_owner_boards(me, array['private', 'by_request', 'public']::public.board_visibility[])
    ),
    'needs_name', needs_name,
    'first_board', (
      select count(*) = 1 and min(boards.created_at) > now() - interval '1 day'
      from public.boards boards
      where boards.owner_user_id = me
    )
  );
end;
$function$;
