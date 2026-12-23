import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Recomputes firmware/test/vectors/identity_proof_v1.json from its inputs with
// node:crypto (scheme hmac-sha256-v1, Docs/plans/r2-board-identity-design.md
// section 2). The same file feeds supabase/tests/security/10_identity_vectors.sql
// and the firmware host tests, so the three implementations agree byte for byte.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VECTORS = JSON.parse(
  await readFile(path.join(ROOT, "firmware/test/vectors/identity_proof_v1.json"), "utf8"),
);

const sha256 = (bytes) => createHash("sha256").update(bytes).digest();
const hmacSha256 = (key, bytes) => createHmac("sha256", key).update(bytes).digest();

// Encoding rules, written to reject rather than repair.
const UID = /^[A-Z0-9_]{6,40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const EPOCH = /^(0|[1-9][0-9]{0,9})$/;
const isCleanToken = (value) =>
  typeof value === "string" && /^[\x21-\x7e]([\x20-\x7e]*[\x21-\x7e])?$/.test(value);

function deriveProofKey(root, env) {
  return hmacSha256(root, Buffer.from(`addone/cloud-proof/v1/${env}`, "ascii"));
}

function uidFromProofKey(key) {
  const digest = sha256(Buffer.concat([Buffer.from("addone-uid-v1\n", "ascii"), key]));
  return `AK_${digest.subarray(0, 12).toString("hex").toUpperCase()}`;
}

function buildClaimMessage({ hardwareUid, claimToken, deviceAuthToken, resetEpochText }) {
  if (!UID.test(hardwareUid)) return null;
  if (!isCleanToken(claimToken) || !isCleanToken(deviceAuthToken)) return null;
  if (!EPOCH.test(resetEpochText) || Number(resetEpochText) > 4294967295) return null;
  const tokenHash = sha256(Buffer.from(deviceAuthToken, "ascii")).toString("hex");
  return ["addone-claim-v1", hardwareUid, claimToken, tokenHash, resetEpochText].join("\n");
}

function keyFromHex(hex) {
  return typeof hex === "string" && HEX64.test(hex) ? Buffer.from(hex, "hex") : null;
}

// What the server does: canonical encoding of the epoch, strict formats,
// fixed-length comparison.
function proofIsValid({ keyHex, hardwareUid, claimToken, deviceAuthToken, resetEpoch, proof }) {
  const key = keyFromHex(keyHex);
  if (!key || typeof proof !== "string" || !HEX64.test(proof)) return false;
  const message = buildClaimMessage({
    hardwareUid,
    claimToken,
    deviceAuthToken,
    resetEpochText: String(resetEpoch),
  });
  if (message === null) return false;
  const expected = hmacSha256(key, Buffer.from(message, "ascii"));
  const given = Buffer.from(proof, "hex");
  let diff = 0;
  for (let i = 0; i < 32; i += 1) diff |= expected[i] ^ given[i];
  return diff === 0;
}

const root = Buffer.from(VECTORS.root_hex, "hex");

test("root is 32 bytes and the scheme is hmac-sha256-v1", () => {
  assert.equal(root.length, 32);
  assert.equal(VECTORS.scheme, "hmac-sha256-v1");
});

for (const env of ["prod", "dev"]) {
  test(`proof key and ID for ${env}`, () => {
    const key = deriveProofKey(root, env);
    assert.equal(key.toString("hex"), VECTORS.environments[env].k_hex);
    assert.equal(uidFromProofKey(key), VECTORS.environments[env].uid);
    assert.equal(VECTORS.environments[env].uid.length, 27);
  });
}

test("prod and dev give different keys and IDs", () => {
  assert.notEqual(VECTORS.environments.prod.k_hex, VECTORS.environments.dev.k_hex);
  assert.notEqual(VECTORS.environments.prod.uid, VECTORS.environments.dev.uid);
});

test("token hash is lower-case hex SHA-256 of the device auth token", () => {
  const { claim } = VECTORS;
  assert.equal(sha256(Buffer.from(claim.device_auth_token, "ascii")).toString("hex"), claim.token_hash);
});

test("claim messages and proofs for reset counters 0, 1 and 4294967295", () => {
  const { claim } = VECTORS;
  assert.deepEqual(
    claim.cases.map((c) => c.reset_epoch),
    [0, 1, 4294967295],
  );
  const key = Buffer.from(VECTORS.environments[claim.environment].k_hex, "hex");
  for (const c of claim.cases) {
    const message = buildClaimMessage({
      hardwareUid: claim.hardware_uid,
      claimToken: claim.claim_token,
      deviceAuthToken: claim.device_auth_token,
      resetEpochText: String(c.reset_epoch),
    });
    assert.equal(message, c.claim_msg);
    assert.ok(!message.endsWith("\n"), "no trailing LF");
    assert.equal(sha256(Buffer.from(message, "ascii")).toString("hex"), c.claim_msg_sha256);
    assert.equal(hmacSha256(key, Buffer.from(message, "ascii")).toString("hex"), c.proof);
    assert.ok(
      proofIsValid({
        keyHex: VECTORS.environments[claim.environment].k_hex,
        hardwareUid: claim.hardware_uid,
        claimToken: claim.claim_token,
        deviceAuthToken: claim.device_auth_token,
        resetEpoch: c.reset_epoch,
        proof: c.proof,
      }),
    );
  }
});

test("the dev key does not prove a prod claim", () => {
  const { claim } = VECTORS;
  assert.equal(
    proofIsValid({
      keyHex: VECTORS.environments.dev.k_hex,
      hardwareUid: claim.hardware_uid,
      claimToken: claim.claim_token,
      deviceAuthToken: claim.device_auth_token,
      resetEpoch: 0,
      proof: claim.cases[0].proof,
    }),
    false,
  );
});

test("the listed malformed cases are rejected", () => {
  const names = VECTORS.must_reject.map((c) => c.name).sort();
  assert.deepEqual(names, [
    "claim_token_trailing_space",
    "device_auth_token_leading_space",
    "proof_63_characters",
    "reset_epoch_leading_zero",
    "upper_case_hex_key",
    "upper_case_hex_proof",
  ]);

  const prodKey = VECTORS.environments.prod.k_hex;
  for (const c of VECTORS.must_reject) {
    if (c.name === "upper_case_hex_key") {
      assert.equal(keyFromHex(c.identity_key), null, c.name);
      assert.equal(c.identity_key.toLowerCase(), prodKey);
      continue;
    }
    if (c.name === "reset_epoch_leading_zero") {
      assert.equal(
        buildClaimMessage({
          hardwareUid: c.hardware_uid,
          claimToken: c.claim_token,
          deviceAuthToken: c.device_auth_token,
          resetEpochText: c.reset_epoch_text,
        }),
        null,
        c.name,
      );
    }
    assert.equal(
      proofIsValid({
        keyHex: prodKey,
        hardwareUid: c.hardware_uid,
        claimToken: c.claim_token,
        deviceAuthToken: c.device_auth_token,
        resetEpoch: c.reset_epoch,
        proof: c.identity_proof,
      }),
      false,
      c.name,
    );
  }
});

test("whitespace cases carry a proof a trimming server would have accepted", () => {
  // Guards the vectors themselves: these proofs are real HMACs over the
  // untrimmed values, so only a server that refuses to trim rejects them.
  const key = Buffer.from(VECTORS.environments.prod.k_hex, "hex");
  for (const name of ["claim_token_trailing_space", "device_auth_token_leading_space"]) {
    const c = VECTORS.must_reject.find((entry) => entry.name === name);
    const tokenHash = sha256(Buffer.from(c.device_auth_token, "ascii")).toString("hex");
    const raw = ["addone-claim-v1", c.hardware_uid, c.claim_token, tokenHash, String(c.reset_epoch)].join("\n");
    assert.equal(hmacSha256(key, Buffer.from(raw, "ascii")).toString("hex"), c.identity_proof, name);
  }
  const zero = VECTORS.must_reject.find((entry) => entry.name === "reset_epoch_leading_zero");
  const tokenHash = sha256(Buffer.from(zero.device_auth_token, "ascii")).toString("hex");
  const raw = ["addone-claim-v1", zero.hardware_uid, zero.claim_token, tokenHash, zero.reset_epoch_text].join("\n");
  assert.equal(hmacSha256(key, Buffer.from(raw, "ascii")).toString("hex"), zero.identity_proof);
});
