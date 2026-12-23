import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, createECDH, createHash, createHmac } from "node:crypto";
import test, { after, before } from "node:test";

import { fixedPhoneCrypto, loadPairingModules } from "./setup-pairing-loader.mjs";

// Hotspot pairing `p256-commit-sas-v1` against the shared vectors
// (firmware/test/vectors/pairing_p256_commit_sas_v1.json). Part 1 recomputes the
// file from its inputs with node:crypto (the oracle); part 2 runs
// lib/setup/pairing.ts over the same values. firmware/test/host/run_pairing.sh
// checks the board's code against the same file.

let pairing;
let webcrypto;
let V;
let cleanup = async () => undefined;

before(async () => {
  const modules = await loadPairingModules();
  pairing = modules.pairing;
  webcrypto = modules.webcrypto;
  V = modules.vectors;
  cleanup = modules.cleanup;
});

after(async () => {
  await cleanup();
});

const H = (hex) => Buffer.from(hex, "hex");
const hex = (bytes) => Buffer.from(bytes).toString("hex");
const sha256 = (...parts) => createHash("sha256").update(Buffer.concat(parts)).digest();
const hmac = (key, ...parts) => createHmac("sha256", key).update(Buffer.concat(parts)).digest();
const ascii = (text) => Buffer.from(text, "ascii");
const b64 = (bytes) => Buffer.from(bytes).toString("base64url");

// --- Part 1: the oracle ------------------------------------------------------------------

test("oracle: every happy-path value follows from its inputs", () => {
  const h = V.happy;
  assert.equal(V.scheme, "p256-commit-sas-v1");
  const app = createECDH("prime256v1");
  app.setPrivateKey(H(h.app_private_hex));
  const board = createECDH("prime256v1");
  board.setPrivateKey(H(h.board_private_hex));
  assert.equal(hex(app.getPublicKey(null, "uncompressed")), h.app_pub_hex);
  assert.equal(hex(board.getPublicKey(null, "uncompressed")), h.board_pub_hex);
  assert.equal(h.board_random_hex, h.board_private_hex + h.nb_hex + h.pair_id_bytes_hex);
  assert.equal(Buffer.from(H(h.pair_id_bytes_hex)).toString("base64url"), h.pair_id);

  const commitInput = Buffer.concat([ascii(V.labels.commit), H(h.app_pub_hex), H(h.na_hex)]);
  assert.equal(hex(commitInput), h.commit_input_hex);
  assert.equal(hex(sha256(commitInput)), h.commit_hex);

  const uidPrefix = Buffer.concat([Buffer.from([h.hardware_uid.length]), ascii(h.hardware_uid)]);
  assert.equal(hex(uidPrefix), h.hardware_uid_prefix_hex);
  const t = Buffer.concat([uidPrefix, H(h.app_pub_hex), H(h.board_pub_hex), H(h.na_hex), H(h.nb_hex)]);
  assert.equal(t.length, 1 + h.hardware_uid.length + V.limits.transcript_base_bytes);
  assert.equal(hex(t), h.transcript_hex);
  assert.equal(hex(board.computeSecret(H(h.app_pub_hex))), h.z_hex);
  assert.equal(hex(app.computeSecret(H(h.board_pub_hex))), h.z_hex);

  assert.equal(hex(sha256(t)), h.salt_hex);
  assert.equal(hex(hmac(sha256(t), H(h.z_hex))), h.prk_hex);
  assert.equal(h.key_info_hex, hex(Buffer.concat([ascii(V.labels.key), Buffer.from([1])])));
  assert.equal(hex(hmac(H(h.prk_hex), H(h.key_info_hex))), h.k_hex);

  const sas = sha256(ascii(V.labels.sas), t);
  assert.equal(hex(Buffer.concat([ascii(V.labels.sas), t])), h.sas_input_hex);
  assert.equal(hex(sas), h.sas_digest_hex);
  assert.equal(sas.readUInt32BE(0), h.code_u32);
  assert.equal(h.code, h.code_u32 % 100000);
  assert.equal(h.code_text, String(h.code).padStart(5, "0"));
  assert.equal(h.code_text.length, V.limits.code_digits);

  assert.equal(h.aad_hex, hex(Buffer.concat([ascii(V.labels.aad), ascii(h.pair_id)])));
  const decipher = createDecipheriv("aes-256-gcm", H(h.k_hex), H(h.gcm_nonce_hex), { authTagLength: 16 });
  decipher.setAAD(H(h.aad_hex));
  const ct = H(h.ct_with_tag_hex);
  decipher.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([decipher.update(ct.subarray(0, ct.length - 16)), decipher.final()]);
  assert.equal(plain.toString("utf8"), h.plaintext);
  assert.equal(hex(ct.subarray(ct.length - 16)), h.tag_hex);
  assert.equal(JSON.parse(h.plaintext).schema_version, 1);

  const bodies = h.bodies;
  assert.deepEqual(bodies.pair_request, { commit: h.commit_b64 });
  assert.deepEqual(bodies.pair_answer, { board_pub: h.board_pub_b64, nb: h.nb_b64, pair_id: h.pair_id });
  assert.deepEqual(bodies.reveal_request, { app_pub: h.app_pub_b64, na: h.na_b64, pair_id: h.pair_id });
  assert.deepEqual(bodies.session_request, { ct: h.ct_b64, nonce: h.gcm_nonce_b64, pair_id: h.pair_id, schema_version: 2 });
  for (const [b64, hx] of [
    [h.commit_b64, h.commit_hex],
    [h.app_pub_b64, h.app_pub_hex],
    [h.board_pub_b64, h.board_pub_hex],
    [h.na_b64, h.na_hex],
    [h.nb_b64, h.nb_hex],
    [h.gcm_nonce_b64, h.gcm_nonce_hex],
    [h.ct_b64, h.ct_with_tag_hex],
  ]) {
    assert.equal(Buffer.from(b64, "base64url").toString("hex"), hx);
    assert.ok(!b64.includes("="));
  }
});

test("oracle: codes, attacker legs and refused sessions", () => {
  for (const item of V.codes) {
    const value = sha256(ascii(V.labels.sas), H(item.transcript_hex)).readUInt32BE(0) % 100000;
    assert.equal(String(value).padStart(5, "0"), item.code_text);
  }
  assert.ok(V.codes.some((item) => item.code_text.startsWith("0")));

  const m = V.mitm;
  const code = (t) => String(sha256(ascii(V.labels.sas), H(t)).readUInt32BE(0) % 100000).padStart(5, "0");
  assert.equal(code(m.board_leg_transcript_hex), m.board_leg_code_text);
  assert.equal(code(m.phone_leg_transcript_hex), m.phone_leg_code_text);
  assert.notEqual(m.board_leg_code_text, m.phone_leg_code_text);
  assert.equal(
    m.attacker_board_side_commit_hex,
    hex(sha256(ascii(V.labels.commit), H(m.attacker_board_side_pub_hex), H(m.attacker_board_side_na_hex))),
  );

  for (const item of V.bad_sessions) {
    const ct = H(item.ct_with_tag_hex);
    let opened = true;
    try {
      const nonce = H(item.nonce_hex);
      if (nonce.length !== 12 || ct.length <= 16) throw new Error("shape");
      const decipher = createDecipheriv("aes-256-gcm", H(V.happy.k_hex), nonce, { authTagLength: 16 });
      decipher.setAAD(H(V.happy.aad_hex));
      decipher.setAuthTag(ct.subarray(ct.length - 16));
      decipher.update(ct.subarray(0, ct.length - 16));
      decipher.final();
    } catch {
      opened = false;
    }
    assert.equal(opened, false, item.name);
  }

  for (const item of V.bad_reveals) {
    const commit = hex(sha256(ascii(V.labels.commit), H(item.app_pub_hex), H(item.na_hex)));
    assert.notEqual(commit, V.happy.commit_hex, item.name);
  }

  // Another board ID changes both the code and the key.
  const u = V.uid_binding;
  const tOther = Buffer.concat([
    Buffer.from([u.hardware_uid.length]),
    ascii(u.hardware_uid),
    H(V.happy.app_pub_hex),
    H(V.happy.board_pub_hex),
    H(V.happy.na_hex),
    H(V.happy.nb_hex),
  ]);
  assert.equal(hex(tOther), u.transcript_hex);
  assert.equal(code(u.transcript_hex), u.code_text);
  assert.equal(hex(hmac(hmac(sha256(tOther), H(V.happy.z_hex)), H(V.happy.key_info_hex))), u.k_hex);
  assert.notEqual(u.code_text, V.happy.code_text);

  // The non-canonical point: node itself refuses x + p but takes its canonical twin.
  const nonCanonical = V.invalid_points.find((point) => point.name.startsWith("x + p"));
  assert.ok(nonCanonical);
  const board = createECDH("prime256v1");
  board.setPrivateKey(H(V.happy.board_private_hex));
  assert.throws(() => board.computeSecret(H(nonCanonical.hex)));
  assert.equal(board.computeSecret(H(V.small_x_valid_point_hex)).length, 32);

  // The scalar redraw case starts with n and 0.
  const redraw = H(V.keygen_redraw.board_random_hex);
  assert.equal(hex(redraw.subarray(0, 32)), "ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
  assert.ok(redraw.subarray(32, 64).every((byte) => byte === 0));
  assert.equal(hex(redraw.subarray(64, 96)), V.happy.board_private_hex);

  // node:crypto agrees with the vector's seal under another nonce too (sanity).
  const cipher = createCipheriv("aes-256-gcm", H(V.happy.k_hex), Buffer.alloc(12), { authTagLength: 16 });
  cipher.setAAD(H(V.happy.aad_hex));
  cipher.update(Buffer.from("x"));
  cipher.final();
  assert.equal(cipher.getAuthTag().length, 16);
});

// --- Part 2: lib/setup/pairing.ts ---------------------------------------------------------------

test("constants and wire tables match the vectors", () => {
  assert.equal(pairing.PAIRING_SCHEME, V.scheme);
  const { statusKey, statusMac, ...rest } = pairing.PAIRING_LABELS;
  assert.deepEqual({ ...rest, status_key: statusKey, status_mac: statusMac }, V.labels);
  assert.equal(pairing.POINT_BYTES, V.limits.point_bytes);
  assert.equal(pairing.COORDINATE_BYTES, V.limits.coordinate_bytes);
  assert.equal(pairing.NONCE_BYTES, V.limits.nonce_bytes);
  assert.equal(pairing.GCM_NONCE_BYTES, V.limits.gcm_nonce_bytes);
  assert.equal(pairing.TAG_BYTES, V.limits.tag_bytes);
  assert.equal(pairing.PAIR_ID_CHARS, V.limits.pair_id_chars);
  assert.equal(pairing.TRANSCRIPT_BASE_BYTES, V.limits.transcript_base_bytes);
  assert.equal(pairing.MAX_HARDWARE_UID_BYTES, V.limits.max_hardware_uid_bytes);
  assert.equal(pairing.PAIR_BUDGET, V.limits.pair_budget);
  assert.equal(pairing.PAIR_INTERVAL_MS, V.limits.pair_interval_ms);
  assert.equal(pairing.CODE_DIGITS, V.limits.code_digits);
  assert.equal(pairing.CODE_MODULUS, 10 ** V.limits.code_digits);
  assert.equal(pairing.INTERRUPTED_MS, V.limits.interrupted_ms);
  assert.equal(V.limits.grant_window_ms, undefined); // no lapse
  assert.equal("GRANT_WINDOW_MS" in pairing, false);
  assert.equal(pairing.MAX_FAILED_OPENS, V.limits.max_failed_opens);
  assert.equal(pairing.MAX_PLAINTEXT_BYTES, V.limits.max_plaintext_bytes);
  assert.equal(pairing.REVEAL_WINDOW_MS, V.limits.reveal_window_ms);
  assert.equal(pairing.PRESS_WINDOW_MS, V.limits.press_window_ms);
  assert.equal(pairing.PRESS_GUARD_MS, V.limits.press_guard_ms);
  assert.equal(pairing.SEND_WINDOW_MS, V.limits.send_window_ms);
  assert.deepEqual({ ...pairing.PAIR_ERRORS }, V.wire.errors);
  assert.deepEqual([...pairing.PAIR_STATUSES].sort(), [...V.wire.statuses].sort());
});

test("base64url is strict and canonical", () => {
  for (const item of V.base64url.valid) {
    assert.equal(pairing.base64urlEncode(H(item.hex)), item.text);
    assert.equal(hex(pairing.base64urlDecode(item.text)), item.hex);
  }
  for (const text of V.base64url.invalid) {
    assert.equal(pairing.base64urlDecode(text), null, JSON.stringify(text));
  }
  assert.equal(pairing.base64urlDecode("AAé"), null);
  assert.ok(pairing.isPairId(V.happy.pair_id));
  for (const id of ["", "short", V.happy.pair_id.slice(1), `${V.happy.pair_id}A`, `${V.happy.pair_id.slice(0, 21)}x`]) {
    assert.equal(pairing.isPairId(id), false, id);
  }
});

test("point check refuses every invalid point and accepts the vector keys", () => {
  assert.ok(pairing.isValidP256Point(H(V.happy.app_pub_hex)));
  assert.ok(pairing.isValidP256Point(H(V.happy.board_pub_hex)));
  assert.ok(pairing.isValidP256Point(H(V.mitm.attacker_phone_side_pub_hex)));
  for (const point of V.invalid_points) {
    assert.equal(pairing.isValidP256Point(new Uint8Array(H(point.hex))), false, point.name);
  }
  assert.equal(pairing.isValidP256Point("04"), false);
  assert.ok(pairing.isValidP256Point(new Uint8Array(H(V.small_x_valid_point_hex))));
});

test("every derivation matches the vectors through the WebCrypto port", async () => {
  const crypto = webcrypto.createWebCryptoPairingCrypto();
  const h = V.happy;
  const appPub = new Uint8Array(H(h.app_pub_hex));
  const boardPub = new Uint8Array(H(h.board_pub_hex));
  const na = new Uint8Array(H(h.na_hex));
  const nb = new Uint8Array(H(h.nb_hex));

  assert.equal(hex(await pairing.computeCommitment(crypto, appPub, na)), h.commit_hex);
  const t = pairing.buildTranscript(h.hardware_uid, appPub, boardPub, na, nb);
  assert.equal(hex(t), h.transcript_hex);
  assert.equal(hex(await pairing.deriveSessionKey(crypto, new Uint8Array(H(h.z_hex)), t)), h.k_hex);
  assert.equal(pairing.formatCode(await pairing.deriveCode(crypto, t)), h.code_text);
  assert.equal(hex(pairing.buildAad(h.pair_id)), h.aad_hex);
  const tOther = pairing.buildTranscript(V.uid_binding.hardware_uid, appPub, boardPub, na, nb);
  assert.equal(hex(tOther), V.uid_binding.transcript_hex);
  assert.equal(pairing.formatCode(await pairing.deriveCode(crypto, tOther)), V.uid_binding.code_text);
  assert.equal(hex(await pairing.deriveSessionKey(crypto, new Uint8Array(H(h.z_hex)), tOther)), V.uid_binding.k_hex);
  assert.throws(() => pairing.buildTranscript("", appPub, boardPub, na, nb), RangeError);
  assert.throws(() => pairing.buildTranscript("A".repeat(65), appPub, boardPub, na, nb), RangeError);
  assert.throws(() => pairing.buildTranscript("AK 1", appPub, boardPub, na, nb), RangeError);
  for (const item of V.codes) {
    assert.equal(pairing.formatCode(await pairing.deriveCode(crypto, new Uint8Array(H(item.transcript_hex)))), item.code_text);
  }
  const ct = await crypto.aesGcmSeal(
    new Uint8Array(H(h.k_hex)),
    new Uint8Array(H(h.gcm_nonce_hex)),
    new Uint8Array(H(h.aad_hex)),
    new TextEncoder().encode(h.plaintext),
  );
  assert.equal(hex(ct), h.ct_with_tag_hex);
});

test("the phone builds exactly the vector's bodies and code", async () => {
  const h = V.happy;
  const sm = V.status_mac;
  const crypto = await fixedPhoneCrypto(webcrypto, V, [H(h.na_hex), H(sm.nonce_hex), H(sm.nonce_hex), H(h.gcm_nonce_hex)]);
  let now = 50_000;
  const phone = new pairing.PhonePairing({ crypto, hardwareUid: h.hardware_uid, now: () => now });

  assert.deepEqual(await phone.start(), h.bodies.pair_request);
  assert.equal(phone.code, null);
  assert.deepEqual(await phone.acceptPairAnswer(h.bodies.pair_answer), h.bodies.reveal_request);
  assert.equal(phone.code, null); // not before the board accepted the reveal
  now += 400;
  phone.revealAccepted();
  assert.equal(phone.code, h.code_text);
  now += pairing.MATCH_ENABLE_MS;
  phone.confirmDigitsMatch(); // the person tapped "They match"
  const pendingPoll = phone.beginStatusPoll();
  assert.deepEqual(pendingPoll.query, { nonce: b64(H(sm.nonce_hex)), pair_id: h.pair_id });
  await phone.onStatus({ mac: sm.pending_mac_b64, pair_id: h.pair_id, status: "pending" }, pendingPoll);
  assert.equal(phone.state.name, "awaiting_press");
  assert.equal(phone.mayPress, true);
  now += 7_000;
  const confirmedPoll = phone.beginStatusPoll();
  await phone.onStatus({ mac: sm.confirmed_mac_b64, pair_id: h.pair_id, status: "confirmed" }, confirmedPoll);
  assert.equal(phone.state.name, "confirmed");
  assert.deepEqual(await phone.sealSession(h.plaintext), h.bodies.session_request);
  assert.deepEqual(phone.state, { name: "sent", pairId: h.pair_id });
  assert.ok(phone.secretsWiped());
});

test("the phone's code differs from the board's under a relaying attacker", async () => {
  // The attacker answers the phone with its own key and nonce (vectors.mitm);
  // the board shows the board-leg code.
  const crypto = await fixedPhoneCrypto(webcrypto, V, [H(V.happy.na_hex)]);
  const phone = new pairing.PhonePairing({ crypto, hardwareUid: V.happy.hardware_uid, now: () => 0 });
  await phone.start();
  const m = V.mitm;
  await phone.acceptPairAnswer({
    board_pub: H(m.attacker_phone_side_pub_hex).toString("base64url"),
    nb: H(m.attacker_phone_side_nb_hex).toString("base64url"),
    pair_id: V.happy.pair_id,
  });
  phone.revealAccepted();
  assert.equal(phone.code, m.phone_leg_code_text);
  assert.notEqual(phone.code, m.board_leg_code_text);
});

test("WebCrypto keys are generated non-extractable", async () => {
  const crypto = webcrypto.createWebCryptoPairingCrypto();
  const pair = await crypto.generateKeyPair();
  assert.equal(pair.privateKey.extractable, false);
  assert.equal(pair.privateKey.type, "private");
  assert.deepEqual(pair.privateKey.usages, ["deriveBits"]);
  await assert.rejects(globalThis.crypto.subtle.exportKey("jwk", pair.privateKey));
  assert.ok(pairing.isValidP256Point(pair.publicKey));
});

test("status MAC: k_status and the MACs match the vectors on the oracle and the phone", async () => {
  const sm = V.status_mac;
  const h = V.happy;
  const prk = hmac(sha256(H(h.transcript_hex)), H(h.z_hex));
  const kStatus = hmac(prk, Buffer.concat([ascii(V.labels.status_key), Buffer.from([1])]));
  assert.equal(hex(kStatus), sm.k_status_hex);
  assert.notEqual(sm.k_status_hex, h.k_hex);
  const input = Buffer.concat([ascii(V.labels.status_mac), ascii(sm.pair_id), ascii("pending"), H(sm.nonce_hex)]);
  assert.equal(hex(input), sm.pending_input_hex);
  assert.equal(hex(hmac(kStatus, input)), sm.pending_mac_hex);

  assert.equal(pairing.PAIRING_LABELS.statusKey, V.labels.status_key);
  assert.equal(pairing.PAIRING_LABELS.statusMac, V.labels.status_mac);
  const crypto = webcrypto.createWebCryptoPairingCrypto();
  const k = await pairing.deriveStatusKey(crypto, new Uint8Array(H(h.z_hex)), new Uint8Array(H(h.transcript_hex)));
  assert.equal(hex(k), sm.k_status_hex);
  const nonce = new Uint8Array(H(sm.nonce_hex));
  assert.equal(hex(await pairing.computeStatusMac(crypto, k, sm.pair_id, "pending", nonce)), sm.pending_mac_hex);
  assert.equal(hex(await pairing.computeStatusMac(crypto, k, sm.pair_id, "confirmed", nonce)), sm.confirmed_mac_hex);
  const other = new Uint8Array(H(sm.other_nonce_hex));
  assert.equal(hex(await pairing.computeStatusMac(crypto, k, sm.pair_id, "pending", other)), sm.pending_other_nonce_mac_hex);
  assert.equal(sm.pending_mac_b64, b64(H(sm.pending_mac_hex)));
});
