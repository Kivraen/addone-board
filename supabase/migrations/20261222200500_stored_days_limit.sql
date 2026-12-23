-- A limit on how many days one board may keep.
--
-- A board may report any week since 2019, and every history reset starts a new
-- history beside the old one. So one owner with a made-up board could store
-- 2,646 days per reset: 840 calls made 22 MB. Now a board that already holds
-- 30,000 days can't report more. A real board adds 365 a year, and 168 at most
-- after a reset or a move.
--
-- Day changes (600 an hour) are never cleaned up, so they also get a limit of
-- 2,000 per board in 24 hours.

begin;

create or replace function public.limit_device_stored_days()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (
    select count(*)
    from (
      select 1
      from public.device_day_states states
      where states.device_id = new.device_id
      limit 30000
    ) stored
  ) >= 30000 then
    raise exception 'This board already stores too many days.';
  end if;

  return new;
end;
$$;

revoke all on function public.limit_device_stored_days() from public, anon, authenticated;

create or replace trigger limit_device_stored_days
before insert on public.device_runtime_snapshots
for each row execute function public.limit_device_stored_days();

create or replace function public.limit_device_day_events()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (
    select count(*)
    from public.device_day_events events
    where events.device_id = new.device_id
      and events.created_at > now() - interval '1 hour'
  ) >= 600 then
    raise exception 'Too many day changes for this board in the last hour. Try again later.';
  end if;

  if (
    select count(*)
    from public.device_day_events events
    where events.device_id = new.device_id
      and events.created_at > now() - interval '24 hours'
  ) >= 2000 then
    raise exception 'Too many day changes for this board today. Try again tomorrow.';
  end if;

  return new;
end;
$$;

commit;
