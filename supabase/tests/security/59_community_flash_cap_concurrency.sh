#!/usr/bin/env bash
# Community second review (flash). The per-recipient daily cap
# (community_settings.flash_max_per_recipient_per_day) holds when two source
# boards flash the same recipient board at the same moment.
#
# Two people (S1, S2) each have a board; R follows both with flashes on and
# R's board is online. The cap is set to 1 flash per recipient per day.
# Session A queues S1's flash and keeps its transaction open for 2 seconds;
# session B queues S2's flash during that time. Both call with the board's
# own credential (role anon), as the firmware's HTTPS path does. Afterwards
# R's board must have exactly one flash, and neither call may fail.
#
# Fails if: both flashes are queued (each call counted under the cap before
# the other committed), or a call errors (deadlock, lock timeout).
#
# Commits its setup and removes it (and restores the cap) before it exits.
# Run by tools/run-security-sql-tests.sh.

set -euo pipefail

CONTAINER="${ADDONE_SQL_TEST_CONTAINER:?run this through tools/run-security-sql-tests.sh}"

sql() {
  docker exec -i "$CONTAINER" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At "$@"
}

WORK="$(mktemp -d)"

cleanup() {
  sql >"$WORK/cleanup.log" 2>&1 <<'SQL' || { echo "cleanup failed:" >&2; cat "$WORK/cleanup.log" >&2; }
do $$
begin
  if to_regclass('c1flash.people') is not null then
    update public.community_settings
    set flash_max_per_recipient_per_day = (select saved_cap from c1flash.saved);
    delete from public.device_commands where device_id in (select id from public.devices where hardware_uid like 'AO_C1FLASH_%');
    delete from public.board_follows where follower_user_id in (select user_id from c1flash.people);
    delete from public.devices where hardware_uid like 'AO_C1FLASH_%';
    delete from public.boards where owner_user_id in (select user_id from c1flash.people);
    delete from public.community_actions where user_id in (select user_id from c1flash.people);
    delete from auth.users where id in (select user_id from c1flash.people);
  end if;
end;
$$;
drop schema if exists c1flash cascade;
SQL
  rm -rf "$WORK"
}
trap cleanup EXIT

fail() {
  echo "SECURITY TEST FAILED: $*" >&2
  exit 1
}

# ---------------------------------------------------------------------------
# Committed setup
# ---------------------------------------------------------------------------

sql >/dev/null <<'SQL'
create schema c1flash;
create table c1flash.people (name text primary key, user_id uuid not null);
create table c1flash.saved (saved_cap integer not null);
insert into c1flash.saved select flash_max_per_recipient_per_day from public.community_settings;

insert into c1flash.people values
  ('s1', 'c1f10000-0000-4000-8000-000000000001'),
  ('s2', 'c1f10000-0000-4000-8000-000000000002'),
  ('r', 'c1f10000-0000-4000-8000-000000000003');
insert into auth.users (id, email, aud, role)
select user_id, 'c1flash-' || name || '@example.test', 'authenticated', 'authenticated' from c1flash.people;

do $$
begin
  perform public.register_factory_device('AO_C1FLASH_S1', 'c1flash-s1');
  perform public.register_factory_device('AO_C1FLASH_S2', 'c1flash-s2');
  perform public.register_factory_device('AO_C1FLASH_R', 'c1flash-r');
  perform public.claim_device_for_user((select user_id from c1flash.people where name = 's1'), 'AO_C1FLASH_S1');
  perform public.claim_device_for_user((select user_id from c1flash.people where name = 's2'), 'AO_C1FLASH_S2');
  perform public.claim_device_for_user((select user_id from c1flash.people where name = 'r'), 'AO_C1FLASH_R');
end;
$$;

insert into public.board_follows (follower_user_id, board_id, flash_enabled)
select (select user_id from c1flash.people where name = 'r'), devices.board_id, true
from public.devices devices where devices.hardware_uid in ('AO_C1FLASH_S1', 'AO_C1FLASH_S2');

update public.devices set last_seen_at = now() + interval '10 minutes' where hardware_uid = 'AO_C1FLASH_R';
update public.community_settings set flash_max_per_recipient_per_day = 1;
SQL

viewers="$(sql -c "select count(*) from public.device_memberships m join public.devices d on d.id = m.device_id where d.hardware_uid like 'AO_C1FLASH_S%' and m.role = 'viewer' and m.status = 'approved' and m.celebration_enabled")"
[ "$viewers" = "2" ] || fail "setup: expected R as a flashing viewer of both boards, found $viewers"

# ---------------------------------------------------------------------------
# Both at once
# ---------------------------------------------------------------------------

flash_call() {
  local uid="$1" token="$2" key="$3"
  cat <<SQL
select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', 'anon', false), set_config('request.jwt.claims', '{"role":"anon"}', false);
set role anon;
select public.queue_friend_celebration_from_device('$uid', '$token', current_date,
  date_trunc('week', current_date)::date, 0, 5,
  (select jsonb_agg('[true,false,false,false,false,false,false]'::jsonb) from generate_series(1, 21)),
  'classic', '{}'::jsonb, '$key') ->> 'expires_at' is not null;
SQL
}

{
  echo 'begin;'
  flash_call AO_C1FLASH_S1 c1flash-s1 c1flash-a
  echo 'select pg_sleep(2);'
  echo 'commit;'
} | sql >"$WORK/out_a.txt" 2>&1 &

sleep 0.7
flash_call AO_C1FLASH_S2 c1flash-s2 c1flash-b | sql >"$WORK/out_b.txt" 2>&1 &
wait

errors="$(cat "$WORK"/out_*.txt | grep -E 'ERROR|deadlock' || true)"
[ -z "$errors" ] || fail "a session failed: $errors"

queued="$(sql -c "select count(*) from public.device_commands c join public.devices d on d.id = c.device_id where d.hardware_uid = 'AO_C1FLASH_R' and c.kind = 'play_friend_celebration'")"
echo "flashes on the recipient board: $queued"
[ "$queued" = "1" ] || fail "the recipient board got $queued flashes with a cap of 1 per day (concurrent completions both counted under the cap)"

echo "PASS"
