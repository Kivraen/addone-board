import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const migrationsDir = path.resolve("supabase/migrations");
const replacementHardwareMessage =
  "Recovery only works on the current device. Use onboarding for replacement hardware.";

async function loadT086Migration() {
  const files = await readdir(migrationsDir);
  const migrationName = files
    .filter((file) => /^\d+_t086_backend_security_pr_consolidation\.sql$/.test(file))
    .sort()
    .at(-1);

  assert.ok(migrationName, "missing T-086 forward migration");

  return {
    migrationName,
    source: await readFile(path.join(migrationsDir, migrationName), "utf8"),
  };
}

function extractFunction(source, signatureStart) {
  const start = source.indexOf(signatureStart);
  assert.notEqual(start, -1, `missing function ${signatureStart}`);

  const bodyStart = source.indexOf("as $$", start);
  assert.notEqual(bodyStart, -1, `missing function body for ${signatureStart}`);

  const end = source.indexOf("$$;", bodyStart);
  assert.notEqual(end, -1, `missing function terminator for ${signatureStart}`);

  return source.slice(start, end);
}

test("T-086 migration preserves recovery sessions on hardware mismatch and fails safely", async () => {
  const { source } = await loadT086Migration();
  const redeemFunction = extractFunction(source, "create or replace function public.redeem_device_onboarding_claim(");
  const recoveryGuardStart = redeemFunction.indexOf(
    "if current_session.flow_kind = 'recovery' and current_session.expected_device_id is not null then",
  );
  assert.notEqual(recoveryGuardStart, -1, "missing recovery expected-device guard");

  const recoveryGuard = redeemFunction.slice(recoveryGuardStart, redeemFunction.indexOf("claimed_device :=", recoveryGuardStart));
  assert.match(recoveryGuard, /status = 'failed'/);
  assert.ok(recoveryGuard.includes(replacementHardwareMessage));
  assert.match(recoveryGuard, /return current_session;/);
  assert.equal(recoveryGuard.includes("flow_kind = 'onboarding'"), false);
  assert.equal(recoveryGuard.includes("expected_device_id = null"), false);
});

test("T-086 migration only initializes a missing device auth token hash during claim redemption", async () => {
  const { source } = await loadT086Migration();
  const redeemFunction = extractFunction(source, "create or replace function public.redeem_device_onboarding_claim(");
  const tokenUpdateStart = redeemFunction.indexOf("if normalized_device_auth_token is not null then");
  assert.notEqual(tokenUpdateStart, -1, "missing device auth token update block");

  const tokenUpdate = redeemFunction.slice(tokenUpdateStart, redeemFunction.indexOf("update public.device_onboarding_sessions", tokenUpdateStart));
  assert.match(
    tokenUpdate,
    /set\s+device_auth_token_hash\s*=\s*coalesce\(\s*devices\.device_auth_token_hash,\s*public\.hash_claim_token\(normalized_device_auth_token\)\s*\)/s,
  );
});

test("T-086 migration does not allow caller-supplied reset_epoch alone to transfer ownership", async () => {
  const { source } = await loadT086Migration();
  const claimFunction = extractFunction(source, "create or replace function public.claim_device_for_user(");

  assert.match(
    claimFunction,
    /if current_owner_user_id is not null\s+and current_owner_user_id <> p_owner_user_id\s+and not reported_reset_transfer_reassignment then\s+raise exception 'Device is already claimed by another owner\.';/s,
  );
  assert.match(
    claimFunction,
    /requires_transfer_reassignment :=\s+reported_reset_transfer_reassignment\s+and current_owner_user_id is not null\s+and current_owner_user_id <> p_owner_user_id;/s,
  );
  assert.match(
    claimFunction,
    /same_owner_reset_recovery :=\s+\(requested_reset_epoch > claimed_device\.reset_epoch or reported_same_owner_reset_recovery\)\s+and current_owner_user_id = p_owner_user_id;/s,
  );
  assert.equal(
    claimFunction.includes(
      "requires_transfer_reassignment :=\n    (requested_reset_epoch > claimed_device.reset_epoch or reported_reset_transfer_reassignment)",
    ),
    false,
  );
});
