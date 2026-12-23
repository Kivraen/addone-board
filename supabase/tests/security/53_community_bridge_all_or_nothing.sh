#!/usr/bin/env bash
# Community second review, N4: C1 applies all or nothing, and nothing of C1
# can revoke a share-code viewer before the legacy bridge has copied the
# share-code links.
#
#   1. The conflict check (two devices carrying one board with different
#      viewers) is the first statement of the first C1 file, before anything
#      is created: the check, taken from the migration file itself, refuses
#      on a database with such a board and passes on one without.
#   2. While community_settings.legacy_bridge_completed_at is null (C1
#      files applied, bridge not yet run), the projection and the C1
#      triggers change no viewer row: a share-code viewer with no follow
#      behind it survives a follow, an owner change and a board change, and
#      the bridge then copies it as a legacy follow.
#   3. supabase/preflight/c1_production_counts.sql runs read-only,
#      reports 0 conflicting boards on this database, and counts accounts
#      at or over the board cap.
#
# Everything runs inside transactions that are rolled back; nothing is
# committed. Run by tools/run-security-sql-tests.sh.

set -euo pipefail

CONTAINER="${ADDONE_SQL_TEST_CONTAINER:?run this through tools/run-security-sql-tests.sh}"
HERE="$(cd "$(dirname "$0")" && pwd)"
FIRST_C1=/migrations/20261215100000_c1_community_settings_and_action_log.sql

sql() {
  docker exec -i "$CONTAINER" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At "$@"
}

fail() {
  echo "SECURITY TEST FAILED: $*" >&2
  exit 1
}

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# ---------------------------------------------------------------------------
# 1. The check comes first and refuses a conflicting board
# ---------------------------------------------------------------------------

first_statement="$(docker exec "$CONTAINER" sh -c "grep -v -E '^[[:space:]]*(--|\$)' $FIRST_C1 | sed -n '2p'")"
[ "$first_statement" = 'do $$' ] || fail "the first statement after begin in the first C1 file is not the conflict check: $first_statement"

docker exec "$CONTAINER" sh -c "sed -n '/^-- Second security review, N4/,/^\\\$\\\$;/p' $FIRST_C1" >"$WORK/check.sql"
grep -q 'C1 refused before applying anything' "$WORK/check.sql" || fail "could not take the conflict check from $FIRST_C1"
grep -q -i 'create table\|create or replace function\|alter table' "$WORK/check.sql" && fail "the extracted check contains schema changes"

{
  cat <<'SQL'
\set ON_ERROR_STOP 0
begin;
insert into auth.users (id, email, aud, role) values
  ('53000000-0000-4000-8000-00000000000a', 't53-owner@example.test', 'authenticated', 'authenticated'),
  ('53000000-0000-4000-8000-00000000000b', 't53-v1@example.test', 'authenticated', 'authenticated'),
  ('53000000-0000-4000-8000-00000000000c', 't53-v2@example.test', 'authenticated', 'authenticated');
select id as d1 from public.register_factory_device('AO_T53_0001', 't53-token-1', 'One') \gset
select id as d2 from public.register_factory_device('AO_T53_0002', 't53-token-2', 'Two') \gset
select public.claim_device_for_user('53000000-0000-4000-8000-00000000000a', 'AO_T53_0001') is not null as c1 \gset
select public.claim_device_for_user('53000000-0000-4000-8000-00000000000a', 'AO_T53_0002') is not null as c2 \gset
-- Before the conflict: the check passes.
SQL
  cat "$WORK/check.sql"
  cat <<'SQL'
\echo CHECK_PASSED_CLEAN
-- Two devices carrying one board, different viewers, as a pre-C1 database
-- can have them (C1 inert: the bridge has not run).
update public.community_settings set legacy_bridge_completed_at = null;
insert into public.device_memberships (device_id, user_id, role, status, approved_by_user_id, approved_at)
values (:'d1', '53000000-0000-4000-8000-00000000000b', 'viewer', 'approved', '53000000-0000-4000-8000-00000000000a', now()),
       (:'d2', '53000000-0000-4000-8000-00000000000c', 'viewer', 'approved', '53000000-0000-4000-8000-00000000000a', now());
update public.devices set board_id = (select board_id from public.devices where id = :'d1') where id = :'d2';
SQL
  cat "$WORK/check.sql"
  echo 'rollback;'
} >"$WORK/run1.sql"

sql <"$WORK/run1.sql" >"$WORK/run1.log" 2>&1 || true
# Exactly one error: the refusal after the conflict was made (the check on
# the clean database passed, and nothing else failed).
[ "$(grep -c 'ERROR' "$WORK/run1.log")" = "1" ] || fail "unexpected errors: $(cat "$WORK/run1.log")"
grep -q 'ERROR:  C1 refused before applying anything: 1 board(s)' "$WORK/run1.log" || fail "the conflict check did not refuse a conflicting board: $(cat "$WORK/run1.log")"
grep -q CHECK_PASSED_CLEAN "$WORK/run1.log" || fail "the clean run did not get past the check: $(cat "$WORK/run1.log")"

# ---------------------------------------------------------------------------
# 2. Before the bridge has run, nothing revokes a share-code viewer
# ---------------------------------------------------------------------------

sql >"$WORK/run2.log" 2>&1 <<'SQL' || fail "inert-before-bridge check failed: $(cat "$WORK/run2.log")"
begin;
create function pg_temp.assert(p_condition boolean, p_message text)
returns void language plpgsql as $$
begin
  if p_condition is not true then
    raise exception 'SECURITY TEST FAILED: %', p_message;
  end if;
end;
$$;

insert into auth.users (id, email, aud, role) values
  ('53000000-0000-4000-8000-00000000001a', 't53-o@example.test', 'authenticated', 'authenticated'),
  ('53000000-0000-4000-8000-00000000001b', 't53-v@example.test', 'authenticated', 'authenticated'),
  ('53000000-0000-4000-8000-00000000001c', 't53-f@example.test', 'authenticated', 'authenticated');
select id as d from public.register_factory_device('AO_T53_0011', 't53-token-11', 'Board') \gset
select public.claim_device_for_user('53000000-0000-4000-8000-00000000001a', 'AO_T53_0011') is not null as c \gset
select board_id as b from public.devices where id = :'d' \gset

-- The state between the C1 files and the bridge: the flag is not set, and
-- a share-code viewer has no follow behind it yet.
update public.community_settings set legacy_bridge_completed_at = null;
insert into public.device_memberships (device_id, user_id, role, status, approved_by_user_id, approved_at)
values (:'d', '53000000-0000-4000-8000-00000000001b', 'viewer', 'approved', '53000000-0000-4000-8000-00000000001a', now());

-- Things that run the projection: a follow of the board, the owner row
-- changing, the device's board changing, a status change.
insert into public.board_follows (follower_user_id, board_id, source) values ('53000000-0000-4000-8000-00000000001c', :'b', 'community');
update public.device_memberships set reminder_enabled = true where device_id = :'d' and role = 'owner';
update public.device_memberships set status = 'pending' where device_id = :'d' and role = 'owner';
update public.device_memberships set status = 'approved' where device_id = :'d' and role = 'owner';
select public.sync_board_grants(:'d') as direct_sync \gset
update public.profiles set community_status = 'suspended' where user_id = '53000000-0000-4000-8000-00000000001b';
update public.profiles set community_status = 'active' where user_id = '53000000-0000-4000-8000-00000000001b';
update public.devices set board_id = null where id = :'d';
update public.devices set board_id = :'b' where id = :'d';

select pg_temp.assert(:direct_sync = 0, 'sync_board_grants changed rows before the bridge ran');
select pg_temp.assert(
  (select status from public.device_memberships where device_id = :'d' and user_id = '53000000-0000-4000-8000-00000000001b') = 'approved',
  'a share-code viewer was revoked before the bridge ran');
select pg_temp.assert(
  not exists (select 1 from public.device_memberships where device_id = :'d' and user_id = '53000000-0000-4000-8000-00000000001c'),
  'the projection granted before the bridge ran');

-- The bridge copies the viewer, sets the flag, and the projection runs.
select public.community_bridge_legacy_relationships() is not null as bridged \gset
select pg_temp.assert(
  (select legacy_bridge_completed_at is not null from public.community_settings)
  and (select source from public.board_follows where board_id = :'b' and follower_user_id = '53000000-0000-4000-8000-00000000001b') = 'legacy'
  and (select status from public.device_memberships where device_id = :'d' and user_id = '53000000-0000-4000-8000-00000000001b') = 'approved',
  'the bridge did not copy the share-code viewer or set the flag');
select public.sync_board_grants(:'d') as after_sync \gset
select pg_temp.assert(
  (select status from public.device_memberships where device_id = :'d' and user_id = '53000000-0000-4000-8000-00000000001b') = 'approved'
  and (select via_community from public.device_memberships where device_id = :'d' and user_id = '53000000-0000-4000-8000-00000000001c'),
  'after the bridge the projection did not keep the share-code viewer and grant the follow');
rollback;
SQL

# ---------------------------------------------------------------------------
# 3. The preflight runs read-only
# ---------------------------------------------------------------------------

preflight="$HERE/../../preflight/c1_production_counts.sql"
[ -f "$preflight" ] || fail "missing $preflight"
grep -q -i '^set transaction read only;' "$preflight" || fail "the preflight does not run read-only"
grep -q 'accounts_at_or_over_5_boards' "$preflight" || fail "the preflight does not count accounts at or over the board cap"
grep -q -i -E '^[[:space:]]*(insert|update|delete|create|alter|drop|truncate)[[:space:]]' "$preflight" && fail "the preflight contains a write"
sql -F '|' <"$preflight" >"$WORK/preflight.log" 2>&1 || fail "the preflight failed: $(cat "$WORK/preflight.log")"
first_row="$(grep -E '^[0-9]+\|' "$WORK/preflight.log" | head -1)"
[ "${first_row%%|*}" = "0" ] || fail "the preflight does not report 0 conflicting boards here: $(cat "$WORK/preflight.log")"

echo "ok"
