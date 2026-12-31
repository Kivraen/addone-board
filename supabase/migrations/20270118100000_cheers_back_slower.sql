-- One of the five cheers comes back every five minutes instead of every minute (the maintainer, 2026-12-30).
--
-- Apps before this one count a minute themselves, and don't say how they count. For them it stays a minute: with
-- five here, their squares would be back and the cheer wouldn't be counted. An app that knows the new pace learns it
-- from get_cheers (back_every, in seconds) and says it with each cheer (p_back_every).
--
-- Another pace, without a new app: update public.notification_settings set cheer_back_every = '1 minute';
-- Apps follow within five minutes. cheers.back_every is the pace that a row's full_at was counted with; the next
-- cheer counts what is still missing on with its own.

begin;

alter table public.notification_settings add column if not exists cheer_back_every interval not null default '5 minutes'
  constraint notification_settings_cheer_back_every_check check (cheer_back_every between interval '1 minute' and interval '1 hour');
alter table public.cheers add column if not exists back_every interval not null default '1 minute'
  constraint cheers_back_every_check check (back_every between interval '1 minute' and interval '1 hour');

/** How many of the five are missing now, with parts: 2.5 is two and a half. */
create or replace function public.cheers_missing(p_full_at timestamptz, p_back_every interval)
returns double precision
language sql
stable
set search_path = ''
as $$
  select greatest(0, coalesce(extract(epoch from p_full_at - now()), 0))::double precision / extract(epoch from p_back_every)::double precision;
$$;

/** How many can be given now. Fifteen seconds generous, as before: the app counts from the tap, the server from the arrival. */
create or replace function public.cheers_left(p_full_at timestamptz, p_back_every interval)
returns integer
language sql
stable
set search_path = ''
as $$
  select greatest(0, 5 - ceil(public.cheers_missing(p_full_at - interval '15 seconds', p_back_every)))::integer;
$$;

revoke all on function public.cheers_missing(timestamptz, interval) from public, anon, authenticated;
revoke all on function public.cheers_left(timestamptz, interval) from public, anon, authenticated;

do $$
declare
  change text[];
  body text;
  people constant text := 'public.cheer_people(uuid[],date[],uuid[],integer)';
begin
  -- The one with the new parameter is made from the one before, and takes its place.
  body := pg_get_functiondef(people::regprocedure);
  foreach change slice 1 in array array[
    ['p_times integer DEFAULT NULL::integer)', 'p_times integer DEFAULT NULL::integer, p_back_every integer DEFAULT NULL::integer)'],
    ['week_start, color, times, full_at, told)', 'week_start, color, times, full_at, back_every, told)'],
    [$a$now() + least(greatest(coalesce(p_times, 1), 1), 5, a_day) * interval '1 minute',$a$,
      $b$now() + least(greatest(coalesce(p_times, 1), 1), 5, a_day) * make_interval(secs => least(greatest(coalesce(p_back_every, 60), 60), 3600)),
        make_interval(secs => least(greatest(coalesce(p_back_every, 60), 60), 3600)),$b$],
    ['least(cheers.times + least(excluded.times, public.cheers_left(cheers.full_at)), coalesce(a_day, 1000))',
      'least(cheers.times + least(excluded.times, public.cheers_left(cheers.full_at, cheers.back_every)), coalesce(a_day, 1000))'],
    [$a$full_at = greatest(cheers.full_at, now()) + least(excluded.times, public.cheers_left(cheers.full_at)) * interval '1 minute',$a$,
      $b$full_at = now() + (public.cheers_missing(cheers.full_at, cheers.back_every) + least(excluded.times, public.cheers_left(cheers.full_at, cheers.back_every))) * excluded.back_every,
        back_every = excluded.back_every,$b$],
    ['where is_again and public.cheers_left(cheers.full_at) > 0;', 'where is_again and public.cheers_left(cheers.full_at, cheers.back_every) > 0;']
  ] loop
    if length(body) - length(replace(body, change[1], '')) <> length(change[1]) then
      raise exception '% is not the version this migration changes: %', people, change[1];
    end if;
    body := replace(body, change[1], change[2]);
  end loop;
  -- Two of one name, and a call that fits both would be refused.
  execute 'drop function ' || people;
  execute body;

  body := pg_get_functiondef('public.get_cheers()'::regprocedure);
  foreach change slice 1 in array array[
    -- In minutes for the apps before; the others take what is missing, and back_every.
    [$a$'back_in', ceil(greatest(0, coalesce(extract(epoch from cheers.full_at - now()), 0)))::integer,$a$,
      $b$'back_in', ceil(round((public.cheers_missing(cheers.full_at, cheers.back_every) * 60)::numeric, 3))::integer, 'missing', round(public.cheers_missing(cheers.full_at, cheers.back_every)::numeric, 4),$b$],
    [$a$    'a_day', (select settings.cheers_a_day from public.notification_settings settings),$a$,
      $b$    'a_day', (select settings.cheers_a_day from public.notification_settings settings),
    'back_every', (select extract(epoch from settings.cheer_back_every)::integer from public.notification_settings settings),$b$]
  ] loop
    if length(body) - length(replace(body, change[1], '')) <> length(change[1]) then
      raise exception 'public.get_cheers() is not the version this migration changes: %', change[1];
    end if;
    body := replace(body, change[1], change[2]);
  end loop;
  execute body;
end;
$$;

revoke all on function public.cheer_people(uuid[], date[], uuid[], integer, integer) from public, anon, authenticated;
-- Open while People is.
select public.apply_community_switch();
drop function public.cheers_left(timestamptz);
notify pgrst, 'reload schema';

commit;
