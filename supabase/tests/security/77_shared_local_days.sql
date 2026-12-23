-- Board, app and database agree on the local day.
--
-- Runs every shared example in tests/fixtures/local-days.json (also used by
-- the firmware and app tests) through logical_local_date_for_timestamp.
-- Fails if any gives another day, for example because the database does not
-- know a zone name that browsers still send, such as Asia/Calcutta: the
-- function then falls back to UTC without an error.

begin;

\set examples `cat /fixtures/local-days.json`

create temp table local_day_examples as
select example
from jsonb_array_elements(:'examples'::jsonb) example;

do $$
declare
  wrong text;
begin
  if (select count(*) from local_day_examples) < 20 then
    raise exception 'TEST FAILED: the shared examples were not read';
  end if;

  select string_agg(
    format('%s %s reset %s: expected %s, got %s', example ->> 'zone', example ->> 'utc', example ->> 'reset', example ->> 'day', got.day),
    E'\n')
  into wrong
  from local_day_examples
  cross join lateral (
    select public.logical_local_date_for_timestamp(
      (example ->> 'utc')::timestamptz, example ->> 'zone', (example ->> 'reset')::time
    ) as day
  ) got
  where got.day is distinct from (example ->> 'day')::date;

  if wrong is not null then
    raise exception 'TEST FAILED: %', wrong;
  end if;
end;
$$;

rollback;
