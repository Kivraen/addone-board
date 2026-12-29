#!/usr/bin/env bash
# Runs the SQL security regression tests in supabase/tests/security against a
# throwaway local Postgres. Nothing here touches a hosted Supabase project.
#
#   tools/run-security-sql-tests.sh
#
# What it does:
#   1. Starts a Supabase Postgres container with no network and its data on
#      tmpfs.
#   2. Creates stand-ins for the parts of Supabase that are separate services
#      (Storage tables, a few GoTrue columns and helpers, Realtime's messages).
#   3. Applies every file in supabase/migrations in order, stopping on the
#      first error.
#   4. Runs every supabase/tests/security/*.sql file. Each test runs inside
#      begin/rollback and raises an exception when a check fails. A *.sh file
#      there is a test that needs several database sessions at once (for
#      example a race); it is run with bash, gets the container name in
#      ADDONE_SQL_TEST_CONTAINER, must clean up what it commits, and fails by
#      exiting non-zero.
#   5. Prints PASS or FAIL per file, removes the container, and exits non-zero
#      if anything failed.
#
# Options (environment variables):
#   ADDONE_SQL_TEST_IMAGE          Postgres image. Must already be present
#                                  locally if the machine is offline.
#   ADDONE_SQL_TEST_MIGRATIONS_UP_TO
#                                  Apply only migrations whose 14-digit version
#                                  is at or below this value. Used to show that
#                                  a test fails without the fix it covers.
#   ADDONE_SQL_TEST_ONLY           Run only test files whose name contains
#                                  this text.
#   ADDONE_SQL_TEST_VERBOSE=1      Print the full output of every test.

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIGRATIONS_DIR="$ROOT_DIR/supabase/migrations"
TESTS_DIR="$ROOT_DIR/supabase/tests/security"
FIXTURES_DIR="$ROOT_DIR/tests/fixtures"
IMAGE="${ADDONE_SQL_TEST_IMAGE:-public.ecr.aws/supabase/postgres:17.6.1.165}"
UP_TO="${ADDONE_SQL_TEST_MIGRATIONS_UP_TO:-}"
ONLY="${ADDONE_SQL_TEST_ONLY:-}"
VERBOSE="${ADDONE_SQL_TEST_VERBOSE:-0}"
CONTAINER="addone-sec-sql-tests-$$"
LOCAL_PASSWORD="local-test-only"
WORK_DIR="$(mktemp -d)"

cleanup() {
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

if ! command -v docker >/dev/null 2>&1; then
  echo "docker is required." >&2
  exit 2
fi

if [ ! -d "$TESTS_DIR" ]; then
  echo "No tests found at $TESTS_DIR" >&2
  exit 2
fi

psql_postgres() {
  docker exec -i "$CONTAINER" psql -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"
}

psql_admin() {
  docker exec -i -e PGPASSWORD="$LOCAL_PASSWORD" "$CONTAINER" \
    psql -h 127.0.0.1 -U supabase_admin -d postgres -v ON_ERROR_STOP=1 "$@"
}

echo "Starting throwaway Postgres ($IMAGE), no network..."
docker run -d \
  --name "$CONTAINER" \
  --network none \
  --cpus 2 \
  --memory 2g \
  --pids-limit 512 \
  --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_PASSWORD="$LOCAL_PASSWORD" \
  -v "$MIGRATIONS_DIR:/migrations:ro" \
  -v "$TESTS_DIR:/tests:ro" \
  -v "$FIXTURES_DIR:/fixtures:ro" \
  "$IMAGE" >/dev/null

# The image starts a temporary server for its own init scripts and restarts.
# Wait until the final server answers several times in a row.
ready_streak=0
for _ in $(seq 1 120); do
  if psql_postgres -Atqc "select 1 from pg_roles where rolname = 'authenticated'" </dev/null 2>/dev/null | grep -q 1; then
    ready_streak=$((ready_streak + 1))
    if [ "$ready_streak" -ge 3 ]; then
      break
    fi
  else
    ready_streak=0
  fi
  sleep 1
done

if [ "$ready_streak" -lt 3 ]; then
  echo "Postgres did not become ready." >&2
  docker logs "$CONTAINER" 2>&1 | tail -20 >&2
  exit 2
fi

echo "Creating stand-ins for Storage, Auth and Realtime..."
psql_admin -q >/dev/null 2>"$WORK_DIR/stubs.log" <<'SQL' || { echo "Could not create the stand-ins." >&2; cat "$WORK_DIR/stubs.log" >&2; exit 2; }
-- Storage: the real tables belong to the Storage service. These carry the
-- columns the migrations and tests use, row-level security, the same grants,
-- and the guard newer Storage versions put on direct deletes.
create schema if not exists storage;

create table if not exists storage.buckets (
  id text primary key,
  name text not null,
  owner uuid,
  public boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[],
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets(id),
  name text,
  owner uuid,
  owner_id text,
  metadata jsonb,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  unique (bucket_id, name)
);

alter table storage.buckets owner to postgres;
alter table storage.objects owner to postgres;
alter table storage.objects enable row level security;

create or replace function storage.foldername(name text)
returns text[]
language sql
immutable
as $$
  select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1];
$$;

create or replace function storage.protect_delete()
returns trigger
language plpgsql
as $$
begin
  if coalesce(current_setting('storage.allow_delete_query', true), 'false') <> 'true' then
    raise exception 'Direct deletion from storage tables is not allowed. Use the Storage API instead.';
  end if;
  return null;
end;
$$;

drop trigger if exists protect_objects_delete on storage.objects;
create trigger protect_objects_delete
before delete on storage.objects
for each statement execute function storage.protect_delete();

grant usage on schema storage to postgres, anon, authenticated, service_role;
grant all on all tables in schema storage to postgres, anon, authenticated, service_role;
grant execute on all functions in schema storage to postgres, anon, authenticated, service_role;

-- Auth: GoTrue is not running, so add the pieces of its schema that the
-- account deletion functions use.
alter table auth.users add column if not exists banned_until timestamptz;
alter table auth.users add column if not exists email_confirmed_at timestamptz;

create table if not exists auth.sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid
);

create table if not exists auth.mfa_amr_claims (
  id uuid primary key default gen_random_uuid(),
  session_id uuid,
  authentication_method text
);

create table if not exists auth.refresh_tokens (
  id bigserial primary key,
  user_id text
);

grant all on auth.sessions, auth.mfa_amr_claims, auth.refresh_tokens to postgres;

create or replace function auth.jwt()
returns jsonb
language sql
stable
as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb;
$$;

grant execute on function auth.jwt() to postgres, anon, authenticated, service_role;

-- Realtime: the table and the two functions that belong to its service. A message to an app is a row here.
create schema if not exists realtime;
create table if not exists realtime.messages (
  id uuid not null default gen_random_uuid(),
  topic text not null,
  extension text not null,
  payload jsonb,
  event text,
  private boolean default false,
  inserted_at timestamp not null default now()
);
alter table realtime.messages owner to postgres;
alter table realtime.messages enable row level security;

create or replace function realtime.topic()
returns text
language sql
stable
as $$
  select nullif(current_setting('realtime.topic', true), '')::text;
$$;

create or replace function realtime.send(payload jsonb, event text, topic text, private boolean default true)
returns void
language sql
as $$
  insert into realtime.messages (payload, event, topic, private, extension) values (payload, event, topic, private, 'broadcast');
$$;

grant usage on schema realtime to postgres, anon, authenticated, service_role;
grant select, insert on realtime.messages to postgres, anon, authenticated, service_role;
grant execute on all functions in schema realtime to postgres, anon, authenticated, service_role;
SQL

echo "Applying migrations..."
applied=0
while IFS= read -r migration; do
  version="${migration%%_*}"
  if [ -n "$UP_TO" ] && [ "$version" \> "$UP_TO" ]; then
    continue
  fi
  if ! psql_postgres -q -f "/migrations/$migration" </dev/null >"$WORK_DIR/migration.log" 2>&1; then
    echo "Migration failed: $migration" >&2
    tail -20 "$WORK_DIR/migration.log" >&2
    exit 2
  fi
  applied=$((applied + 1))
done < <(cd "$MIGRATIONS_DIR" && ls -1 -- *.sql | sort)

if [ -n "$UP_TO" ]; then
  echo "Applied $applied migrations (stopped at version $UP_TO)."
else
  echo "Applied $applied migrations."
fi

# The community is off by default (20261222100100). The tests cover it switched
# on; 73 switches it off itself and checks the default.
psql_postgres -q -c "do \$\$ begin
  if to_regprocedure('public.community_enabled()') is not null then
    update public.community_settings set community_enabled = true where id;
  end if;
end \$\$" </dev/null >/dev/null

echo "Running tests..."
failed=0
ran=0
while IFS= read -r test_file; do
  if [ -n "$ONLY" ] && [[ "$test_file" != *"$ONLY"* ]]; then
    continue
  fi
  ran=$((ran + 1))
  if [[ "$test_file" == *.sh ]]; then
    test_command=(env ADDONE_SQL_TEST_CONTAINER="$CONTAINER" bash "$TESTS_DIR/$test_file")
  else
    test_command=(psql_postgres -q -f "/tests/$test_file")
  fi
  if "${test_command[@]}" </dev/null >"$WORK_DIR/test.log" 2>&1; then
    echo "PASS  $test_file"
    if [ "$VERBOSE" = "1" ]; then
      sed 's/^/      /' "$WORK_DIR/test.log"
    fi
  else
    failed=$((failed + 1))
    echo "FAIL  $test_file"
    if [ "$VERBOSE" = "1" ]; then
      sed 's/^/      /' "$WORK_DIR/test.log"
    else
      # psql's own errors are lower case. No match must not end the run.
      { grep -iE "error|fatal" "$WORK_DIR/test.log" || true; } | head -3 | sed 's/^/      /'
    fi
  fi
done < <(cd "$TESTS_DIR" && ls -1 -- *.sql *.sh 2>/dev/null | sort)

echo
if [ "$ran" -eq 0 ]; then
  echo "No test files matched." >&2
  exit 2
fi

if [ "$failed" -gt 0 ]; then
  echo "$failed of $ran test file(s) failed."
  exit 1
fi

echo "All $ran test file(s) passed."
