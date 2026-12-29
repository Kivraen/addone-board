begin;
set local lock_timeout = '5s';

-- A nudge is a private message between two people who follow each other: they
-- write what they want, links too. The person nudged can report it or block.
-- Its length and the characters that can't be seen are as before. Names and
-- habits, which others see, keep their filter (20261222201000).
--
-- The filter as it was: update public.notification_settings set nudge_filter = true;

alter table public.notification_settings add column nudge_filter boolean not null default false;

do $$
declare
  f constant regprocedure := 'public.send_nudge(uuid,text,date)';
  change text[];
  body text := pg_get_functiondef(f);
begin
  foreach change slice 1 in array array[
    [$a$  if said ~* '($a$, $b$  if (select settings.nudge_filter from public.notification_settings settings) and (said ~* '($b$],
    [$a$ or not public.community_text_allowed(said) then$a$, $b$ or not public.community_text_allowed(said)) then$b$]
  ] loop
    if length(body) - length(replace(body, change[1], '')) <> length(change[1]) then
      raise exception '% is not the version this migration changes: %', f, change[1];
    end if;
    body := replace(body, change[1], change[2]);
  end loop;
  execute body;
end;
$$;

commit;
