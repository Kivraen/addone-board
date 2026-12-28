-- "New followers" is on from the start, for everyone who allows notifications
-- (the maintainer, 2026-12-27). Who has saved choices keeps them: a saved "off" can be
-- meant, the table can't tell.
alter table public.notification_choices alter column followers set default true;

do $$
declare
  change text[];
  body text;
begin
  foreach change slice 1 in array array[
    ['public.get_notification_choices()', 'coalesce(choices.followers, false)', 'coalesce(choices.followers, true)'],
    ['public.claim_notifications(timestamptz)', 'coalesce(bool_and(choices.followers), false)', 'coalesce(bool_and(choices.followers), true)']
  ] loop
    body := pg_get_functiondef(change[1]::regprocedure);
    if (length(body) - length(replace(body, change[2], ''))) <> length(change[2]) then
      raise exception '% is not the version this migration changes.', change[1];
    end if;
    execute replace(body, change[2], change[3]);
  end loop;
end;
$$;
