#!/usr/bin/env bash
# The file someone gets when they ask for their data (tools/support/export-account.sql).
#
# Fails if: it holds the days of a person who had the board before; the person's own
# days are missing; the token of a survey link is in it.
#
# A script and not a *.sql file, because it runs the real export. Nothing is committed.
# Run by tools/run-security-sql-tests.sh, which sets ADDONE_SQL_TEST_CONTAINER.

set -euo pipefail

CONTAINER="${ADDONE_SQL_TEST_CONTAINER:?run this through tools/run-security-sql-tests.sh}"
EXPORT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)/tools/support/export-account.sql"
[ -f "$EXPORT" ] || { echo "Skipped: the public copy has no tools/support."; exit 0; }

{
  cat <<'SQL'
begin;
create function pg_temp.u(p_letter text)
returns uuid language sql immutable as $$ select ('a0000000-0000-4000-8000-00000000000' || p_letter)::uuid; $$;
create function pg_temp.report(p_revision integer, p_days text)
returns void language plpgsql as $$
begin
  set local role anon;
  perform public.upload_device_runtime_snapshot(
    p_hardware_uid => 'AO_T100_000A', p_device_auth_token => 'AO_T100_000A-token', p_revision => p_revision,
    p_current_week_start => date_trunc('week', current_date)::date, p_today_row => 0,
    p_board_days => (select jsonb_agg(p_days::jsonb) from generate_series(1, 21)),
    p_settings => '{"name":"Habit","timezone":"UTC","weekly_target":3}'::jsonb,
    p_generated_at => now());
  reset role;
end;
$$;
insert into auth.users (id, email, aud, role)
select pg_temp.u(letter), 't100-' || letter || '@example.test', 'authenticated', 'authenticated'
from unnest(array['a', 'b']) letter;

-- a has the board first and marks Tuesdays, then b gets it and marks Thursdays.
select id as device from public.register_factory_device('AO_T100_000A', 'AO_T100_000A-token') \gset
select public.claim_device_for_user(pg_temp.u('a'), 'AO_T100_000A') is not null as claimed \gset
select pg_temp.report(4, '[false,true,false,false,false,false,false]') \g /dev/null
select
  set_config('request.jwt.claim.sub', pg_temp.u('a')::text, true),
  set_config('request.jwt.claims', json_build_object('sub', pg_temp.u('a'), 'role', 'authenticated')::text, true) \g /dev/null
select public.finalize_device_account_removal(:'device', pg_temp.u('a'), 'account_only') is not null as removed \gset
select public.claim_device_for_user(pg_temp.u('b'), 'AO_T100_000A') is not null as claimed \gset
-- Removing it took the board's token away; b's setup gives it a new one.
select count(*) as registered from public.register_factory_device('AO_T100_000A', 'AO_T100_000A-token') \gset
select pg_temp.report(9, '[false,false,false,true,false,false,false]') \g /dev/null
insert into public.feedback_survey_responses (user_id, survey_stage, submitted_at, answers) values (pg_temp.u('b'), 'week_11', now(),
  '[{"key":"q1","label":"feedback_token","type":"HIDDEN_FIELDS","value":"made-up-survey-secret"},{"key":"q2","label":"Do you like it?","type":"INPUT_TEXT","value":"a real answer"}]');
select count(*) as tuesdays from public.device_day_states where device_id = :'device' and is_done and extract(isodow from local_date) = 2 \gset
SQL
  sed "s/PUT-EMAIL-HERE/t100-b@example.test/" "$EXPORT" | sed 's/;$/ \\gset/'
  cat <<'SQL'
select set_config('t100.data', :'data', true), set_config('t100.tuesdays', :'tuesdays', true) \g /dev/null
do $$
declare
  data jsonb := current_setting('t100.data')::jsonb;
  days integer[];
begin
  select array_agg(distinct extract(isodow from (day ->> 'local_date')::date)::integer) into days
  from jsonb_array_elements(data -> 'days') day where (day ->> 'is_done')::boolean;
  if current_setting('t100.tuesdays')::integer = 0 then raise exception 'setup: the former owner has no days on the device'; end if;
  if not coalesce(4 = any(days), false) then raise exception 'SECURITY TEST FAILED: their own days are missing'; end if;
  if 2 = any(days) then raise exception 'SECURITY TEST FAILED: the days of a former owner are in the export'; end if;
  if data::text like '%made-up-survey-secret%' then raise exception 'SECURITY TEST FAILED: a survey token is in the export'; end if;
  if data::text not like '%a real answer%' then raise exception 'SECURITY TEST FAILED: a survey answer is missing'; end if;
end $$;
rollback;
SQL
} | docker exec -i "$CONTAINER" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At
