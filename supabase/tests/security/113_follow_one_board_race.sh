#!/usr/bin/env bash
# Somebody who follows a whole person picks one board in the same moment in
# which that person gets a new one (20261231150000). Whichever goes first, only
# the picked board is followed afterwards. Of two choices at once the later one
# counts whole. Changing the flash of a follow, or removing all followers of a
# board, goes well together with showing, hiding and choosing boards. Ending a
# follow while a new board arrives ends that one too (20261231160000).
#
# Fails if: the new board slips in or stays, a choice loses a board, or a session errors
# (deadlock).
#
# Like 34_community_follow_concurrency.sh it commits its setup and removes it
# before it exits. Run by tools/run-security-sql-tests.sh.

set -euo pipefail

CONTAINER="${ADDONE_SQL_TEST_CONTAINER:?run this through tools/run-security-sql-tests.sh}"
OWNER="11300000-0000-4000-8000-000000000000"
WORK="$(mktemp -d)"

sql() {
  docker exec -i "$CONTAINER" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At "$@"
}

limits=""
cleanup() {
  [ -z "$limits" ] || sql -c "$limits" >/dev/null || echo "cleanup failed" >&2
  sql -c "delete from public.devices where hardware_uid like 'AO_T113%'; delete from public.boards where owner_user_id = '$OWNER'; delete from auth.users where id::text like '11300000%';" >/dev/null || echo "cleanup failed" >&2
  rm -rf "$WORK"
}
trap cleanup EXIT

fail() {
  echo "SECURITY TEST FAILED: $*" >&2
  exit 1
}

sql >/dev/null <<SQL
insert into auth.users (id, email, aud, role)
select ('11300000-0000-4000-8000-00000000000' || n)::uuid, 't113-' || n || '@example.test', 'authenticated', 'authenticated' from generate_series(0, 2) n;
select public.register_factory_device('AO_T113', 't113-token');
select public.claim_device_for_user('$OWNER', 'AO_T113');
update public.profiles set community_joined_at = now(), display_name = 'Person' where user_id::text like '11300000%';
update public.boards set visibility = 'public' where owner_user_id = '$OWNER';
SQL
picked="$(sql -c "select id from public.boards where owner_user_id = '$OWNER'")"

as_user="select set_config('request.jwt.claim.sub', '11300000-0000-4000-8000-00000000000%s', false), set_config('request.jwt.claims', '{\"sub\":\"11300000-0000-4000-8000-00000000000%s\",\"role\":\"authenticated\"}', false);"

# $1: who follows; $2, $3: seconds before the pick and the new board; each stays open for a second.
race() {
  local me new_board pick
  # shellcheck disable=SC2059
  me="$(printf "$as_user" "$1" "$1")"
  sql >/dev/null -c "$me" -c "select public.follow_person('$OWNER');"
  sql >"$WORK/pick" 2>&1 -c "$me" -c "select pg_sleep($2);" -c "begin; select public.follow_boards('$OWNER', array['$picked']::uuid[]); select pg_sleep(1); commit;" &
  pick=$!
  sql >"$WORK/new" 2>&1 -c "select pg_sleep($3);" -c "begin; insert into public.boards (owner_user_id, visibility) values ('$OWNER', 'public'); select pg_sleep(1); commit;" &
  new_board=$!
  wait "$pick" || fail "picking failed: $(cat "$WORK/pick")"
  wait "$new_board" || fail "the new board failed: $(cat "$WORK/new")"
  grep -q '"following"' "$WORK/pick" || fail "not followed: $(cat "$WORK/pick")"
  local followed
  followed="$(sql -c "select string_agg(board_id::text, ' ') from public.board_follows where follower_user_id = '11300000-0000-4000-8000-00000000000$1'")"
  [ "$followed" = "$picked" ] || fail "$4: another board slipped in"
}

race 1 0.4 0 "the new board goes first"
race 2 0 0.4 "the pick goes first"

# Two choices of one person at once: the first stays open while the second starts.
sql >/dev/null <<SQL
select public.register_factory_device('AO_T113_2', 't113-token');
select public.claim_device_for_user('$OWNER', 'AO_T113_2');
update public.boards set visibility = 'public' where owner_user_id = '$OWNER';
SQL
second="$(sql -c "select board_id from public.devices where hardware_uid = 'AO_T113_2'")"
# shellcheck disable=SC2059
me="$(printf "$as_user" 1 1)"
sql >/dev/null -c "$me" -c "select public.follow_boards('$OWNER', array['$picked', '$second']::uuid[]);"
sql >"$WORK/first" 2>&1 -c "$me" -c "begin; select public.follow_boards('$OWNER', array['$picked']::uuid[]); select pg_sleep(1); commit;" &
first=$!
sleep 0.4
sql >"$WORK/later" 2>&1 -c "$me" -c "select public.follow_boards('$OWNER', array['$second', '$picked']::uuid[]);" || fail "the later choice failed: $(cat "$WORK/later")"
wait "$first" || fail "the first choice failed: $(cat "$WORK/first")"
[ "$(sql -c "select count(*) from public.board_follows where follower_user_id = '11300000-0000-4000-8000-000000000001' and board_id in ('$picked', '$second')")" = 2 ] \
  || fail "the later choice lost a board"

# Unfollowing, or removing a follower, while a new board of theirs arrives: nothing stays followed.
# $1: who does it; $2: the call.
ends() {
  local new_board left
  sql >/dev/null -c "$me" -c "select public.follow_person('$OWNER');"
  sql >"$WORK/new" 2>&1 -c "begin; insert into public.boards (owner_user_id, visibility) values ('$OWNER', 'public'); select pg_sleep(1); commit;" &
  new_board=$!
  sleep 0.4
  sql >"$WORK/end" 2>&1 -c "$1" -c "$2" || fail "ending a follow failed: $(cat "$WORK/end")"
  wait "$new_board" || fail "the new board failed: $(cat "$WORK/new")"
  left="$(sql -c "select count(*) from public.board_follows where follower_user_id = '11300000-0000-4000-8000-000000000001'")"
  [ "$left" = 0 ] || fail "$2: a new board stays followed"
}
# shellcheck disable=SC2059
owner="$(printf "$as_user" 0 0)"
ends "$me" "select public.unfollow_person('$OWNER');"
ends "$owner" "select public.remove_follower('11300000-0000-4000-8000-000000000001');"

# Many short calls against each other. $1, $2: what two sessions repeat; both must end without an error.
repeat() {
  local one two
  for _ in $(seq 60); do printf '%s\n' "$1"; done >"$WORK/one.sql"
  for _ in $(seq 60); do printf '%s\n' "$2"; done >"$WORK/two.sql"
  sql <"$WORK/one.sql" >"$WORK/one" 2>&1 &
  one=$!
  sql <"$WORK/two.sql" >"$WORK/two" 2>&1 &
  two=$!
  wait "$one" || fail "$3: $(grep -m1 -i error "$WORK/one")"
  wait "$two" || fail "$3: $(grep -m1 -i error "$WORK/two")"
}

limits="$(sql -c "select format('update public.community_settings set (%1\$s) = (select %1\$s from jsonb_populate_record(null::public.community_settings, %2\$L)) where id;', 'flash_setting_changes_per_hour, follow_actions_per_day', to_jsonb(settings)) from public.community_settings settings where id")"
sql >/dev/null -c "update public.community_settings set flash_setting_changes_per_hour = 100000, follow_actions_per_day = 100000 where id;"
device="$(sql -c "select id from public.devices where hardware_uid = 'AO_T113'")"
sql >/dev/null -c "$me" -c "select public.follow_person('$OWNER');"
flash="$me select public.set_follow_flash('$picked', false); select public.set_follow_flash('$picked', true);"
show="$owner select public.set_board_visibility('$device', 'private'); select public.set_board_visibility('$device', 'public');"
choose="$me select public.follow_boards('$OWNER', array['$picked', '$second']::uuid[]); select public.follow_person('$OWNER');"
repeat "$flash" "$show" "flash against show and hide"
repeat "$flash" "$choose" "flash against choosing"
repeat "$choose" "$show" "choosing against show and hide"
repeat "$choose" "$owner select public.remove_all_board_followers('$device');" "choosing against removing all followers"
stop="$me select public.unfollow_person('$OWNER'); select public.follow_person('$OWNER');"
repeat "$stop" "$show" "unfollowing against show and hide"
repeat "$stop" "$owner select public.remove_follower('11300000-0000-4000-8000-000000000001'); select public.follow_person('11300000-0000-4000-8000-000000000001');" "unfollowing against removing the follower"
