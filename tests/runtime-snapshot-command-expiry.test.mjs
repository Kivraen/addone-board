import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  new URL("../supabase/migrations/20260731195000_expire_stale_runtime_snapshot_commands.sql", import.meta.url),
  "utf8",
);

test("expires only stale observational runtime snapshot commands", () => {
  assert.match(migration, /where kind = 'request_runtime_snapshot'/);
  assert.match(migration, /status in \('queued', 'delivered'\)/);
  assert.match(migration, /requested_at <= now\(\) - interval '10 minutes'/);
  assert.doesNotMatch(migration, /kind in \(/);
  assert.doesNotMatch(migration, /delete from public\.device_commands/);
});

test("records an explicit terminal cancellation reason", () => {
  assert.match(migration, /status = 'cancelled'/);
  assert.match(
    migration,
    /Runtime snapshot request expired after 10 minutes without acknowledgement\./,
  );
});

test("schedules idempotent minute-level cleanup", () => {
  assert.match(migration, /where jobname = 'addone-cancel-expired-runtime-snapshot-commands'/);
  assert.match(migration, /perform cron\.unschedule\(existing_job\)/);
  assert.match(migration, /select cron\.schedule\(/);
  assert.match(migration, /'\* \* \* \* \*'/);
  assert.match(migration, /select public\.cancel_expired_runtime_snapshot_commands\(\)/);
});

test("keeps the lifecycle helper cron and service-role only", () => {
  assert.match(migration, /security definer/);
  assert.match(migration, /set search_path = public/);
  assert.match(
    migration,
    /revoke execute on function public\.cancel_expired_runtime_snapshot_commands\(\) from anon, authenticated/,
  );
  assert.match(
    migration,
    /grant execute on function public\.cancel_expired_runtime_snapshot_commands\(\) to service_role/,
  );
});
