begin;

-- F2. A simple word filter for what people see of each other (App Store
-- guideline 1.2 asks for a way to filter objectionable material).
--
-- Names and handles: one with a listed word is refused, like a name that is
-- not available.
-- Habit names: they come from the board, so they are never refused. Its owner
-- keeps seeing the name; community cards say "Habit" instead, and the search
-- doesn't find it.
--
-- Only clear cases are listed, and whole words are compared, so names such as
-- Dick, Cock or Kike, places such as Scunthorpe, and mild words stay allowed.
-- Reports and blocks cover the rest. Service role maintains the list:
--   insert into public.community_blocked_words (term, kind) values ('…', 'word');
--   select * from public.community_names_to_review();   -- names it now refuses

-- The words of a text as they are compared: accents, look-alike letters, and
-- digits and signs used as letters folded as in community_name_skeleton, any
-- alphabet kept, letters drawn out ("shiiit") or spelled apart ("s h i t")
-- joined, one space around each word. Numbers are left out ("455" is no word).
create or replace function public.community_filter_words(p_text text)
returns text
language sql
immutable
set search_path = public
as $$
  select regexp_replace(
    regexp_replace(
      ' ' || coalesce(string_agg(translate(
        words.word,
        -- The letters of community_name_skeleton. Keep the two the same.
        'аеорсухіјѕԁӏһԛԝвкмнтґәөүьїёοαρνικτυεχωμβγϲϳɑɡօսհոցզ0134578@$|!i',
        'aeopcyxljsdlhqwbkmhtreoybleoapvlktuexwubycjagouhngqoleastbaslll'
      ), ' ' order by words.position), '') || ' ',
      '([^ ])\1{2,}', '\1', 'g'
    ),
    '(?<= [^ ]) (?=[^ ] )', '', 'g'
  )
  from (
    select btrim(pieces.piece, '!|@') as word, pieces.position
    from regexp_split_to_table(public.community_name_fold(p_text), '[^[:alnum:]@$|!]+') with ordinality as pieces(piece, position)
  ) words
  where words.word ~ '[[:alpha:]]';
$$;

revoke all on function public.community_filter_words(text) from public, anon, authenticated;

create table if not exists public.community_blocked_words (
  -- One word, or a few with a space between.
  term text primary key check (term = lower(btrim(term)) and char_length(term) between 3 and 40),
  -- word: the whole word, also with an s. start: any word that starts with it.
  kind text not null default 'word' check (kind in ('word', 'start')),
  -- A term that comes out empty or as one letter would match nearly everything.
  words text generated always as (public.community_filter_words(term)) stored check (char_length(words) >= 5)
);

comment on table public.community_blocked_words is
  'F2. Words that names, handles and shown habit names may not hold. Service role maintains it; no client reads it.';

alter table public.community_blocked_words enable row level security;
revoke all on table public.community_blocked_words from public, anon, authenticated;
grant select, insert, update, delete on table public.community_blocked_words to service_role;

insert into public.community_blocked_words (term, kind) values
  -- English
  ('fuck', 'start'), ('motherfuck', 'start'), ('clusterfuck', 'start'), ('f ck', 'word'), ('fck', 'word'), ('fcking', 'word'),
  ('shit', 'word'), ('shitty', 'word'), ('bullshit', 'start'), ('shithead', 'word'),
  ('cunt', 'word'), ('bitch', 'word'), ('bitches', 'word'), ('asshole', 'word'), ('arsehole', 'word'),
  ('dickhead', 'word'), ('cocksuck', 'start'), ('pussy', 'word'), ('pussies', 'word'), ('whore', 'word'), ('slut', 'word'),
  ('wanker', 'word'), ('bastard', 'word'), ('blowjob', 'word'), ('handjob', 'word'), ('cumshot', 'word'), ('dildo', 'word'),
  ('masturbat', 'start'), ('porn', 'word'), ('porno', 'word'), ('pornogra', 'start'), ('pornhub', 'word'),
  ('rape', 'word'), ('rapist', 'word'), ('pedophil', 'start'), ('paedophil', 'start'),
  ('nigger', 'start'), ('nigga', 'word'), ('faggot', 'word'), ('tranny', 'word'), ('trannies', 'word'), ('wetback', 'word'),
  ('hitler', 'word'), ('nazi', 'word'), ('white power', 'word'), ('kill yourself', 'word'), ('kys', 'word'),
  -- Spanish, Portuguese, Italian
  ('puta', 'word'), ('puto', 'word'), ('hijo de puta', 'word'), ('pendejo', 'word'), ('cabron', 'word'), ('caralho', 'word'),
  ('vaffanculo', 'word'), ('stronzo', 'word'), ('puttana', 'word'), ('cazzo', 'word'),
  -- German, French
  ('hurensohn', 'word'), ('fotze', 'word'), ('wichser', 'word'), ('arschloch', 'word'),
  ('putain', 'word'), ('salope', 'word'), ('connard', 'word'), ('encule', 'word'),
  -- Russian, Ukrainian
  ('хуй', 'word'), ('хуйня', 'word'), ('хуйло', 'word'), ('пизда', 'word'), ('пиздец', 'word'), ('пізда', 'word'),
  ('блядь', 'word'), ('блять', 'word'), ('ебать', 'word'), ('ебаный', 'word'), ('єбати', 'word'), ('сука', 'word'),
  ('пидор', 'word'), ('пидорас', 'word'), ('підор', 'word'), ('курва', 'word')
on conflict (term) do nothing;

-- Whether other people may see this text.
create or replace function public.community_text_allowed(p_text text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- Worked out once, not again for every listed word.
  with given as materialized (select public.community_filter_words(p_text) as words)
  select not exists (
    select 1
    from given
    cross join public.community_blocked_words blocked
    where position(rtrim(blocked.words) || case blocked.kind when 'word' then ' ' else '' end in given.words) > 0
       or (blocked.kind = 'word' and position(rtrim(blocked.words) || 's ' in given.words) > 0)
  );
$$;

revoke all on function public.community_text_allowed(text) from public, anon, authenticated;

-- The habit name as other people see it.
create or replace function public.community_shown_habit(p_habit_name text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case when p_habit_name is null or public.community_text_allowed(p_habit_name) then p_habit_name else 'Habit' end;
$$;

revoke all on function public.community_shown_habit(text) from public, anon, authenticated;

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

-- Names and handles: display names, handles, following and the question.
select pg_temp.change_function(
  'public.community_name_allowed(text)',
  'select not exists (',
  'select public.community_text_allowed(p_text) and not exists ('
);

-- Every community card takes its habit name from here.
select pg_temp.change_function(
  'public.community_board_card_rows(uuid[])',
  'coalesce(eras.habit_name, carrier.name),',
  'public.community_shown_habit(coalesce(eras.habit_name, carrier.name)),'
);

select pg_temp.change_function(
  'public.search_community_boards(text)',
  'or public.community_name_fold(eras.habit_name) like pattern',
  'or (public.community_name_fold(eras.habit_name) like pattern and public.community_text_allowed(eras.habit_name))'
);

-- People others can see whose name or handle is no longer allowed: from before
-- this file, or before a word was added.
create or replace function public.community_names_to_review()
returns table (user_id uuid, display_name text, handle text)
language sql
stable
security definer
set search_path = public
as $$
  select profiles.user_id, profiles.display_name, profiles.username
  from public.profiles profiles
  where (
      profiles.community_joined_at is not null
      or exists (select 1 from public.board_follows follows where follows.follower_user_id = profiles.user_id and follows.source = 'community')
    )
    and not (public.community_name_allowed(profiles.display_name) and public.community_name_allowed(profiles.username));
$$;

revoke all on function public.community_names_to_review() from public, anon, authenticated;
grant execute on function public.community_names_to_review() to service_role;

commit;
