import assert from "node:assert/strict";
import { createDecipheriv, randomBytes, randomInt } from "node:crypto";
import test, { after, before } from "node:test";

import { gcm } from "@noble/ciphers/aes.js";

import { loadHotspotModules } from "./setup-hotspot-loader.mjs";

// The phone app's crypto port on @noble/* (lib/setup/pairing-noble.ts) against
// the shared vectors (firmware/test/vectors/pairing_p256_commit_sas_v1.json),
// the same cases tests/setup-pairing-vectors.test.mjs runs through the
// WebCrypto port, plus a cross-check of both ports on random inputs.

let pairing;
let noble;
let webcrypto;
let V;
let cleanup = async () => undefined;

before(async () => {
  const modules = await loadHotspotModules();
  pairing = modules.pairing;
  noble = modules.noble;
  webcrypto = modules.webcrypto;
  V = modules.vectors;
  cleanup = modules.cleanup;
});

after(async () => {
  await cleanup();
});

const H = (hex) => new Uint8Array(Buffer.from(hex, "hex"));
const hex = (bytes) => Buffer.from(bytes).toString("hex");
const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
const nodeRandom = (length) => new Uint8Array(randomBytes(length));

// Random bytes served from `queue` in order; anything else fails the test.
function scripted(queue) {
  return (length) => {
    const next = queue.shift();
    if (!next || next.length !== length) throw new Error(`scripted randomness: wanted ${length} bytes`);
    return new Uint8Array(next);
  };
}

test("noble port: every derivation matches the vectors", async () => {
  const crypto = noble.createNoblePairingCrypto({ randomBytes: nodeRandom });
  const h = V.happy;
  const appPub = H(h.app_pub_hex);
  const boardPub = H(h.board_pub_hex);
  const na = H(h.na_hex);
  const nb = H(h.nb_hex);

  assert.equal(hex(await crypto.sha256(H(h.commit_input_hex))), h.commit_hex);
  assert.equal(hex(await pairing.computeCommitment(crypto, appPub, na)), h.commit_hex);
  const t = pairing.buildTranscript(h.hardware_uid, appPub, boardPub, na, nb);
  assert.equal(hex(t), h.transcript_hex);
  assert.equal(hex(await crypto.sha256(t)), h.salt_hex);
  assert.equal(hex(await crypto.hmacSha256(H(h.salt_hex), H(h.z_hex))), h.prk_hex);
  assert.equal(hex(await crypto.hmacSha256(H(h.prk_hex), H(h.key_info_hex))), h.k_hex);
  assert.equal(hex(await pairing.deriveSessionKey(crypto, H(h.z_hex), t)), h.k_hex);
  assert.equal(hex(await crypto.sha256(H(h.sas_input_hex))), h.sas_digest_hex);
  assert.equal(pairing.formatCode(await pairing.deriveCode(crypto, t)), h.code_text);
  const ct = await crypto.aesGcmSeal(H(h.k_hex), H(h.gcm_nonce_hex), H(h.aad_hex), new TextEncoder().encode(h.plaintext));
  assert.equal(hex(ct), h.ct_with_tag_hex);
  assert.equal(hex(ct.subarray(ct.length - 16)), h.tag_hex);

  // ECDH both ways from the vector private keys.
  const app = noble.nobleKeyPairFromSecret(H(h.app_private_hex));
  assert.equal(hex(app.publicKey), h.app_pub_hex);
  assert.equal(hex(await crypto.ecdhSharedX(app.privateKey, boardPub)), h.z_hex);
  const board = noble.nobleKeyPairFromSecret(H(h.board_private_hex));
  assert.equal(hex(board.publicKey), h.board_pub_hex);
  assert.equal(hex(await crypto.ecdhSharedX(board.privateKey, appPub)), h.z_hex);
});

test("noble port: uid binding, codes, status MACs and the relaying attacker's legs", async () => {
  const crypto = noble.createNoblePairingCrypto({ randomBytes: nodeRandom });
  const h = V.happy;
  const u = V.uid_binding;
  const tOther = pairing.buildTranscript(u.hardware_uid, H(h.app_pub_hex), H(h.board_pub_hex), H(h.na_hex), H(h.nb_hex));
  assert.equal(hex(tOther), u.transcript_hex);
  assert.equal(pairing.formatCode(await pairing.deriveCode(crypto, tOther)), u.code_text);
  assert.equal(hex(await pairing.deriveSessionKey(crypto, H(h.z_hex), tOther)), u.k_hex);

  for (const item of V.codes) {
    assert.equal(pairing.formatCode(await pairing.deriveCode(crypto, H(item.transcript_hex))), item.code_text);
  }

  const sm = V.status_mac;
  const k = await pairing.deriveStatusKey(crypto, H(h.z_hex), H(h.transcript_hex));
  assert.equal(hex(k), sm.k_status_hex);
  const nonce = H(sm.nonce_hex);
  assert.equal(hex(await crypto.hmacSha256(k, H(sm.pending_input_hex))), sm.pending_mac_hex);
  assert.equal(hex(await pairing.computeStatusMac(crypto, k, sm.pair_id, "pending", nonce)), sm.pending_mac_hex);
  assert.equal(hex(await pairing.computeStatusMac(crypto, k, sm.pair_id, "confirmed", nonce)), sm.confirmed_mac_hex);
  assert.equal(
    hex(await pairing.computeStatusMac(crypto, k, sm.pair_id, "pending", H(sm.other_nonce_hex))),
    sm.pending_other_nonce_mac_hex,
  );

  const m = V.mitm;
  assert.equal(pairing.formatCode(await pairing.deriveCode(crypto, H(m.board_leg_transcript_hex))), m.board_leg_code_text);
  assert.equal(pairing.formatCode(await pairing.deriveCode(crypto, H(m.phone_leg_transcript_hex))), m.phone_leg_code_text);
  assert.equal(
    hex(await pairing.computeCommitment(crypto, H(m.attacker_board_side_pub_hex), H(m.attacker_board_side_na_hex))),
    m.attacker_board_side_commit_hex,
  );
  for (const item of V.bad_reveals) {
    assert.notEqual(hex(await pairing.computeCommitment(crypto, H(item.app_pub_hex), H(item.na_hex))), h.commit_hex, item.name);
  }
});

test("noble port: every invalid point is refused by ECDH; the small-x point and the vector keys are taken", async () => {
  const crypto = noble.createNoblePairingCrypto({ randomBytes: nodeRandom });
  for (const point of V.invalid_points) {
    const { privateKey } = noble.nobleKeyPairFromSecret(H(V.happy.app_private_hex));
    await assert.rejects(crypto.ecdhSharedX(privateKey, H(point.hex)), Error, point.name);
    assert.throws(() => noble.assertNobleP256PublicKey(H(point.hex)), Error, point.name);
  }
  noble.assertNobleP256PublicKey(H(V.small_x_valid_point_hex));
  noble.assertNobleP256PublicKey(H(V.mitm.attacker_phone_side_pub_hex));
  const { privateKey } = noble.nobleKeyPairFromSecret(H(V.happy.board_private_hex));
  assert.equal((await crypto.ecdhSharedX(privateKey, H(V.small_x_valid_point_hex))).length, 32);
  assert.throws(() => noble.assertNobleP256PublicKey("04"));
});

test("noble port: a private key is used once and then zeroed", async () => {
  const crypto = noble.createNoblePairingCrypto({ randomBytes: nodeRandom });
  const pair = await crypto.generateKeyPair();
  await crypto.ecdhSharedX(pair.privateKey, H(V.happy.board_pub_hex));
  assert.ok(pair.privateKey.secretKey.every((byte) => byte === 0));
  await assert.rejects(crypto.ecdhSharedX(pair.privateKey, H(V.happy.board_pub_hex)));
  await assert.rejects(crypto.ecdhSharedX({ secretKey: new Uint8Array(32) }, H(V.happy.board_pub_hex)));
});

// Key material (key seed, Na, poll nonces, GCM nonce) comes only from the
// injected source. Noble's scalar blinding still draws from globalThis.crypto
// when present (see the pairing-noble.ts header); that never feeds a secret:
// a fixed seed gives the same key whatever globalThis.crypto returns.
test("noble port: key material comes only from the injected source (48-byte key seed, Na, poll nonces, GCM nonce)", async () => {
  const draws = [];
  const crypto = noble.createNoblePairingCrypto({
    randomBytes: (length) => {
      draws.push(length);
      return nodeRandom(length);
    },
  });
  const pair = await crypto.generateKeyPair();
  assert.deepEqual(draws, [48]);
  assert.ok(pairing.isValidP256Point(pair.publicKey));
  // A fixed seed gives a fixed key: nothing else feeds key generation.
  const seed = nodeRandom(48);
  const a = await noble.createNoblePairingCrypto({ randomBytes: scripted([seed]) }).generateKeyPair();
  const b = await noble.createNoblePairingCrypto({ randomBytes: scripted([seed]) }).generateKeyPair();
  assert.equal(hex(a.publicKey), hex(b.publicKey));
  // Blinding bytes from globalThis.crypto change nothing in the result.
  const realGetRandomValues = globalThis.crypto.getRandomValues;
  let blindingDraws = 0;
  globalThis.crypto.getRandomValues = (array) => {
    blindingDraws += 1;
    return realGetRandomValues.call(globalThis.crypto, array);
  };
  try {
    const c = await noble.createNoblePairingCrypto({ randomBytes: scripted([seed]) }).generateKeyPair();
    assert.equal(hex(c.publicKey), hex(a.publicKey));
  } finally {
    globalThis.crypto.getRandomValues = realGetRandomValues;
  }
  assert.ok(blindingDraws >= 1, "noble draws blinding bytes from globalThis.crypto when it exists");
  assert.throws(() => noble.createNoblePairingCrypto({}), Error);
  const short = noble.createNoblePairingCrypto({ randomBytes: () => new Uint8Array(3) });
  await assert.rejects(short.generateKeyPair());
  assert.throws(() => short.randomBytes(16));
});

test("noble port: the phone builds exactly the vector's bodies and code", async () => {
  const h = V.happy;
  const sm = V.status_mac;
  const fixed = noble.nobleKeyPairFromSecret(H(h.app_private_hex));
  const port = noble.createNoblePairingCrypto({
    randomBytes: scripted([H(h.na_hex), H(sm.nonce_hex), H(sm.nonce_hex), H(h.gcm_nonce_hex)]),
  });
  const crypto = { ...port, generateKeyPair: async () => fixed };
  let now = 50_000;
  const phone = new pairing.PhonePairing({ crypto, hardwareUid: h.hardware_uid, now: () => now });
  assert.deepEqual(await phone.start(), h.bodies.pair_request);
  assert.deepEqual(await phone.acceptPairAnswer(h.bodies.pair_answer), h.bodies.reveal_request);
  now += 400;
  phone.revealAccepted();
  assert.equal(phone.code, h.code_text);
  now += pairing.MATCH_ENABLE_MS;
  phone.confirmDigitsMatch();
  const pendingPoll = phone.beginStatusPoll();
  assert.deepEqual(pendingPoll.query, { nonce: b64(H(sm.nonce_hex)), pair_id: h.pair_id });
  await phone.onStatus({ mac: sm.pending_mac_b64, pair_id: h.pair_id, status: "pending" }, pendingPoll);
  assert.equal(phone.mayPress, true);
  now += 7_000;
  const confirmedPoll = phone.beginStatusPoll();
  await phone.onStatus({ mac: sm.confirmed_mac_b64, pair_id: h.pair_id, status: "confirmed" }, confirmedPoll);
  assert.deepEqual(await phone.sealSession(h.plaintext), h.bodies.session_request);
  assert.ok(phone.secretsWiped());
});

test("noble port: the refused sessions of the vectors do not open under k (sanity of the GCM it seals with)", () => {
  const k = H(V.happy.k_hex);
  const aad = H(V.happy.aad_hex);
  for (const item of V.bad_sessions) {
    assert.throws(() => {
      const nonce = H(item.nonce_hex);
      if (nonce.length !== 12) throw new Error("nonce length");
      gcm(k, nonce, aad).decrypt(H(item.ct_with_tag_hex));
    }, Error, item.name);
  }
  // ...and the happy one does.
  const plain = gcm(k, H(V.happy.gcm_nonce_hex), aad).decrypt(H(V.happy.ct_with_tag_hex));
  assert.equal(new TextDecoder().decode(plain), V.happy.plaintext);
});

test("cross-check: noble and WebCrypto agree on random inputs", async () => {
  const nob = noble.createNoblePairingCrypto({ randomBytes: nodeRandom });
  const web = webcrypto.createWebCryptoPairingCrypto();
  for (let round = 0; round < 24; round += 1) {
    // ECDH across the two ports, both directions.
    const a = await nob.generateKeyPair();
    const b = await web.generateKeyPair();
    const za = await nob.ecdhSharedX(a.privateKey, b.publicKey);
    const zb = await web.ecdhSharedX(b.privateKey, a.publicKey);
    assert.equal(hex(za), hex(zb));

    const data = nodeRandom(randomInt(0, 300));
    assert.equal(hex(await nob.sha256(data)), hex(await web.sha256(data)));
    const key = nodeRandom(randomInt(1, 80));
    assert.equal(hex(await nob.hmacSha256(key, data)), hex(await web.hmacSha256(key, data)));

    const gk = nodeRandom(32);
    const nonce = nodeRandom(12);
    const aad = nodeRandom(randomInt(0, 60));
    const plain = nodeRandom(randomInt(1, 1025));
    const sealedNoble = await nob.aesGcmSeal(gk, nonce, aad, plain);
    assert.equal(hex(sealedNoble), hex(await web.aesGcmSeal(gk, nonce, aad, plain)));
    // node:crypto opens it too.
    const decipher = createDecipheriv("aes-256-gcm", gk, nonce, { authTagLength: 16 });
    decipher.setAAD(aad);
    decipher.setAuthTag(sealedNoble.subarray(sealedNoble.length - 16));
    const opened = Buffer.concat([decipher.update(sealedNoble.subarray(0, sealedNoble.length - 16)), decipher.final()]);
    assert.equal(hex(opened), hex(plain));
  }
});

test("cross-check: a whole pairing with the noble phone and a WebCrypto 'board' derives the same code and key", async () => {
  const phoneCrypto = noble.createNoblePairingCrypto({ randomBytes: nodeRandom });
  const boardCrypto = webcrypto.createWebCryptoPairingCrypto();
  const uid = "AK_97D32912D195EDB9315B1824";
  for (let round = 0; round < 6; round += 1) {
    const app = await phoneCrypto.generateKeyPair();
    const board = await boardCrypto.generateKeyPair();
    const na = nodeRandom(16);
    const nb = nodeRandom(16);
    const t = pairing.buildTranscript(uid, app.publicKey, board.publicKey, na, nb);
    const zPhone = await phoneCrypto.ecdhSharedX(app.privateKey, board.publicKey);
    const zBoard = await boardCrypto.ecdhSharedX(board.privateKey, app.publicKey);
    assert.equal(
      hex(await pairing.deriveSessionKey(phoneCrypto, zPhone, t)),
      hex(await pairing.deriveSessionKey(boardCrypto, zBoard, t)),
    );
    assert.equal(
      pairing.formatCode(await pairing.deriveCode(phoneCrypto, t)),
      pairing.formatCode(await pairing.deriveCode(boardCrypto, t)),
    );
  }
});
