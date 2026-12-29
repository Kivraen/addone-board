begin;
set local lock_timeout = '5s';

-- "Hide offensive words", for whoever receives a nudge: on, until they switch
-- it off. Friends still write what they want (20270114100000). get_nudges says
-- which messages have a listed word (community_text_allowed), and the app shows
-- those only after a tap. The phone says only who nudged. Senders aren't told.
--
-- Way back: get_nudges and claim_nudges as they were before this file. The app
-- then has no switch and shows each message as it was written.

-- Who wants to see each message as it was written.
create table public.nudge_words_shown (
  user_id uuid primary key references auth.users (id) on delete cascade
);
alter table public.nudge_words_shown enable row level security;
revoke all on table public.nudge_words_shown from public, anon, authenticated, service_role;

create function public.hide_nudge_words(p_hidden boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required.';
  end if;
  if p_hidden is null then
    raise exception 'Hidden or not?';
  end if;
  if p_hidden then
    delete from public.nudge_words_shown where user_id = auth.uid();
  else
    insert into public.nudge_words_shown (user_id) values (auth.uid()) on conflict do nothing;
  end if;
end;
$$;
revoke all on function public.hide_nudge_words(boolean) from public, anon, authenticated;
grant execute on function public.hide_nudge_words(boolean) to authenticated;

do $$
declare
  change text[];
  f regprocedure;
  body text;
begin
  foreach change slice 1 in array array[
    ['public.get_nudges()', $a$    'allowed', not exists ($a$, $b$    'hides_words', not exists (select 1 from public.nudge_words_shown shown where shown.user_id = auth.uid()),
    'allowed', not exists ($b$],
    ['public.get_nudges()', $a$'message', waiting.message,$a$, $b$'message', waiting.message, 'rude', not public.community_text_allowed(waiting.message),$b$],
    ['public.claim_nudges(uuid,jsonb,boolean,boolean,date,timestamptz)', $a$'message', waiting.message)$a$, $b$'message',
        -- Empty: the phone says only who it was.
        case when public.community_text_allowed(waiting.message) or exists (select 1 from public.nudge_words_shown shown where shown.user_id = p_user) then waiting.message else '' end)$b$]
  ] loop
    f := change[1]::regprocedure;
    body := pg_get_functiondef(f);
    if length(body) - length(replace(body, change[2], '')) <> length(change[2]) then
      raise exception '% is not the version this migration changes: %', f, change[2];
    end if;
    execute replace(body, change[2], change[3]);
  end loop;
end;
$$;

commit;
