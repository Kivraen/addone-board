#!/usr/bin/env bash
# R2 review item S3. The rolling global cap on new boards holds under
# concurrent registrations: the count and the insert run under one advisory
# lock (20261213103000, redeem_device_claim_internal).
#
# N parallel database sessions each register a new self-built board for its
# own new account while the cap leaves room for K more. Exactly K register,
# the rest are answered registration_limit, and exactly one global_cap event
# is written.
#
# Fails if: the lock is missing (then every session counts before any
# commits, and all N register); more than one global_cap event is written.
#
# To keep the race deterministic, a test-only trigger sleeps briefly inside
# each registration, after the count and before the commit, so without the
# lock every session is past its count before the first one commits.
#
# Unlike the *.sql tests this one has to commit its setup so the parallel
# sessions can see it; it removes everything it committed before it exits.
# Run by tools/run-security-sql-tests.sh, which sets ADDONE_SQL_TEST_CONTAINER.

set -euo pipefail

CONTAINER="${ADDONE_SQL_TEST_CONTAINER:?run this through tools/run-security-sql-tests.sh}"
N=6
K=3

sql() {
  docker exec -i "$CONTAINER" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -q -At "$@"
}

WORK="$(mktemp -d)"

cleanup() {
  sql >"$WORK/cleanup.log" 2>&1 <<'SQL' || { echo "cleanup failed:" >&2; cat "$WORK/cleanup.log" >&2; }
drop trigger if exists r2conc_slow_registration on public.device_identity_events;
do $$
begin
  if to_regclass('r2conc.saved_settings') is not null then
    update public.device_identity_settings s
    set global_registration_cap_24h = saved.cap,
        global_registration_alert_24h = saved.alert,
        identity_min_firmware_version = saved.floor
    from r2conc.saved_settings saved;
  end if;
  if to_regclass('r2conc.claims') is not null then
    delete from public.devices where hardware_uid in (select uid from r2conc.claims);
    delete from public.device_onboarding_sessions where user_id in (select user_id from r2conc.claims);
    delete from auth.users where id in (select user_id from r2conc.claims);
  end if;
  if to_regclass('r2conc.saved_settings') is not null then
    delete from public.device_identity_events where id > (select max_event_id from r2conc.saved_settings);
  end if;
end;
$$;
drop schema if exists r2conc cascade;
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

sql -v n="$N" -v k="$K" >/dev/null <<'SQL'
select set_config('r2conc.n', :'n', false), set_config('r2conc.k', :'k', false);
create schema r2conc;

create table r2conc.saved_settings as
select
  global_registration_cap_24h as cap,
  global_registration_alert_24h as alert,
  identity_min_firmware_version as floor,
  (select coalesce(max(id), 0) from public.device_identity_events) as max_event_id
from public.device_identity_settings;

create table r2conc.claims (
  n integer primary key,
  user_id uuid not null,
  claim text not null,
  uid text not null,
  token text not null,
  key_hex text not null,
  proof text not null
);

create function r2conc.slow_registration()
returns trigger language plpgsql as $$
begin
  perform pg_sleep(0.4);
  return new;
end;
$$;

create trigger r2conc_slow_registration
before insert on public.device_identity_events
for each row when (new.kind = 'registered')
execute function r2conc.slow_registration();

do $$
declare
  i integer;
  account uuid;
  claim text;
  session_id uuid;
  board_key bytea;
  board_uid text;
  board_token text;
begin
  for i in 1..current_setting('r2conc.n')::integer loop
    account := gen_random_uuid();
    insert into auth.users (id, email, aud, role, created_at)
    values (account, 'r2conc-' || i || '@example.test', 'authenticated', 'authenticated', now());

    perform set_config('request.jwt.claim.sub', account::text, true);
    perform set_config('request.jwt.claim.role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', account, 'role', 'authenticated')::text, true);

    select s.claim_token, s.id into claim, session_id
    from public.create_device_onboarding_session(null, null, '00:00:00', 'onboarding', null) s;

    board_key := extensions.digest(convert_to('r2conc-key-' || i || '-' || account::text, 'UTF8'), 'sha256');
    board_uid := public.device_identity_uid_for_key(board_key);
    board_token := 'r2conc-token-' || i;
    perform public.bind_device_onboarding_session(session_id, board_uid);

    insert into r2conc.claims values (
      i, account, claim, board_uid, board_token, encode(board_key, 'hex'),
      encode(extensions.hmac(convert_to(public.device_claim_message(board_uid, claim, board_token, 0), 'UTF8'), board_key, 'sha256'), 'hex')
    );
  end loop;
end;
$$;

update public.device_identity_settings
set
  global_registration_cap_24h = (
    select count(*) from public.device_identity_events
    where kind = 'registered' and created_at > now() - interval '24 hours'
  ) + current_setting('r2conc.k')::integer,
  global_registration_alert_24h = 1000000,
  identity_min_firmware_version = null;
SQL

# ---------------------------------------------------------------------------
# N registrations at once
# ---------------------------------------------------------------------------

start_at="$(sql -c "select to_char(clock_timestamp() + interval '2 seconds', 'YYYY-MM-DD HH24:MI:SS.US')")"

for i in $(seq 1 "$N"); do
  sql >"$WORK/out_$i.txt" 2>&1 <<SQL &
select pg_sleep(greatest(0, extract(epoch from (timestamptz '$start_at' - clock_timestamp()))));
select coalesce(answer ->> 'reason', answer ->> 'status')
from r2conc.claims c,
lateral (
  select public.redeem_device_claim_with_identity(
    c.claim, c.uid, c.token, 0, 'hmac-sha256-v1', c.key_hex, c.proof, null, '3.0.0', null
  ) as answer
) redeemed
where c.n = $i;
SQL
done
wait

answers="$(for i in $(seq 1 "$N"); do grep -v '^$' "$WORK/out_$i.txt" | tail -1; done | sort | uniq -c | tr -s ' ' | tr '\n' ';')"

counts="$(sql <<'SQL'
select
  (select count(*) from public.device_identity_events e
   where e.kind = 'registered' and e.user_id in (select user_id from r2conc.claims)) || ' ' ||
  (select count(*) from public.device_identity_events e
   where e.kind = 'global_cap' and e.id > (select max_event_id from r2conc.saved_settings)) || ' ' ||
  (select count(*) from public.devices where hardware_uid in (select uid from r2conc.claims));
SQL
)"
read -r registered caps devices <<<"$counts"

echo "answers: $answers"
echo "registered=$registered global_cap=$caps devices=$devices"

[ "$registered" = "$K" ] || fail "$registered of $N parallel registrations went through at a cap with room for $K ($answers)"
[ "$devices" = "$K" ] || fail "$devices boards were created at a cap with room for $K"
[ "$caps" = "1" ] || fail "$caps global_cap events were written, expected 1"
echo "$answers" | grep -q " $K claimed;" || fail "expected $K claimed answers: $answers"
echo "$answers" | grep -q " $((N - K)) registration_limit;" || fail "expected $((N - K)) registration_limit answers: $answers"

echo "PASS"
