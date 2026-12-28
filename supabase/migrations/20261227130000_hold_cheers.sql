begin;

-- Nobody sends a cheer for now. It plays the sender's board on the other one,
-- and that looks like a check-in. The migration that brings the new cheer
-- grants this again and puts it back on the list.
--
-- App 2.3.0 gets no button for it either: `send-notifications` leaves out what
-- the app needs. This also covers messages that are on a phone already.

revoke execute on function public.send_cheers(uuid[]) from authenticated;

-- Off the list, so that closing and opening People doesn't grant it.
do $$
declare
  body text := pg_get_functiondef('public.community_switch_functions()'::regprocedure);
  entry constant text := $name$, 'send_cheers'$name$;
begin
  if (length(body) - length(replace(body, entry, ''))) / length(entry) <> 1 then
    raise exception 'community_switch_functions is not the version this migration changes.';
  end if;
  execute replace(body, entry, '');
end;
$$;

commit;
