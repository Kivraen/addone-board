// Writes firmware/test/vectors/pairing_p256_commit_sas_v1.json with node:crypto
// only (an oracle independent of firmware/src/pairing_core.* and
// lib/setup/pairing.ts). Deterministic: run it again and the file must not change.
//   node firmware/test/vectors/generate_pairing_p256_commit_sas_v1.mjs
// Test data only: every key here is public and must never be used for real.

import { createCipheriv, createECDH, createHash, createHmac } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), "pairing_p256_commit_sas_v1.json");

const LABELS = {
  aad: "addone-ap-session-v2",
  commit: "addone-pair-commit-v1",
  key: "addone-ap-key-v1",
  sas: "addone-sas-v1",
  status_key: "addone-ap-status-v1",
  status_mac: "addone-pair-status-v1",
};

const P = Buffer.from("ffffffff00000001000000000000000000000000ffffffffffffffffffffffff", "hex");
const N = Buffer.from("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551", "hex");

const sha256 = (...parts) => createHash("sha256").update(Buffer.concat(parts)).digest();
const hmac = (key, ...parts) => createHmac("sha256", key).update(Buffer.concat(parts)).digest();
const ascii = (text) => Buffer.from(text, "ascii");
const hex = (bytes) => Buffer.from(bytes).toString("hex");
const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
const seq = (start, length) => Buffer.from(Array.from({ length }, (_, i) => (start + i) & 0xff));

function scalar(label) {
  const d = sha256(ascii(`addone pairing test vector ${label}`));
  if (d.compare(N) >= 0 || d.equals(Buffer.alloc(32))) throw new Error("scalar out of range");
  return d;
}

function keyPair(d) {
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(d);
  return { ecdh, pub: ecdh.getPublicKey(null, "uncompressed"), priv: d };
}

const commitment = (appPub, na) => sha256(ascii(LABELS.commit), appPub, na);
// T = len(uid) (1 byte) || uid || app_pub || board_pub || Na || Nb
const UID = "AK_97D32912D195EDB9315B1824"; // public test ID (identity_proof_v1.json)
const uidPrefix = (uid) => Buffer.concat([Buffer.from([Buffer.byteLength(uid, "ascii")]), ascii(uid)]);
const transcript = (appPub, boardPub, na, nb, uid = UID) => Buffer.concat([uidPrefix(uid), appPub, boardPub, na, nb]);
function sessionKey(z, t) {
  const salt = sha256(t);
  const prk = hmac(salt, z);
  const info = Buffer.concat([ascii(LABELS.key), Buffer.from([0x01])]);
  return { info, k: hmac(prk, info), prk, salt };
}
function code(t) {
  const sasInput = Buffer.concat([ascii(LABELS.sas), t]);
  const digest = sha256(sasInput);
  const value = digest.readUInt32BE(0);
  return { digest, sasInput, text: String(value % 100000).padStart(5, "0"), u32: value, value: value % 100000 };
}
const aad = (pairId) => Buffer.concat([ascii(LABELS.aad), ascii(pairId)]);
function seal(k, nonce, aadBytes, plaintext) {
  const cipher = createCipheriv("aes-256-gcm", k, nonce, { authTagLength: 16 });
  cipher.setAAD(aadBytes);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { ct, tag: cipher.getAuthTag() };
}

// --- Happy path ---------------------------------------------------------------------

const app = keyPair(scalar("app"));
const board = keyPair(scalar("board"));
const na = seq(0xa0, 16);
const nb = seq(0xb0, 16);
const pairIdBytes = seq(0xc0, 16);
const pairId = b64(pairIdBytes);
const gcmNonce = seq(0xd0, 12);
const plaintext = JSON.stringify({
  schema_version: 1,
  claim_token: "test-claim-token-not-real-0123456789",
  onboarding_session_id: "3f2b8c1a-9d4e-4b6f-8a21-0c5d7e9f1a2b",
  wifi_ssid: "Test Network",
  wifi_password: "test-password-not-real",
  hardware_profile_hint: "addone-v1",
});

const commit = commitment(app.pub, na);
const t = transcript(app.pub, board.pub, na, nb);
const zBoard = board.ecdh.computeSecret(app.pub);
const zApp = app.ecdh.computeSecret(board.pub);
if (!zBoard.equals(zApp)) throw new Error("ECDH disagrees");
const derived = sessionKey(zBoard, t);
const sas = code(t);
const aadBytes = aad(pairId);
const sealed = seal(derived.k, gcmNonce, aadBytes, Buffer.from(plaintext, "utf8"));
const ctWithTag = Buffer.concat([sealed.ct, sealed.tag]);

const happy = {
  aad_hex: hex(aadBytes),
  app_private_hex: hex(app.priv),
  app_pub_b64: b64(app.pub),
  app_pub_hex: hex(app.pub),
  board_private_hex: hex(board.priv),
  board_pub_b64: b64(board.pub),
  board_pub_hex: hex(board.pub),
  // What the board's Random port yields for this pair request, in order:
  // scalar (32), Nb (16), pair_id bytes (16).
  board_random_hex: hex(Buffer.concat([board.priv, nb, pairIdBytes])),
  bodies: {
    pair_answer: { board_pub: b64(board.pub), nb: b64(nb), pair_id: pairId },
    pair_request: { commit: b64(commit) },
    reveal_request: { app_pub: b64(app.pub), na: b64(na), pair_id: pairId },
    session_request: { ct: b64(ctWithTag), nonce: b64(gcmNonce), pair_id: pairId, schema_version: 2 },
  },
  code: sas.value,
  code_text: sas.text,
  code_u32: sas.u32,
  commit_b64: b64(commit),
  commit_hex: hex(commit),
  commit_input_hex: hex(Buffer.concat([ascii(LABELS.commit), app.pub, na])),
  ct_b64: b64(ctWithTag),
  ct_with_tag_hex: hex(ctWithTag),
  gcm_nonce_b64: b64(gcmNonce),
  hardware_uid: UID,
  hardware_uid_prefix_hex: hex(uidPrefix(UID)),
  gcm_nonce_hex: hex(gcmNonce),
  k_hex: hex(derived.k),
  key_info_hex: hex(derived.info),
  na_b64: b64(na),
  na_hex: hex(na),
  nb_b64: b64(nb),
  nb_hex: hex(nb),
  pair_id: pairId,
  pair_id_bytes_hex: hex(pairIdBytes),
  plaintext,
  prk_hex: hex(derived.prk),
  salt_hex: hex(derived.salt),
  sas_digest_hex: hex(sas.digest),
  sas_input_hex: hex(sas.sasInput),
  tag_hex: hex(sealed.tag),
  transcript_hex: hex(t),
  z_hex: hex(zBoard),
};

// --- The same pairing for another board ID: different code and key ----------------------

const otherUid = "AO_24DCC3A1B2C4";
const tOther = transcript(app.pub, board.pub, na, nb, otherUid);
// --- Authenticated status answers ---------------------------------------------------------
// k_status from the same prk with its own label; never the session key.
const statusKey = hmac(derived.prk, Buffer.concat([ascii(LABELS.status_key), Buffer.from([0x01])]));
if (statusKey.equals(derived.k)) throw new Error("status key must differ from k");
const pollNonce = seq(0x60, 16);
const otherPollNonce = seq(0x70, 16);
const statusMac = (pairIdText, word, nonce) => hmac(statusKey, ascii(LABELS.status_mac), ascii(pairIdText), ascii(word), nonce);
const statusMacs = {
  k_status_hex: hex(statusKey),
  nonce_hex: hex(pollNonce),
  other_nonce_hex: hex(otherPollNonce),
  pair_id: pairId,
  pending_input_hex: hex(Buffer.concat([ascii(LABELS.status_mac), ascii(pairId), ascii("pending"), pollNonce])),
  pending_mac_hex: hex(statusMac(pairId, "pending", pollNonce)),
  pending_mac_b64: b64(statusMac(pairId, "pending", pollNonce)),
  confirmed_mac_hex: hex(statusMac(pairId, "confirmed", pollNonce)),
  confirmed_mac_b64: b64(statusMac(pairId, "confirmed", pollNonce)),
  pending_other_nonce_mac_hex: hex(statusMac(pairId, "pending", otherPollNonce)),
};

const uidBinding = {
  code_text: code(tOther).text,
  hardware_uid: otherUid,
  k_hex: hex(sessionKey(zBoard, tOther).k),
  transcript_hex: hex(tOther),
};
if (uidBinding.code_text === sas.text && uidBinding.k_hex === hex(derived.k)) throw new Error("uid not bound");

// --- Board scalar redraw: the first 32 bytes are n (out of range), then 0 ------------

const keygenRedraw = {
  board_random_hex: hex(Buffer.concat([N, Buffer.alloc(32), board.priv, nb, pairIdBytes])),
  expected_board_pub_hex: hex(board.pub),
  note: "n, then 0, are refused as scalars; the third draw is used",
};

// --- More codes, one with leading zeros -----------------------------------------------

const codes = [{ code_text: sas.text, transcript_hex: hex(t) }];
for (let i = 0; i < 1000000 && codes.length < 3; i += 1) {
  const nbVariant = Buffer.from(nb);
  nbVariant.writeUInt32BE(i, 12); // the last 4 bytes of T
  const tv = transcript(app.pub, board.pub, na, nbVariant);
  const c = code(tv);
  if ((codes.length === 1 && c.value < 10000) || (codes.length === 2 && c.value < 10)) {
    codes.push({ code_text: c.text, nb_hex: hex(nbVariant), transcript_hex: hex(tv) });
  }
}
if (codes.length < 3) throw new Error("no leading-zero codes found");

// --- Man in the middle ------------------------------------------------------------------

const mToBoard = keyPair(scalar("attacker to board"));
const mToPhone = keyPair(scalar("attacker to phone"));
const naAttacker = seq(0xe0, 16);
const nbAttacker = seq(0xf0, 16);
const phoneLeg = transcript(app.pub, mToPhone.pub, na, nbAttacker);
const boardLeg = transcript(mToBoard.pub, board.pub, naAttacker, nb);
const phoneCode = code(phoneLeg);
const boardCode = code(boardLeg);
if (phoneCode.value === boardCode.value) throw new Error("pick other attacker keys");
const mitm = {
  attacker_board_side_na_hex: hex(naAttacker),
  attacker_board_side_pub_hex: hex(mToBoard.pub),
  attacker_board_side_commit_hex: hex(commitment(mToBoard.pub, naAttacker)),
  attacker_phone_side_nb_hex: hex(nbAttacker),
  attacker_phone_side_pub_hex: hex(mToPhone.pub),
  board_leg_code_text: boardCode.text,
  board_leg_transcript_hex: hex(boardLeg),
  phone_leg_code_text: phoneCode.text,
  phone_leg_transcript_hex: hex(phoneLeg),
};

// --- Points the board and the phone must refuse -------------------------------------------

const x = app.pub.subarray(1, 33);
const y = app.pub.subarray(33, 65);
const yFlipped = Buffer.from(y);
yFlipped[31] ^= 0x01;
// A valid point with a small x, so x + p still fits in 32 bytes (non-canonical).
function smallXPoint() {
  const p = BigInt(`0x${P.toString("hex")}`);
  const b = BigInt("0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b");
  const pow = (base, exp) => {
    let result = 1n;
    let x = base % p;
    let e = exp;
    while (e > 0n) {
      if (e & 1n) result = (result * x) % p;
      x = (x * x) % p;
      e >>= 1n;
    }
    return result;
  };
  for (let x = 1n; x < 1000n; x += 1n) {
    const rhs = (((x * x * x - 3n * x + b) % p) + p) % p;
    const y = pow(rhs, (p + 1n) / 4n); // p = 3 mod 4
    if ((y * y) % p === rhs) {
      const enc = (v) => Buffer.from(v.toString(16).padStart(64, "0"), "hex");
      const point = Buffer.concat([Buffer.from([4]), enc(x), enc(y)]);
      createECDH("prime256v1").setPrivateKey(board.priv).computeSecret(point); // must be valid
      return { point, xPlusP: Buffer.concat([Buffer.from([4]), enc(x + p), enc(y)]) };
    }
  }
  throw new Error("no small-x point");
}
const small = smallXPoint();

const invalidPoints = [
  { hex: "", name: "empty" },
  { hex: hex(app.pub.subarray(1)), name: "64 bytes, no prefix" },
  { hex: hex(Buffer.concat([app.pub, Buffer.from([0])])), name: "66 bytes" },
  { hex: hex(Buffer.concat([Buffer.from([0x02 | (y[31] & 1)]), x])), name: "compressed, 33 bytes" },
  { hex: hex(Buffer.concat([Buffer.from([0x02]), x, y])), name: "prefix 0x02, 65 bytes" },
  { hex: hex(Buffer.concat([Buffer.from([0x06 | (y[31] & 1)]), x, y])), name: "hybrid prefix" },
  { hex: hex(Buffer.concat([Buffer.from([0x04]), Buffer.alloc(64)])), name: "identity encoded as (0, 0)" },
  { hex: hex(Buffer.alloc(65)), name: "all zero" },
  { hex: hex(Buffer.concat([Buffer.from([0x04]), P, y])), name: "x = p" },
  { hex: hex(Buffer.concat([Buffer.from([0x04]), x, P])), name: "y = p" },
  { hex: hex(Buffer.concat([Buffer.from([0x04]), Buffer.alloc(32, 0xff), y])), name: "x > p" },
  { hex: hex(Buffer.concat([Buffer.from([0x04]), x, Buffer.alloc(32, 0xff)])), name: "y > p" },
  { hex: hex(Buffer.concat([Buffer.from([0x04]), x, yFlipped])), name: "not on the curve" },
  { hex: hex(small.xPlusP), name: "x + p for a valid point with small x (non-canonical)" },
];
// Only the 65-byte 0x04 encoding is allowed; node:crypto itself must refuse
// every remaining case (off the curve, coordinates >= p, the identity).
for (const point of invalidPoints) {
  const bytes = Buffer.from(point.hex, "hex");
  point.refused_by = bytes.length === 65 && bytes[0] === 0x04 ? "curve" : "encoding";
  if (point.refused_by === "encoding") continue;
  let accepted = true;
  try {
    createECDH("prime256v1").setPrivateKey(board.priv).computeSecret(Buffer.from(point.hex, "hex"));
  } catch {
    accepted = false;
  }
  if (accepted) throw new Error(`node accepted invalid point: ${point.name}`);
}

const smallXValidPointHex = hex(small.point);

// --- Reveals that do not match the commitment -----------------------------------------------

const naFlipped = Buffer.from(na);
naFlipped[0] ^= 0x01;
// The first case is the right app_pub with another Na.
const badReveals = [
  { app_pub_hex: hex(app.pub), na_hex: hex(naFlipped), name: "Na with one bit flipped" },
  { app_pub_hex: hex(mToBoard.pub), na_hex: hex(na), name: "another valid key, same Na" },
  { app_pub_hex: hex(mToBoard.pub), na_hex: hex(naAttacker), name: "attacker key and nonce" },
  { app_pub_hex: hex(board.pub), na_hex: hex(na), name: "the board's own key reflected" },
];

// --- Sessions that must be refused --------------------------------------------------------------

const flip = (bytes, index) => {
  const copy = Buffer.from(bytes);
  copy[index] ^= 0x01;
  return copy;
};
const otherPairId = b64(seq(0x30, 16));
const wrongAad = seal(derived.k, gcmNonce, aad(otherPairId), Buffer.from(plaintext, "utf8"));
const wrongKey = seal(flip(derived.k, 0), gcmNonce, aadBytes, Buffer.from(plaintext, "utf8"));
const badSessions = [
  { ct_with_tag_hex: hex(flip(ctWithTag, ctWithTag.length - 1)), name: "tag bit flipped", nonce_hex: hex(gcmNonce) },
  { ct_with_tag_hex: hex(flip(ctWithTag, 0)), name: "ciphertext bit flipped", nonce_hex: hex(gcmNonce) },
  { ct_with_tag_hex: hex(ctWithTag.subarray(0, ctWithTag.length - 1)), name: "truncated by one byte", nonce_hex: hex(gcmNonce) },
  { ct_with_tag_hex: hex(sealed.tag), name: "tag only, no ciphertext", nonce_hex: hex(gcmNonce) },
  { ct_with_tag_hex: hex(ctWithTag.subarray(0, 8)), name: "shorter than a tag", nonce_hex: hex(gcmNonce) },
  { ct_with_tag_hex: hex(ctWithTag), name: "nonce bit flipped", nonce_hex: hex(flip(gcmNonce, 0)) },
  { ct_with_tag_hex: hex(ctWithTag), name: "nonce 11 bytes", nonce_hex: hex(gcmNonce.subarray(0, 11)) },
  { ct_with_tag_hex: hex(ctWithTag), name: "nonce 16 bytes", nonce_hex: hex(Buffer.concat([gcmNonce, Buffer.alloc(4)])) },
  {
    ct_with_tag_hex: hex(Buffer.concat([wrongAad.ct, wrongAad.tag])),
    name: "sealed for another pair_id",
    nonce_hex: hex(gcmNonce),
  },
  { ct_with_tag_hex: hex(Buffer.concat([wrongKey.ct, wrongKey.tag])), name: "sealed with another key", nonce_hex: hex(gcmNonce) },
];
// "shape": refused before decrypting (wrong lengths), changes nothing.
// "tag": decrypted and the tag fails; counts towards the failed-open limit.
for (const session of badSessions) {
  const ct = Buffer.from(session.ct_with_tag_hex, "hex");
  const nonceLength = session.nonce_hex.length / 2;
  session.refused_by = nonceLength !== 12 || ct.length <= 16 ? "shape" : "tag";
}

// --- base64url -----------------------------------------------------------------------------------

const base64url = {
  invalid: ["A", "AA==", "AAA=", "+/8", "AR", "AAB", "A A", "AA\n", "AAAAA"],
  valid: [
    { hex: "", text: "" },
    { hex: "00", text: "AA" },
    { hex: "01", text: "AQ" },
    { hex: "fbff", text: "-_8" },
    { hex: "000102", text: "AAEC" },
    { hex: hex(pairIdBytes), text: pairId },
  ],
};
for (const item of base64url.valid) {
  if (b64(Buffer.from(item.hex, "hex")) !== item.text) throw new Error(`base64url ${item.text}`);
}

const vectors = {
  scheme: "p256-commit-sas-v1",
  description:
    "Shared vectors for AddOne hotspot pairing (Docs/plans/r5-browser-setup-design.md 3.2). Generated with node:crypto by generate_pairing_p256_commit_sas_v1.mjs; checked by firmware/test/host/pairing_host_tests.cpp and tests/setup-pairing*.test.mjs. Test data only: these keys are public.",
  labels: LABELS,
  limits: {
    code_digits: 5,
    coordinate_bytes: 32,
    interrupted_ms: 3000,
    max_failed_opens: 3,
    max_short_press_ms: 1500,
    max_hardware_uid_bytes: 64,
    pair_budget: 3,
    pair_interval_ms: 2000,
    gcm_nonce_bytes: 12,
    max_plaintext_bytes: 1024,
    nonce_bytes: 16,
    pair_id_bytes: 16,
    pair_id_chars: 22,
    point_bytes: 65,
    press_guard_ms: 2000,
    press_window_ms: 120000,
    reveal_window_ms: 30000,
    send_window_ms: 300000,
    tag_bytes: 16,
    transcript_base_bytes: 162,
  },
  wire: {
    errors: {
      pair_already_revealed: 409,
      pair_bad_request: 400,
      pair_busy: 409,
      pair_expired: 410,
      pair_internal: 500,
      pair_needs_button: 409,
      pair_not_confirmed: 409,
      pair_open_failed: 400,
      pair_refused: 403,
      pair_rate_limited: 429,
      pair_replaced: 409,
      pair_unknown: 404,
      pair_used: 409,
    },
    statuses: ["pending", "confirmed", "used", "replaced", "refused", "expired", "unknown"],
  },
  happy,
  uid_binding: uidBinding,
  status_mac: statusMacs,
  small_x_valid_point_hex: smallXValidPointHex,
  keygen_redraw: keygenRedraw,
  codes,
  mitm,
  invalid_points: invalidPoints,
  bad_reveals: badReveals,
  bad_sessions: badSessions,
  base64url,
};

writeFileSync(OUT, `${JSON.stringify(vectors, null, 2)}\n`);
console.log(`wrote ${path.relative(process.cwd(), OUT)}`);
