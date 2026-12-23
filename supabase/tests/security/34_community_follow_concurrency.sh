#!/usr/bin/env bash
# C1. The grant projection converges under concurrent follows, unfollows and
# a block, with no deadlock.
#
# One owner with a public board. Followers 1-4 already follow it (committed).
# Then, at the same moment, in separate sessions: followers 5-8 follow,
# followers 1-3 unfollow, and the owner blocks follower 4. Afterwards the
# approved viewer rows on the board must be exactly followers 5-8, equal to
# board_follows, and no session may have failed (a deadlock would show as an
# error in one of them).
#
# A test-only trigger sleeps inside every board_follows change, after the row
# is written and before the projection runs, so the sessions overlap.
#
# Fails if: a grant is lost or left behind (projection not serialised per
# device), a session errors (deadlock or lock timeout).
#
# Like 24_global_cap_concurrency.sh it commits its setup and removes it
# before it exits. Run by tools/run-security-sql-tests.sh.

set -euo pipefail

CONTAINER="${ADDONE_SQL_TEST_CONTAINER:?run this through tools/run-security-sql-tests.sh}"

sql() {
  docker exec -i "$CONTAINER" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At "$@"
}

WORK="$(mktemp -d)"

cleanup() {
  sql >"$WORK/cleanup.log" 2>&1 <<'SQL' || { echo "cleanup failed:" >&2; cat "$WORK/cleanup.log" >&2; }
drop trigger if exists c1conc_slow_follow on public.board_follows;
do $$
begin
  if to_regclass('c1conc.people') is not null then
    delete from public.devices where hardware_uid = 'AO_C1CONC_OWNER';
    delete from public.boards where owner_user_id in (select user_id from c1conc.people);
    delete from public.community_actions where user_id in (select user_id from c1conc.people);
    delete from auth.users where id in (select user_id from c1conc.people);
  end if;
end;
$$;
drop schema if exists c1conc cascade;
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
create schema c1conc;
create table c1conc.people (n integer primary key, user_id uuid not null);

insert into c1conc.people
select n, ('c1c00000-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid
from generate_series(0, 8) n;

insert into auth.users (id, email, aud, role)
select user_id, 'c1conc-' || n || '@example.test', 'authenticated', 'authenticated'
from c1conc.people;

create function c1conc.as_user(p_user uuid)
returns void language sql as $$
  select
    set_config('request.jwt.claim.sub', p_user::text, false),
    set_config('request.jwt.claim.role', 'authenticated', false),
    set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, false);
$$;

do $$
declare
  person record;
  owner_device uuid;
begin
  select id into owner_device from public.register_factory_device('AO_C1CONC_OWNER', 'c1conc-token');
  perform public.claim_device_for_user((select user_id from c1conc.people where n = 0), 'AO_C1CONC_OWNER');

  for person in select * from c1conc.people order by n loop
    perform c1conc.as_user(person.user_id);
    perform public.join_community('c1conc_' || person.n, 'Person ' || person.n, true);
  end loop;

  perform c1conc.as_user((select user_id from c1conc.people where n = 0));
  perform public.set_board_visibility(owner_device, 'public');

  for person in select * from c1conc.people where n between 1 and 4 loop
    perform c1conc.as_user(person.user_id);
    perform public.follow_person((select user_id from c1conc.people where n = 0));
  end loop;
end;
$$;

create function c1conc.slow_follow()
returns trigger language plpgsql as $$
begin
  perform pg_sleep(0.3);
  return null;
end;
$$;

create trigger c1conc_slow_follow
after insert or delete on public.board_follows
for each row execute function c1conc.slow_follow();
SQL

before="$(sql -c "select count(*) from public.device_memberships m join public.devices d on d.id = m.device_id where d.hardware_uid = 'AO_C1CONC_OWNER' and m.role = 'viewer' and m.status = 'approved'")"
[ "$before" = "4" ] || fail "setup: expected 4 approved viewers, found $before"

# ---------------------------------------------------------------------------
# Everything at once
# ---------------------------------------------------------------------------

start_at="$(sql -c "select to_char(clock_timestamp() + interval '2 seconds', 'YYYY-MM-DD HH24:MI:SS.US')")"

run() {
  local name="$1" n="$2" call="$3"
  sql >"$WORK/out_$name.txt" 2>&1 <<SQL &
select pg_sleep(greatest(0, extract(epoch from (timestamptz '$start_at' - clock_timestamp()))));
select c1conc.as_user((select user_id from c1conc.people where n = $n));
select $call;
SQL
}

owner_id="$(sql -c "select user_id from c1conc.people where n = 0")"
for n in 5 6 7 8; do
  run "follow_$n" "$n" "public.follow_person('$owner_id') ->> 'status'"
done
for n in 1 2 3; do
  run "unfollow_$n" "$n" "public.unfollow_person('$owner_id') ->> 'status'"
done
blocked_id="$(sql -c "select user_id from c1conc.people where n = 4")"
run "block_4" 0 "public.block_user('$blocked_id') ->> 'status'"
wait

errors="$(cat "$WORK"/out_*.txt | grep -E 'ERROR|deadlock' || true)"
[ -z "$errors" ] || fail "a session failed: $errors"

for n in 5 6 7 8; do
  grep -qx 'following' "$WORK/out_follow_$n.txt" || fail "follower $n did not get following: $(cat "$WORK/out_follow_$n.txt")"
done

result="$(sql <<'SQL'
select
  (select coalesce(string_agg(p.n::text, ',' order by p.n), '')
   from public.device_memberships m
   join public.devices d on d.id = m.device_id
   join c1conc.people p on p.user_id = m.user_id
   where d.hardware_uid = 'AO_C1CONC_OWNER' and m.role = 'viewer' and m.status = 'approved')
  || ' ' ||
  (select coalesce(string_agg(p.n::text, ',' order by p.n), '')
   from public.board_follows f
   join public.devices d on d.board_id = f.board_id
   join c1conc.people p on p.user_id = f.follower_user_id
   where d.hardware_uid = 'AO_C1CONC_OWNER');
SQL
)"
read -r viewers follows <<<"$result"

echo "viewers=$viewers follows=$follows"
[ "$follows" = "5,6,7,8" ] || fail "board_follows ended as '$follows', expected 5,6,7,8"
[ "$viewers" = "5,6,7,8" ] || fail "approved viewers ended as '$viewers', expected 5,6,7,8 (projection lost or kept a grant)"

echo "PASS"
