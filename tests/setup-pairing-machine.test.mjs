import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import test, { after, before } from "node:test";

import { fixedPhoneCrypto, loadPairingModules } from "./setup-pairing-loader.mjs";

// The phone's pairing state machine (lib/setup/pairing.ts) with the WebCrypto
// port, against a fake board written here with node:crypto that follows the
// board's rules (firmware/src/pairing_core.*): commit check before anything,
// one reveal, 2 s press guard, one open, replacement of an unconfirmed
// pairing waiting for its reveal, a pair budget of 3 per grant and one answer
// per 2 s; a pair request while a code is shown ends it (needs the button);
// "interrupted" for 3 s after a pairing ends; re-arm only while idle; the
// third failed session tag ends the pairing; a short press only confirms a
// visible code and never grants anything (grant() is the 5 s hold).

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

const UID = "AK_97D32912D195EDB9315B1824";
const sha256 = (...parts) => createHash("sha256").update(Buffer.concat(parts)).digest();
const hmac = (key, ...parts) => createHmac("sha256", key).update(Buffer.concat(parts)).digest();
const ascii = (text) => Buffer.from(text, "ascii");
const unb64 = (text) => Buffer.from(text, "base64url");
const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
const transcript = (uid, appPub, boardPub, na, nb) =>
  Buffer.concat([Buffer.from([uid.length]), ascii(uid), appPub, boardPub, na, nb]);
const codeOf = (t) => String(sha256(ascii("addone-sas-v1"), t).readUInt32BE(0) % 100000).padStart(5, "0");

class FakeBoard {
  constructor(clock, uid = UID) {
    this.clock = clock;
    this.uid = uid;
    this.current = null;
    this.ended = new Map();
    this.budget = 3; // a physical grant (cold boot into setup)
    this.lastAnswerAt = null;
    this.lastEndAt = null; // a replaced, refused or expired pairing
  }

  pair(body) {
    const commit = unb64(body.commit);
    if (commit.length !== 32) return { error: "pair_bad_request" };
    this.tick();
    if (this.current?.phase === "confirmed") return { error: "pair_busy" };
    if (this.current?.phase === "code_shown") {
      this.end("replaced");
      this.budget = 0;
      return { error: "pair_needs_button" };
    }
    if (this.budget === 0) {
      if (this.current) this.end("replaced");
      return { error: "pair_needs_button" };
    }
    if (this.lastAnswerAt !== null && this.clock.now - this.lastAnswerAt < 2000) return { error: "pair_rate_limited" };
    if (this.current) this.end("replaced");
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    this.budget -= 1;
    this.lastAnswerAt = this.clock.now;
    this.current = {
      boardPub: ecdh.getPublicKey(null, "uncompressed"),
      commit,
      ecdh,
      nb: randomBytes(16),
      pairId: b64(randomBytes(16)),
      phase: "awaiting_reveal",
      since: this.clock.now,
    };
    const c = this.current;
    return { board_pub: b64(c.boardPub), nb: b64(c.nb), pair_id: c.pairId };
  }

  reveal(body) {
    const c = this.check(body.pair_id);
    if (c.error) return c;
    if (c.phase !== "awaiting_reveal") return { error: "pair_already_revealed" };
    const appPub = unb64(body.app_pub);
    const na = unb64(body.na);
    const expected = sha256(ascii("addone-pair-commit-v1"), appPub, na);
    if (!timingSafeEqual(expected, c.commit)) return this.end("refused", "pair_refused");
    let z;
    try {
      if (appPub.length !== 65 || appPub[0] !== 4) throw new Error("shape");
      z = c.ecdh.computeSecret(appPub);
    } catch {
      return this.end("refused", "pair_refused");
    }
    const t = transcript(this.uid, appPub, c.boardPub, na, c.nb);
    const prk = hmac(sha256(t), z);
    c.key = hmac(prk, ascii("addone-ap-key-v1"), Buffer.from([1]));
    c.statusKey = hmac(prk, ascii("addone-ap-status-v1"), Buffer.from([1]));
    c.code = codeOf(t);
    c.phase = "code_shown";
    c.since = this.clock.now;
    c.visibleAt = this.interrupted() ? this.lastEndAt + 3000 : this.clock.now;
    c.failedOpens = 0;
    return { status: "pending" };
  }

  // `downAt`: when the button went down (defaults to now).
  // The 5 s hold (or a cold boot into setup, or the owner's cloud command).
  grant() {
    if (this.current && this.current.phase !== "confirmed") this.end("replaced"); // a shown code does not survive
    this.budget = 3;
  }

  pairReady() {
    this.tick();
    return this.budget > 0 && !this.current;
  }

  press(downAt = this.clock.now) {
    this.tick();
    const c = this.current;
    if (!c || c.phase !== "code_shown" || this.clock.now < c.visibleAt) return "ignored";
    if (downAt - c.visibleAt < 2000) return "ignored";
    c.phase = "confirmed";
    c.since = this.clock.now;
    return "confirmed";
  }

  // GET status with the phone's poll nonce: pending/confirmed carry a MAC
  // once the reveal was accepted (as the core's authenticatedStatus).
  status(pairId, nonce) {
    this.tick();
    if (this.current?.pairId === pairId) {
      const status = this.current.phase === "confirmed" ? "confirmed" : "pending";
      const answer = { pair_id: pairId, status };
      if (nonce && this.current.statusKey) answer.mac = this.sign(pairId, status, nonce);
      return answer;
    }
    return { pair_id: pairId, status: this.ended.get(pairId) ?? "unknown" };
  }

  // What a fake hotspot (it holds this pairing's keys) can say about it.
  sign(pairId, status, nonce) {
    return b64(hmac(this.current.statusKey, ascii("addone-pair-status-v1"), ascii(pairId), ascii(status), Buffer.from(nonce)));
  }

  session(body) {
    const c = this.check(body.pair_id);
    if (c.error) return c;
    if (c.phase !== "confirmed") return { error: "pair_not_confirmed" };
    try {
      const ct = unb64(body.ct);
      const decipher = createDecipheriv("aes-256-gcm", c.key, unb64(body.nonce), { authTagLength: 16 });
      decipher.setAAD(Buffer.concat([ascii("addone-ap-session-v2"), ascii(c.pairId)]));
      decipher.setAuthTag(ct.subarray(ct.length - 16));
      const plain = Buffer.concat([decipher.update(ct.subarray(0, ct.length - 16)), decipher.final()]);
      this.end("used");
      this.budget = 0;
      return { plaintext: plain.toString("utf8") };
    } catch {
      c.failedOpens += 1;
      return c.failedOpens >= 3 ? this.end("refused", "pair_refused") : { error: "pair_open_failed" };
    }
  }

  // The code the LEDs show, if any.
  shownCode() {
    this.tick();
    const c = this.current;
    return c && c.phase === "code_shown" && this.clock.now >= c.visibleAt ? c.code : null;
  }

  interrupted() {
    return this.lastEndAt !== null && this.clock.now - this.lastEndAt < 3000;
  }

  check(pairId) {
    this.tick();
    if (this.current?.pairId === pairId) return this.current;
    const ended = this.ended.get(pairId);
    return { error: ended ? `pair_${ended}` : "pair_unknown" };
  }

  tick() {
    const c = this.current;
    if (!c) return;
    const window = { awaiting_reveal: 30000, code_shown: 120000, confirmed: 300000 }[c.phase];
    if (this.clock.now - c.since >= window) this.end("expired");
  }

  end(outcome, error) {
    // Once a code has been shown, any ending needs a new physical grant.
    if (this.current && (this.current.phase === "code_shown" || this.current.phase === "confirmed")) this.budget = 0;
    if (this.current) this.ended.set(this.current.pairId, outcome);
    if (this.current && outcome !== "used") this.lastEndAt = this.clock.now;
    this.current = null;
    return error ? { error } : undefined;
  }
}

// One status poll from `phone` to the fake board, answered at once.
async function poll(s, phone = s.phone) {
  const p = phone.beginStatusPoll();
  await phone.onStatus(s.board.status(p.pairId, p.nonce), p);
  return p;
}

// A fake hotspot's answer: any status, correctly MAC'd for this poll.
async function forge(s, status, phone = s.phone) {
  const p = phone.beginStatusPoll();
  await phone.onStatus({ mac: s.board.sign(p.pairId, status, p.nonce), pair_id: p.pairId, status }, p);
  return p;
}

function setup(uid = UID) {
  const clock = { now: 1_000_000 };
  const board = new FakeBoard(clock, uid);
  const crypto = webcrypto.createWebCryptoPairingCrypto();
  const phone = new pairing.PhonePairing({ crypto, hardwareUid: UID, now: () => clock.now });
  return { board, clock, crypto, phone };
}

// Phone and board up to the code being shown on both.
async function toCodeShown({ board, phone }) {
  const answer = board.pair(await phone.start());
  const reveal = await phone.acceptPairAnswer(answer);
  const result = board.reveal(reveal);
  assert.deepEqual(result, { status: "pending" });
  phone.revealAccepted();
  return answer.pair_id;
}

// ...then the person confirms the digits, the phone polls, says "press" only
// while mayPress, the person presses, the phone polls.
async function toConfirmed(s) {
  const pairId = await toCodeShown(s);
  assert.equal(s.phone.code, s.board.shownCode());
  s.clock.now += 2500;
  s.phone.confirmDigitsMatch();
  assert.equal(s.phone.mayPress, false); // no fresh pending answer yet
  await poll(s);
  assert.equal(s.phone.mayPress, true);
  assert.equal(s.board.press(), "confirmed");
  await poll(s);
  assert.equal(s.phone.state.name, "confirmed");
  return pairId;
}

const PAYLOAD = JSON.stringify({
  claim_token: "test-token",
  onboarding_session_id: "3f2b8c1a-9d4e-4b6f-8a21-0c5d7e9f1a2b",
  schema_version: 1,
  wifi_password: "test-password-not-real",
  wifi_ssid: "Test Network",
});

test("fresh pairing: same code on both sides, the board decrypts the payload", async () => {
  for (let round = 0; round < 5; round += 1) {
    const s = setup();
    await toConfirmed(s);
    assert.match(s.phone.code, /^\d{5}$/);
    const reply = s.board.session(await s.phone.sealSession(PAYLOAD));
    assert.equal(reply.plaintext, PAYLOAD);
    assert.equal(s.phone.state.name, "sent");
    assert.equal(s.phone.code, null);
    assert.ok(s.phone.secretsWiped());
  }
});

test("a board confirmation before They match ends the pairing (out_of_order)", async () => {
  const s = setup();
  await toCodeShown(s);
  s.clock.now += 2500;
  s.board.press(); // a press the phone never asked for
  await poll(s);
  assert.deepEqual(s.phone.state, { dontPress: true, name: "failed", reason: "out_of_order" });
  assert.equal(s.phone.code, null);
  assert.ok(s.phone.secretsWiped());
  await assert.rejects(s.phone.sealSession(PAYLOAD), pairing.PairingStateError);
});

// --- Review B1: a fake hotspot running the protocol with its own keys ----------------

test("reviewer attack 1: a fake hotspot that answers 'confirmed' at once gets nothing", async () => {
  // The fake hotspot is an honest board of its own (its own keys, its own
  // code), so every cryptographic check on the phone passes.
  const s = setup();
  const pairId = await toCodeShown(s);
  await forge(s, "confirmed"); // instantly, no press possible
  assert.deepEqual(s.phone.state, { dontPress: true, name: "failed", reason: "out_of_order" });
  assert.ok(s.phone.secretsWiped());
  await assert.rejects(s.phone.sealSession(PAYLOAD), pairing.PairingStateError);
});

test("reviewer attack 1b: a fake says confirmed before the person confirmed: the pairing ends, nothing sealed", async () => {
  const s = setup();
  await toCodeShown(s);
  s.clock.now += 3000; // a patient fake waits out the guard
  await forge(s, "confirmed");
  assert.deepEqual(s.phone.state, { dontPress: true, name: "failed", reason: "out_of_order" });
  assert.ok(s.phone.secretsWiped());
  await assert.rejects(s.phone.sealSession(PAYLOAD), pairing.PairingStateError);
});

test("the digits can be confirmed only while a code is shown", async () => {
  const s = setup();
  assert.throws(() => s.phone.confirmDigitsMatch(), pairing.PairingStateError);
  const answer = s.board.pair(await s.phone.start());
  assert.throws(() => s.phone.confirmDigitsMatch(), pairing.PairingStateError);
  await s.phone.acceptPairAnswer(answer);
  assert.throws(() => s.phone.confirmDigitsMatch(), pairing.PairingStateError); // reveal not accepted yet
  assert.equal(s.phone.code, null);
});

test("a late 200 to the reveal after a failure is not trusted", async () => {
  const s = setup();
  const answer = s.board.pair(await s.phone.start());
  await s.phone.acceptPairAnswer(answer);
  s.phone.boardError("pair_replaced");
  assert.throws(() => s.phone.revealAccepted(), pairing.PairingStateError);
  assert.deepEqual(s.phone.state, { dontPress: true, name: "failed", reason: "replaced" });
  assert.equal(s.phone.code, null);
});

// --- Man in the middle ----------------------------------------------------------------------

test("a man in the middle is caught by the digits, and the commitment stops key substitution", async () => {
  async function relay() {
    const s = setup();
    const commit = await s.phone.start();
    const attacker = new pairing.PhonePairing({
      crypto: webcrypto.createWebCryptoPairingCrypto(),
      hardwareUid: UID,
      now: () => s.clock.now,
    });
    const boardAnswer = s.board.pair(await attacker.start());
    const fake = createECDH("prime256v1");
    fake.generateKeys();
    const phoneReveal = await s.phone.acceptPairAnswer({
      board_pub: b64(fake.getPublicKey(null, "uncompressed")),
      nb: b64(randomBytes(16)),
      pair_id: boardAnswer.pair_id,
    });
    assert.deepEqual(s.board.reveal(await attacker.acceptPairAnswer(boardAnswer)), { status: "pending" });
    s.phone.revealAccepted();
    attacker.revealAccepted();
    assert.equal(attacker.code, s.board.current.code);
    return { commit, phoneReveal, same: s.phone.code === s.board.current.code };
  }
  let run = await relay();
  for (let i = 0; i < 2 && run.same; i += 1) run = await relay();
  assert.equal(run.same, false);
  const { commit, phoneReveal } = run;

  const t = setup();
  const answer = t.board.pair(commit);
  const swapped = { ...phoneReveal, app_pub: b64(createECDH("prime256v1").generateKeys()), pair_id: answer.pair_id };
  assert.deepEqual(t.board.reveal(swapped), { error: "pair_refused" });
  assert.equal(t.board.status(answer.pair_id).status, "refused");
});

test("the board's ID is part of the code: a phone told another ID shows other digits", async () => {
  const s = setup("AO_24DCC3A1B2C4"); // the board reports another ID than the phone read
  await toCodeShown(s);
  assert.notEqual(s.phone.code, s.board.current.code);
  assert.throws(() => new pairing.PhonePairing({ crypto: s.crypto, hardwareUid: "", now: () => 0 }), RangeError);
});

// --- Review B2: abort-and-retry grinding ---------------------------------------------------------

test("reviewer attack 2: grinding by abort-and-retry gets 3 answers per press, then needs the button", async () => {
  const s = setup();
  const attackerCrypto = webcrypto.createWebCryptoPairingCrypto();
  let answers = 0;
  let refusedWith = null;
  for (let i = 0; i < 5000; i += 1) {
    const attacker = new pairing.PhonePairing({ crypto: attackerCrypto, hardwareUid: UID, now: () => s.clock.now });
    const reply = s.board.pair(await attacker.start());
    s.clock.now += 2000;
    if (reply.error) {
      refusedWith = reply.error;
      break;
    }
    answers += 1;
  }
  assert.equal(answers, pairing.PAIR_BUDGET);
  assert.equal(refusedWith, "pair_needs_button");
  // The honest phone that arrives now is told to press the button.
  const phone = new pairing.PhonePairing({ crypto: s.crypto, hardwareUid: UID, now: () => s.clock.now });
  phone.boardError(s.board.pair(await phone.start()).error);
  assert.deepEqual(phone.state, { dontPress: true, name: "failed", reason: "needs_replug" });
  // A press grants nothing; only the 5 s hold does.
  assert.equal(s.board.press(), "ignored");
  assert.deepEqual(s.board.pair(await new pairing.PhonePairing({ crypto: s.crypto, hardwareUid: UID, now: () => s.clock.now }).start()), { error: "pair_needs_button" });
  s.board.grant();
  assert.ok(!s.board.pair(await new pairing.PhonePairing({ crypto: s.crypto, hardwareUid: UID, now: () => s.clock.now }).start()).error);
});

test("too-quick pair requests are rate limited", async () => {
  const s = setup();
  s.board.pair(await s.phone.start());
  const other = new pairing.PhonePairing({ crypto: s.crypto, hardwareUid: UID, now: () => s.clock.now });
  const reply = s.board.pair(await other.start());
  assert.deepEqual(reply, { error: "pair_rate_limited" });
  other.boardError(reply.error);
  assert.deepEqual(other.state, { dontPress: true, name: "failed", reason: "rate_limited" });
});

test("the phone never re-pairs by itself; two failures in a row raise the interference flag", async () => {
  const clock = { now: 0 };
  const crypto = webcrypto.createWebCryptoPairingCrypto();
  const attempts = new pairing.PairingAttempts({ crypto, hardwareUid: UID, now: () => clock.now });
  assert.equal(attempts.current, null);
  assert.throws(() => attempts.retryAfterPersonTap("person_tap"), pairing.PairingStateError);
  const first = attempts.first();
  assert.throws(() => attempts.first(), pairing.PairingStateError);
  assert.throws(() => attempts.retryAfterPersonTap("timer"), pairing.PairingStateError);
  await first.start();
  first.boardError("pair_replaced");
  assert.equal(attempts.consecutiveFailures, 1);
  assert.equal(attempts.mayBeInterference, false);

  const second = attempts.retryAfterPersonTap("person_tap");
  assert.notEqual(second, first);
  await second.start();
  second.boardError("pair_refused");
  assert.equal(attempts.consecutiveFailures, 2);
  assert.equal(attempts.mayBeInterference, true);

  // After the flag: no more hotspot retries; the UI recommends USB.
  assert.equal(attempts.hotspotRetryAllowed, false);
  assert.throws(() => attempts.retryAfterPersonTap("person_tap"), pairing.PairingStateError);

  // A Try again on an unfinished pairing counts (review 5, F2); one on a
  // pairing that never sent anything does not.
  const quiet = new pairing.PairingAttempts({ crypto, hardwareUid: UID, now: () => clock.now });
  const one = quiet.first();
  await one.start();
  one.boardError("pair_replaced");
  assert.equal(quiet.hotspotRetryAllowed, true);
  const third = quiet.retryAfterPersonTap("person_tap"); // never started
  const fourth = quiet.retryAfterPersonTap("person_tap");
  assert.deepEqual(third.state, { dontPress: true, name: "failed", reason: "cancelled" });
  assert.equal(quiet.consecutiveFailures, 1);
  await fourth.start(); // sent, then abandoned by a tap
  assert.throws(() => quiet.retryAfterPersonTap("person_tap"), pairing.PairingStateError);
  assert.deepEqual(fourth.state, { dontPress: true, name: "failed", reason: "abandoned" });
  assert.equal(quiet.consecutiveFailures, 2);
  assert.equal(quiet.mayBeInterference, true);

  // A sent pairing resets the count.
  const s = setup();
  const run = new pairing.PairingAttempts({ crypto: s.crypto, hardwareUid: UID, now: () => s.clock.now });
  const a = run.first();
  await a.start();
  a.digitsDoNotMatch();
  const b = run.retryAfterPersonTap("person_tap");
  s.phone = b;
  await toConfirmed(s);
  await b.sealSession(PAYLOAD);
  assert.equal(run.consecutiveFailures, 0);
  assert.throws(() => run.retryAfterPersonTap("person_tap"), pairing.PairingStateError);
  assert.ok(fourth);
});

// --- Malformed answers, order, duplicates ----------------------------------------------------

test("the phone refuses malformed or reflected board answers", async () => {
  const bad = [
    null,
    {},
    { ...V.happy.bodies.pair_answer, pair_id: "short" },
    { ...V.happy.bodies.pair_answer, nb: b64(randomBytes(15)) },
    { ...V.happy.bodies.pair_answer, nb: `${V.happy.bodies.pair_answer.nb}=` },
    ...V.invalid_points.map((point) => ({ ...V.happy.bodies.pair_answer, board_pub: b64(Buffer.from(point.hex, "hex")) })),
    { ...V.happy.bodies.pair_answer, board_pub: V.happy.app_pub_b64 },
  ];
  for (const answer of bad) {
    const crypto = await fixedPhoneCrypto(webcrypto, V, [Buffer.from(V.happy.na_hex, "hex")]);
    const phone = new pairing.PhonePairing({ crypto, hardwareUid: UID, now: () => 0 });
    await phone.start();
    await assert.rejects(phone.acceptPairAnswer(answer), (error) => error.reason === "bad_answer");
    assert.deepEqual(phone.state, { dontPress: true, name: "failed", reason: "bad_answer" });
    assert.ok(phone.secretsWiped());
  }
});

test("steps out of order throw and change nothing; duplicates are refused", async () => {
  const s = setup();
  await assert.rejects(s.phone.acceptPairAnswer(V.happy.bodies.pair_answer), pairing.PairingStateError);
  assert.throws(() => s.phone.revealAccepted(), pairing.PairingStateError);
  await assert.rejects(s.phone.sealSession(PAYLOAD), pairing.PairingStateError);
  assert.equal(s.phone.state.name, "idle");

  const answer = s.board.pair(await s.phone.start());
  await assert.rejects(s.phone.start(), pairing.PairingStateError);
  const reveal = await s.phone.acceptPairAnswer(answer);
  await assert.rejects(s.phone.acceptPairAnswer(answer), pairing.PairingStateError);
  await assert.rejects(s.phone.sealSession(PAYLOAD), pairing.PairingStateError);
  assert.equal(s.phone.state.name, "answered");
  s.board.reveal(reveal);
  assert.deepEqual(s.board.reveal(reveal), { error: "pair_already_revealed" });
  s.phone.revealAccepted();
  s.clock.now += 2000;
  s.phone.confirmDigitsMatch();
  await assert.rejects(s.phone.sealSession(PAYLOAD), pairing.PairingStateError); // board not confirmed yet
  assert.equal(s.phone.state.name, "awaiting_press");

  s.board.press();
  await poll(s);
  await poll(s);
  const body = await s.phone.sealSession(PAYLOAD);
  await assert.rejects(s.phone.sealSession(PAYLOAD), pairing.PairingStateError);
  assert.equal(s.board.session(body).plaintext, PAYLOAD);
  assert.deepEqual(s.board.session(body), { error: "pair_used" });
});

test("a 'confirmed' status before the board accepted the reveal ends the pairing", async () => {
  const s = setup();
  const answer = s.board.pair(await s.phone.start());
  const reveal = await s.phone.acceptPairAnswer(answer);
  s.board.reveal(reveal); // the board has its keys; the phone has not had the 200
  await forge(s, "confirmed");
  assert.deepEqual(s.phone.state, { dontPress: true, name: "failed", reason: "out_of_order" });
  assert.ok(s.phone.secretsWiped());
});

test("statuses for another pair_id, or unknown words, are ignored", async () => {
  const s = setup();
  const pairId = await toCodeShown(s);
  await s.phone.onStatus({ pair_id: b64(randomBytes(16)), status: "refused" });
  await s.phone.onStatus({ pair_id: pairId, status: "bogus" });
  await s.phone.onStatus("confirmed");
  assert.equal(s.phone.state.name, "awaiting_press");
});

test("a second phone's request replaces an unconfirmed pairing; the first phone sees 'replaced'", async () => {
  const s = setup();
  const pairId = await toCodeShown(s);
  s.clock.now += 2000;
  const other = new pairing.PhonePairing({ crypto: s.crypto, hardwareUid: UID, now: () => s.clock.now });
  s.board.pair(await other.start());
  await poll(s);
  assert.deepEqual(s.phone.state, { dontPress: true, name: "failed", reason: "replaced" });
  assert.equal(s.phone.code, null);
  assert.ok(s.phone.secretsWiped());
});

test("a confirmed pairing makes another phone's request busy", async () => {
  const s = setup();
  await toConfirmed(s);
  const other = new pairing.PhonePairing({ crypto: s.crypto, hardwareUid: UID, now: () => s.clock.now });
  const answer = s.board.pair(await other.start());
  assert.deepEqual(answer, { error: "pair_busy" });
  other.boardError(answer.error);
  assert.deepEqual(other.state, { dontPress: true, name: "failed", reason: "busy" });
});

test("board errors map to failures and end the pairing", async () => {
  const expected = {
    pair_already_revealed: "board_error",
    pair_bad_request: "board_error",
    pair_busy: "busy",
    pair_expired: "expired",
    pair_internal: "board_error",
    pair_needs_button: "needs_replug",
    pair_not_confirmed: "board_error",
    pair_open_failed: "board_error",
    pair_rate_limited: "rate_limited",
    pair_refused: "refused",
    pair_replaced: "replaced",
    pair_unknown: "unknown",
    pair_used: "used",
  };
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(V.wire.errors).sort());
  for (const [name, reason] of Object.entries(expected)) {
    const s = setup();
    await toCodeShown(s);
    s.phone.boardError(name);
    assert.deepEqual(s.phone.state, { dontPress: true, name: "failed", reason }, name);
    assert.ok(s.phone.secretsWiped());
  }
});

test("timeouts: pair answer 10 s, reveal 200 10 s, press 120 s, send 5 min less a margin", async () => {
  const late = setup();
  const answer = late.board.pair(await late.phone.start());
  await late.phone.acceptPairAnswer(answer);
  late.clock.now += pairing.REVEAL_ANSWER_TIMEOUT_MS - 1;
  assert.equal(late.phone.state.name, "answered");
  late.clock.now += 1;
  assert.deepEqual(late.phone.state, { dontPress: true, name: "failed", reason: "timeout" });
  assert.throws(() => late.phone.revealAccepted(), pairing.PairingStateError);
  assert.ok(pairing.PAIR_ANSWER_TIMEOUT_MS + pairing.REVEAL_ANSWER_TIMEOUT_MS < pairing.REVEAL_WINDOW_MS);

  const hung = setup();
  const hungAnswer = hung.board.pair(await hung.phone.start());
  hung.clock.now += pairing.PAIR_ANSWER_TIMEOUT_MS - 1;
  assert.equal(hung.phone.state.name, "committed");
  hung.clock.now += 1;
  await assert.rejects(hung.phone.acceptPairAnswer(hungAnswer), pairing.PairingStateError); // too late
  assert.deepEqual(hung.phone.state, { dontPress: true, name: "failed", reason: "timeout" });

  const press = setup();
  await toCodeShown(press);
  const shownAt = press.clock.now;
  // The phone keeps polling (the board stays pending), so silence never fires.
  while (press.clock.now + 5000 < shownAt + pairing.PRESS_WINDOW_MS - 1) {
    press.clock.now += 5000;
    await poll(press);
  }
  press.clock.now = shownAt + pairing.PRESS_WINDOW_MS - 1;
  assert.equal(press.phone.state.name, "awaiting_press");
  press.clock.now += 1;
  assert.deepEqual(press.phone.state, { dontPress: true, name: "failed", reason: "expired" });
  assert.equal(press.phone.code, null);

  const send = setup();
  await toConfirmed(send);
  send.clock.now += pairing.SEND_WINDOW_MS - pairing.SEND_MARGIN_MS;
  await assert.rejects(send.phone.sealSession(PAYLOAD), pairing.PairingStateError);
  assert.deepEqual(send.phone.state, { dontPress: true, name: "failed", reason: "expired" });
  assert.ok(send.phone.secretsWiped());
});

test("the board refuses a session that was tampered with", async () => {
  const s = setup();
  await toConfirmed(s);
  const body = await s.phone.sealSession(PAYLOAD);
  const ct = unb64(body.ct);
  ct[ct.length - 1] ^= 1;
  assert.deepEqual(s.board.session({ ...body, ct: b64(ct) }), { error: "pair_open_failed" });
  assert.deepEqual(s.board.session({ ...body, ct: b64(ct) }), { error: "pair_open_failed" });
  assert.deepEqual(s.board.session({ ...body, ct: b64(ct) }), { error: "pair_refused" }); // the third ends it
  assert.deepEqual(s.board.session(body), { error: "pair_refused" });
});

test("reviewer attack: a sniffer's junk session does not stop the phone's real one", async () => {
  const s = setup();
  const pairId = await toConfirmed(s);
  const junk = { ct: b64(randomBytes(48)), nonce: b64(randomBytes(12)), pair_id: pairId, schema_version: 2 };
  assert.deepEqual(s.board.session(junk), { error: "pair_open_failed" });
  assert.equal(s.board.status(pairId).status, "confirmed");
  assert.equal(s.board.session(await s.phone.sealSession(PAYLOAD)).plaintext, PAYLOAD);
});

test("reviewer attack: 'press to start again' cannot confirm the attacker's digits", async () => {
  const s = setup();
  const attackerCrypto = webcrypto.createWebCryptoPairingCrypto();
  let attacker;
  let answer;
  for (let i = 0; i < 3; i += 1) {
    if (i > 0) s.clock.now += 2000;
    attacker = new pairing.PhonePairing({ crypto: attackerCrypto, hardwareUid: UID, now: () => s.clock.now });
    answer = s.board.pair(await attacker.start());
    assert.ok(answer.pair_id);
  }
  const pairId = answer.pair_id;
  assert.deepEqual(s.board.reveal(await attacker.acceptPairAnswer(answer)), { status: "pending" });
  s.clock.now += 3000 + 2000; // past "interrupted" (the replacements) and the guard
  assert.notEqual(s.board.shownCode(), null); // the attacker's digits on the LEDs
  const reply = s.board.pair(await s.phone.start()); // the honest phone
  assert.deepEqual(reply, { error: "pair_needs_button" });
  s.phone.boardError(reply.error);
  assert.deepEqual(s.phone.state, { dontPress: true, name: "failed", reason: "needs_replug" });
  assert.equal(s.board.status(pairId).status, "replaced");
  assert.equal(s.board.press(), "ignored"); // the person's press confirms nothing, grants nothing
  assert.equal(s.board.budget, 0);
  assert.equal(s.board.status(pairId).status, "replaced");
});

test("reviewer attack: a code swapped in during the interrupted interval is not shown or confirmable", async () => {
  const s = setup();
  const honest = s.board.pair(await s.phone.start());
  await s.phone.acceptPairAnswer(honest);
  s.clock.now += 2000;
  const attacker = new pairing.PhonePairing({ crypto: s.crypto, hardwareUid: UID, now: () => s.clock.now });
  const swap = s.board.pair(await attacker.start());
  const endedAt = s.clock.now;
  assert.deepEqual(s.board.reveal(await attacker.acceptPairAnswer(swap)), { status: "pending" });
  await poll(s);
  assert.deepEqual(s.phone.state, { dontPress: true, name: "failed", reason: "replaced" });
  s.clock.now += 2500;
  assert.equal(s.board.shownCode(), null);
  assert.equal(s.board.press(), "ignored");
  s.clock.now = endedAt + 3000 + 2000;
  assert.notEqual(s.board.shownCode(), null);
  assert.equal(s.board.press(endedAt + 3000 + 1999), "ignored");
  assert.equal(s.board.press(), "confirmed");
});

test("a press while waiting for a reveal or confirmed does not re-arm", async () => {
  const s = setup();
  for (let i = 0; i < 3; i += 1) {
    const p = new pairing.PhonePairing({ crypto: s.crypto, hardwareUid: UID, now: () => s.clock.now });
    s.board.pair(await p.start());
    s.clock.now += 2000;
  }
  assert.equal(s.board.press(), "ignored"); // waiting for a reveal
  assert.equal(s.board.budget, 0);
});

test("'They match' is enabled only after the digits were on screen for 2 s", async () => {
  const s = setup();
  await toCodeShown(s);
  assert.equal(s.phone.canConfirmDigits, false);
  assert.throws(() => s.phone.confirmDigitsMatch(), pairing.PairingStateError);
  s.clock.now += pairing.MATCH_ENABLE_MS - 1;
  assert.equal(s.phone.canConfirmDigits, false);
  s.clock.now += 1;
  assert.equal(s.phone.canConfirmDigits, true);
  s.phone.confirmDigitsMatch();
  assert.equal(s.phone.state.digitsConfirmed, true);
});

test("the reveal body can be fetched again for an HTTP retry, without re-deriving", async () => {
  const s = setup();
  const answer = s.board.pair(await s.phone.start());
  const first = await s.phone.acceptPairAnswer(answer);
  const calls = { ecdh: 0 };
  const ecdh = s.crypto.ecdhSharedX;
  s.crypto.ecdhSharedX = async (...args) => {
    calls.ecdh += 1;
    return ecdh(...args);
  };
  const again = s.phone.revealBody();
  assert.deepEqual(again, first);
  again.na = "tampered";
  assert.deepEqual(s.phone.revealBody(), first); // a copy each time
  assert.equal(calls.ecdh, 0);
  assert.deepEqual(s.board.reveal(first), { status: "pending" });
  assert.deepEqual(s.board.reveal(s.phone.revealBody()), { error: "pair_already_revealed" }); // the fake board is strict
  s.phone.revealAccepted();
  assert.throws(() => s.phone.revealBody(), pairing.PairingStateError);
  s.phone.cancel();
  assert.throws(() => s.phone.revealBody(), pairing.PairingStateError);
});

test("payload size limits and cancel", async () => {
  const s = setup();
  await toConfirmed(s);
  await assert.rejects(s.phone.sealSession(""), RangeError);
  await assert.rejects(s.phone.sealSession("x".repeat(pairing.MAX_PLAINTEXT_BYTES + 1)), RangeError);
  assert.equal(s.phone.state.name, "confirmed");
  s.phone.cancel();
  assert.deepEqual(s.phone.state, { dontPress: true, name: "failed", reason: "abandoned" });
  assert.ok(s.phone.secretsWiped());
  const idle = setup();
  idle.phone.cancel();
  assert.deepEqual(idle.phone.state, { dontPress: true, name: "failed", reason: "cancelled" });
});

test("the module itself uses no Node-only crypto and never logs", async () => {
  const { readFile } = await import("node:fs/promises");
  const path = await import("node:path");
  const modules = await loadPairingModules();
  for (const file of ["lib/setup/pairing.ts", "lib/setup/pairing-webcrypto.ts"]) {
    const source = await readFile(path.join(modules.repoRoot, file), "utf8");
    assert.doesNotMatch(source, /from "node:|require\(|from "crypto"/, file);
    assert.doesNotMatch(source, /console\./, file);
  }
  await modules.cleanup();
});

// --- Review 3: one meaning for a press; the phone fails closed --------------------------------

test("reviewer attack: jammed status polls and a pair during the code; the person's press does nothing", async () => {
  const s = setup();
  const honestId = await toCodeShown(s);
  s.clock.now += 2500;
  s.phone.confirmDigitsMatch();
  await poll(s);
  assert.equal(s.phone.mayPress, true); // "Now press the board's button once"
  // The attacker jams the phone's polls and sends pair: the board ends B.
  const attackerCrypto = webcrypto.createWebCryptoPairingCrypto();
  const attacker = new pairing.PhonePairing({ crypto: attackerCrypto, hardwareUid: UID, now: () => s.clock.now });
  assert.deepEqual(s.board.pair(await attacker.start()), { error: "pair_needs_button" });
  assert.equal(s.board.status(honestId).status, "replaced");
  // The phone hears nothing; within 1.5 s it stops saying "press".
  s.clock.now += pairing.MAY_PRESS_FRESH_MS;
  assert.equal(s.phone.mayPress, false);
  // The person's press lands anyway: ignored, nothing granted.
  assert.equal(s.board.press(), "ignored");
  assert.equal(s.board.budget, 0);
  // The attacker cannot put digits up.
  s.clock.now += 2000;
  const again = new pairing.PhonePairing({ crypto: attackerCrypto, hardwareUid: UID, now: () => s.clock.now });
  assert.deepEqual(s.board.pair(await again.start()), { error: "pair_needs_button" });
  assert.equal(s.board.shownCode(), null);
  // The silent phone fails closed within 10 s.
  s.clock.now += pairing.STATUS_SILENCE_MS;
  assert.deepEqual(s.phone.state, { dontPress: true, name: "failed", reason: "silence" });
  assert.equal(s.phone.mayPress, false);
  // A second press 117 s on: nothing to confirm.
  s.clock.now += 117_000;
  assert.equal(s.board.press(), "ignored");
  assert.equal(s.board.shownCode(), null);
});

test("mayPress: only after They match, with a MAC-valid pending for this pair_id from a poll sent < 1.5 s ago", async () => {
  const s = setup();
  const pairId = await toCodeShown(s);
  await poll(s);
  assert.equal(s.phone.mayPress, false); // the person has not tapped They match
  s.clock.now += 2000;
  s.phone.confirmDigitsMatch();
  assert.equal(s.phone.mayPress, false); // that pending answered a poll sent 2 s ago
  let p = s.phone.beginStatusPoll();
  await s.phone.onStatus({ mac: s.board.sign(pairId, "pending", p.nonce), status: "pending" }, p); // no pair_id
  assert.equal(s.phone.mayPress, false);
  await s.phone.onStatus({ pair_id: pairId, status: "pending" }, p); // no MAC
  assert.equal(s.phone.mayPress, false);
  await s.phone.onStatus({ mac: b64(randomBytes(32)), pair_id: pairId, status: "pending" }, p); // wrong MAC
  assert.equal(s.phone.mayPress, false);
  await s.phone.onStatus({ mac: s.board.sign(pairId, "pending", p.nonce), pair_id: pairId, status: "pending" }); // no poll
  assert.equal(s.phone.mayPress, false);
  await s.phone.onStatus({ mac: s.board.sign(pairId, "pending", p.nonce), pair_id: pairId, status: "pending" }, p);
  assert.equal(s.phone.mayPress, true);
  s.clock.now += pairing.MAY_PRESS_FRESH_MS - 1;
  assert.equal(s.phone.mayPress, true);
  s.clock.now += 1;
  assert.equal(s.phone.mayPress, false); // 1.5 s after the poll was SENT
  // A delayed answer to a poll sent 1.2 s ago gives only 0.3 s.
  p = s.phone.beginStatusPoll();
  s.clock.now += 1200;
  await s.phone.onStatus(s.board.status(pairId, p.nonce), p);
  assert.equal(s.phone.mayPress, true);
  s.clock.now += 300;
  assert.equal(s.phone.mayPress, false);
  await s.phone.onStatus({ status: "refused" }); // no pair_id: ignored even for failures
  assert.equal(s.phone.state.name, "awaiting_press");
});

test("mayPressUntil: the exact time mayPress turns false by itself, null while it is false", async () => {
  const s = setup();
  const pairId = await toCodeShown(s);
  assert.equal(s.phone.mayPressUntil, null);
  s.clock.now += 2000;
  s.phone.confirmDigitsMatch();
  assert.equal(s.phone.mayPressUntil, null);
  const p = s.phone.beginStatusPoll();
  const sentAt = s.clock.now;
  s.clock.now += 400;
  await s.phone.onStatus(s.board.status(pairId, p.nonce), p);
  assert.equal(s.phone.mayPressUntil, sentAt + pairing.MAY_PRESS_FRESH_MS);
  s.clock.now = sentAt + pairing.MAY_PRESS_FRESH_MS - 1;
  assert.equal(s.phone.mayPress, true);
  s.clock.now = sentAt + pairing.MAY_PRESS_FRESH_MS;
  assert.equal(s.phone.mayPress, false);
  assert.equal(s.phone.mayPressUntil, null);
});

test("status MAC: replay with another nonce, an older poll, or a second answer to one poll is ignored", async () => {
  const s = setup();
  const pairId = await toCodeShown(s);
  s.clock.now += 2000;
  s.phone.confirmDigitsMatch();
  const old = s.phone.beginStatusPoll();
  const oldAnswer = s.board.status(pairId, old.nonce);
  await s.phone.onStatus(oldAnswer, old);
  assert.equal(s.phone.mayPress, true);
  s.clock.now += 2000;
  assert.equal(s.phone.mayPress, false);
  // Replayed to the same poll object: one answer per poll.
  await s.phone.onStatus(oldAnswer, old);
  assert.equal(s.phone.mayPress, false);
  // Replayed against a new poll (another nonce): the MAC fails.
  const fresh = s.phone.beginStatusPoll();
  await s.phone.onStatus(oldAnswer, fresh);
  assert.equal(s.phone.mayPress, false);
  // An answer to an older poll once a newer one is in flight.
  const older = s.phone.beginStatusPoll();
  const newer = s.phone.beginStatusPoll();
  await s.phone.onStatus(s.board.status(pairId, older.nonce), older);
  assert.equal(s.phone.mayPress, false);
  await s.phone.onStatus(s.board.status(pairId, newer.nonce), newer);
  assert.equal(s.phone.mayPress, true);
  // A `confirmed` without a valid MAC never counts.
  s.clock.now += 1000;
  const c = s.phone.beginStatusPoll();
  await s.phone.onStatus({ mac: s.board.sign(pairId, "pending", c.nonce), pair_id: pairId, status: "confirmed" }, c);
  assert.equal(s.phone.state.name, "awaiting_press");
  await s.phone.onStatus({ pair_id: pairId, status: "confirmed" }, c);
  assert.equal(s.phone.state.name, "awaiting_press");
});

test("every failure sets dontPress and mayPress false", async () => {
  const errors = Object.keys(V.wire.errors);
  const statuses = ["replaced", "refused", "expired", "used", "unknown"];
  const cases = [
    ...errors.map((name) => (s) => s.phone.boardError(name)),
    ...statuses.map((status) => (s, id) => s.phone.onStatus({ pair_id: id, status })), // no MAC needed
    (s) => s.phone.digitsDoNotMatch(),
    (s) => s.phone.cancel(),
    (s) => {
      s.clock.now += pairing.STATUS_SILENCE_MS; // silence
    },
    (s) => {
      s.clock.now += pairing.PRESS_WINDOW_MS; // timeout
    },
  ];
  for (const fail of cases) {
    const s = setup();
    const id = await toCodeShown(s);
    s.clock.now += 2000;
    s.phone.confirmDigitsMatch();
    await poll(s);
    assert.equal(s.phone.mayPress, true);
    await fail(s, id);
    assert.equal(s.phone.state.name, "failed", String(fail));
    assert.equal(s.phone.state.dontPress, true);
    assert.equal(s.phone.mayPress, false);
    assert.equal(s.phone.code, null);
  }
  // Out of order and a crypto failure as well.
  const early = setup();
  await toCodeShown(early);
  await forge(early, "confirmed");
  assert.deepEqual(early.phone.state, { dontPress: true, name: "failed", reason: "out_of_order" });
  const broken = setup();
  broken.crypto.generateKeyPair = async () => {
    throw new Error("no randomness");
  };
  await assert.rejects(broken.phone.start());
  assert.deepEqual(broken.phone.state, { dontPress: true, name: "failed", reason: "crypto_failed" });
});

test("no status answer for 10 s while waiting for the press ends the pairing (silence)", async () => {
  const s = setup();
  await toCodeShown(s);
  s.clock.now += pairing.STATUS_SILENCE_MS - 1;
  assert.equal(s.phone.state.name, "awaiting_press");
  await s.phone.onStatus({ pair_id: s.phone.state.pairId, status: "pending" }); // unauthenticated: does not count
  s.clock.now += 1;
  assert.deepEqual(s.phone.state, { dontPress: true, name: "failed", reason: "silence" });

  const t = setup();
  await toCodeShown(t);
  t.clock.now += pairing.STATUS_SILENCE_MS - 1;
  await poll(t);
  t.clock.now += pairing.STATUS_SILENCE_MS - 1;
  assert.equal(t.phone.state.name, "awaiting_press");
  t.clock.now += 1;
  assert.deepEqual(t.phone.state, { dontPress: true, name: "failed", reason: "silence" });
});


test("the early-confirmed guard counts from the reveal's 200, not from sending it", async () => {
  const s = setup();
  const answer = s.board.pair(await s.phone.start());
  const reveal = await s.phone.acceptPairAnswer(answer);
  s.board.reveal(reveal);
  s.clock.now += 1500; // a slow 200
  s.phone.revealAccepted();
  s.clock.now += 1000; // 2.5 s after sending, 1 s after the 200
  await forge(s, "confirmed");
  assert.deepEqual(s.phone.state, { dontPress: true, name: "failed", reason: "out_of_order" });
});

test("one announced pair_needs_button per run goes uncounted; any other counts", async () => {
  const s = setup();
  s.board.budget = 0;
  const attempts = new pairing.PairingAttempts({ crypto: s.crypto, hardwareUid: UID, now: () => s.clock.now });
  assert.equal(s.board.pairReady(), false);
  const a = attempts.first({ pairReady: s.board.pairReady() });
  a.boardError(s.board.pair(await a.start()).error); // answers POST /pair, announced: uncounted
  assert.equal(a.state.reason, "needs_replug");
  assert.equal(a.neededReplugAtPairRequest, true);
  assert.equal(attempts.consecutiveFailures, 0);
  // A second announced one in the same run counts.
  const b = attempts.retryAfterPersonTap("person_tap", { pairReady: s.board.pairReady() });
  b.boardError(s.board.pair(await b.start()).error);
  assert.equal(attempts.consecutiveFailures, 1);
  assert.equal(attempts.mayBeInterference, false);
  // Unannounced (the app believed the board was ready): it counts.
  const c = attempts.retryAfterPersonTap("person_tap", { pairReady: true });
  await c.start();
  c.boardError("pair_needs_button");
  assert.equal(attempts.consecutiveFailures, 2);
  assert.equal(attempts.mayBeInterference, true);
});

test("a pair_needs_button after the answer, at the reveal or after the digits always counts", async () => {
  for (const stage of ["answered", "awaiting_press"]) {
    const s = setup();
    const attempts = new pairing.PairingAttempts({ crypto: s.crypto, hardwareUid: UID, now: () => s.clock.now });
    const a = attempts.first({ pairReady: false });
    const answer = s.board.pair(await a.start());
    const reveal = await a.acceptPairAnswer(answer);
    if (stage === "awaiting_press") {
      s.board.reveal(reveal);
      a.revealAccepted();
    }
    a.boardError("pair_needs_button");
    assert.equal(a.neededReplugAtPairRequest, false);
    assert.equal(attempts.consecutiveFailures, 1, stage);
  }
});

test("reviewer attack: an evil twin says pair_ready false and forges pair_needs_button at the reveal, 20 loops", async () => {
  const s = setup();
  const attempts = new pairing.PairingAttempts({ crypto: s.crypto, hardwareUid: UID, now: () => s.clock.now });
  let loops = 0;
  let stopped = false;
  for (let i = 0; i < 20; i += 1) {
    let current;
    try {
      current = i === 0 ? attempts.first({ pairReady: false }) : attempts.retryAfterPersonTap("person_tap", { pairReady: false });
    } catch (error) {
      assert.ok(error instanceof pairing.PairingStateError);
      stopped = true;
      break;
    }
    loops += 1;
    const answer = s.board.pair(await current.start()); // the twin answers the pair...
    s.clock.now += 2000;
    await current.acceptPairAnswer(answer);
    current.boardError("pair_needs_button"); // ...then forges needs_button at the reveal
  }
  assert.equal(stopped, true);
  assert.equal(loops, 2); // the interference stop after two
  assert.equal(attempts.mayBeInterference, true);
  assert.equal(attempts.hotspotRetryAllowed, false);
});

test("randomized sequences keep the phone's invariants", async () => {
  let seed = 0x1234abcd;
  const next = () => {
    seed ^= seed << 13;
    seed >>>= 0;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    seed >>>= 0;
    return seed;
  };
  let seals = 0;
  let pressesAllowed = 0;
  for (let run = 0; run < 80; run += 1) {
    const s = setup();
    const answer = s.board.pair(await s.phone.start());
    const reveal = await s.phone.acceptPairAnswer(answer);
    const id = answer.pair_id;
    let revealAcceptedAt = null;
    let matchedAt = null;
    let confirmedSeenAt = null;
    let lastAuthPendingSentAt = null; // send time of the latest poll answered by a MAC-valid pending
    const oldAnswers = [];
    for (let step = 0; step < 80; step += 1) {
      const op = next() % 10;
      try {
        if (op === 0 && revealAcceptedAt === null) {
          s.board.reveal(reveal);
          s.phone.revealAccepted();
          revealAcceptedAt = s.clock.now;
        } else if (op === 1) {
          s.phone.confirmDigitsMatch();
          if (matchedAt === null) matchedAt = s.clock.now;
        } else if (op === 2 || op === 3) {
          // A poll, answered after a delay, by the board, a replay, a forger without the key, or a fake hotspot.
          const p = s.phone.beginStatusPoll();
          s.clock.now += next() % 1600;
          const kind = next() % 6;
          let reply;
          let authentic = false;
          if (kind <= 1) {
            reply = s.board.status(id, p.nonce);
            authentic = reply.mac !== undefined;
          } else if (kind === 2 && oldAnswers.length > 0) {
            reply = oldAnswers[next() % oldAnswers.length];
          } else if (kind === 3) {
            reply = { mac: b64(randomBytes(32)), pair_id: id, status: next() % 2 ? "pending" : "confirmed" };
          } else if (kind === 4) {
            reply = { pair_id: next() % 2 ? id : b64(randomBytes(16)), status: "pending" };
          } else if (s.board.current?.statusKey && next() % 3 === 0) {
            reply = { mac: s.board.sign(id, "confirmed", p.nonce), pair_id: id, status: "confirmed" }; // fake hotspot
            authentic = true;
          } else {
            reply = { pair_id: id, status: "pending" };
          }
          const before = s.phone.state.name;
          await s.phone.onStatus(reply, p);
          if (reply.mac) oldAnswers.push(reply);
          if (authentic && reply.status === "pending" && before === "awaiting_press") lastAuthPendingSentAt = p.sentAtMs;
          if (before !== "confirmed" && s.phone.state.name === "confirmed") {
            assert.ok(authentic, "only a MAC-valid confirmed counts");
            confirmedSeenAt = s.clock.now;
          }
        } else if (op === 4) {
          if (s.phone.mayPress) s.board.press();
        } else if (op === 5) {
          await s.phone.sealSession(PAYLOAD);
          seals += 1;
          // The seal invariants.
          assert.ok(matchedAt !== null && revealAcceptedAt !== null && matchedAt - revealAcceptedAt >= pairing.MATCH_ENABLE_MS);
          assert.ok(confirmedSeenAt !== null && confirmedSeenAt - revealAcceptedAt >= pairing.PRESS_GUARD_MS);
        } else if (op === 6 && next() % 8 === 0) {
          s.phone.boardError("pair_replaced");
        }
      } catch (error) {
        if (!(error instanceof pairing.PairingStateError) && !(error instanceof pairing.PairingFailedError)) throw error;
      }
      s.clock.now += next() % 800;
      if (next() % 30 === 0) s.clock.now += next() % 20000;
      // mayPress only with a MAC-valid pending whose poll was sent < 1.5 s ago,
      // and the person's match, while waiting for the press.
      if (s.phone.mayPress) {
        pressesAllowed += 1;
        assert.ok(lastAuthPendingSentAt !== null && s.clock.now - lastAuthPendingSentAt < pairing.MAY_PRESS_FRESH_MS);
        assert.ok(matchedAt !== null);
        assert.equal(s.phone.state.name, "awaiting_press");
      }
      if (s.phone.state.name === "failed") assert.equal(s.phone.state.dontPress, true);
    }
  }
  assert.ok(seals > 0, "some runs reach a seal");
  assert.ok(pressesAllowed > 0, "some steps allow a press");
});

// --- Review 4 ---------------------------------------------------------------------------------

test("reviewer attack end to end: junk sessions after the press, withheld answers, replayed pending", async () => {
  const s = setup();
  const honestId = await toCodeShown(s);
  s.clock.now += 2500;
  s.phone.confirmDigitsMatch();
  // The attacker captures the board's authentic `pending` answer to this poll.
  const captured = s.phone.beginStatusPoll();
  const capturedAnswer = s.board.status(honestId, captured.nonce);
  await s.phone.onStatus(capturedAnswer, captured);
  assert.equal(s.phone.mayPress, true);
  assert.equal(s.board.press(), "confirmed"); // the person's press confirms B
  // The attacker withholds the board's real answers and sends 3 junk sessions.
  const junk = { ct: b64(randomBytes(48)), nonce: b64(randomBytes(12)), pair_id: honestId, schema_version: 2 };
  s.board.session(junk);
  s.board.session(junk);
  assert.deepEqual(s.board.session(junk), { error: "pair_refused" });
  assert.equal(s.board.budget, 0); // was 2 before this fix
  // It feeds the phone the captured pending in answer to every new poll. The
  // genuine one stops counting 1.5 s after its poll was sent.
  s.clock.now = captured.sentAtMs + pairing.MAY_PRESS_FRESH_MS;
  assert.equal(s.phone.mayPress, false);
  for (let i = 0; i < 12; i += 1) {
    s.clock.now += 1000;
    if (s.phone.state.name === "failed") break;
    const p = s.phone.beginStatusPoll();
    await s.phone.onStatus(capturedAnswer, p);
    assert.equal(s.phone.mayPress, false, `poll ${i}`);
  }
  assert.deepEqual(s.phone.state, { dontPress: true, name: "failed", reason: "silence" });
  // The attacker's own pairing: no budget, so no code A.
  const attacker = new pairing.PhonePairing({ crypto: s.crypto, hardwareUid: UID, now: () => s.clock.now });
  assert.deepEqual(s.board.pair(await attacker.start()), { error: "pair_needs_button" });
  assert.equal(s.board.press(), "ignored"); // the second press
  assert.equal(s.board.shownCode(), null);
});

test("expiry after a shown code leaves no budget; a grant during a shown code ends it", async () => {
  const s = setup();
  await toCodeShown(s);
  s.clock.now += 120_000;
  s.board.tick();
  assert.equal(s.board.budget, 0);
  const t = setup();
  const id = await toCodeShown(t);
  t.board.grant();
  assert.equal(t.board.status(id).status, "replaced");
  assert.equal(t.board.budget, 3);
  await poll(t);
  assert.deepEqual(t.phone.state, { dontPress: true, name: "failed", reason: "replaced" });
});

test("the phone's windows count from when it sent the request", async () => {
  // The pair answer's deadline: from sending the pair request.
  const r = setup();
  const answer = r.board.pair(await r.phone.start());
  r.clock.now += pairing.PAIR_ANSWER_TIMEOUT_MS; // the answer arrives exactly at the deadline
  await assert.rejects(r.phone.acceptPairAnswer(answer), pairing.PairingStateError);
  assert.deepEqual(r.phone.state, { dontPress: true, name: "failed", reason: "timeout" });
  // The reveal's 200 deadline: from sending the reveal.
  const q = setup();
  const qa = q.board.pair(await q.phone.start());
  q.clock.now += 5000; // a slow pair answer
  await q.phone.acceptPairAnswer(qa);
  q.clock.now += pairing.REVEAL_ANSWER_TIMEOUT_MS - 1;
  assert.equal(q.phone.state.name, "answered");
  q.clock.now += 1;
  assert.deepEqual(q.phone.state, { dontPress: true, name: "failed", reason: "timeout" });
  // Press window: from sending the reveal, not from its 200.
  const s = setup();
  const a = s.board.pair(await s.phone.start());
  const reveal = await s.phone.acceptPairAnswer(a);
  const sentAt = s.clock.now;
  s.board.reveal(reveal);
  s.clock.now += 5000; // a slow 200
  s.phone.revealAccepted();
  while (s.clock.now + 5000 < sentAt + pairing.PRESS_WINDOW_MS) {
    s.clock.now += 5000;
    await poll(s);
  }
  s.clock.now = sentAt + pairing.PRESS_WINDOW_MS - 1;
  assert.equal(s.phone.state.name, "awaiting_press");
  s.clock.now += 1;
  assert.deepEqual(s.phone.state, { dontPress: true, name: "failed", reason: "expired" });
  // Send window: from the send time of the poll that brought `confirmed`.
  const c = setup();
  const cid = await toCodeShown(c);
  c.clock.now += 2500;
  c.phone.confirmDigitsMatch();
  await poll(c);
  c.board.press();
  const p = c.phone.beginStatusPoll();
  c.clock.now += 900; // the answer arrives late
  await c.phone.onStatus(c.board.status(cid, p.nonce), p);
  assert.equal(c.phone.state.name, "confirmed");
  c.clock.now = p.sentAtMs + pairing.SEND_WINDOW_MS - pairing.SEND_MARGIN_MS - 1;
  assert.equal(c.phone.state.name, "confirmed");
  c.clock.now += 1;
  assert.deepEqual(c.phone.state, { dontPress: true, name: "failed", reason: "expired" });
});

test("PAIRING_PATHS use the AP server's /api/v1/provisioning prefix", async () => {
  const { readFile } = await import("node:fs/promises");
  const path = await import("node:path");
  const modules = await loadPairingModules();
  const contract = await readFile(path.join(modules.repoRoot, "firmware/include/provisioning_contract.h"), "utf8");
  await modules.cleanup();
  assert.match(contract, /"\/api\/v1\/provisioning\/session"/);
  assert.equal(pairing.PAIRING_PATHS.session, "/api/v1/provisioning/session");
  for (const value of Object.values(pairing.PAIRING_PATHS)) assert.match(value, /^\/api\/v1\/provisioning\//);
});

test("one answer per poll: a repeated answer to the same poll does not hold off silence", async () => {
  const s = setup();
  const id = await toCodeShown(s);
  const p = s.phone.beginStatusPoll();
  const answer = s.board.status(id, p.nonce);
  await s.phone.onStatus(answer, p);
  for (let i = 0; i < 12 && s.phone.state.name !== "failed"; i += 1) {
    s.clock.now += 1000;
    await s.phone.onStatus(answer, p);
  }
  assert.deepEqual(s.phone.state, { dontPress: true, name: "failed", reason: "silence" });
});

test("an answer to an older poll counts for nothing once a newer poll is out, even if the MAC is valid", async () => {
  const s = setup();
  const id = await toCodeShown(s);
  s.clock.now += 2000;
  s.phone.confirmDigitsMatch();
  const older = s.phone.beginStatusPoll();
  s.phone.beginStatusPoll();
  await s.phone.onStatus(s.board.status(id, older.nonce), older);
  assert.equal(s.phone.mayPress, false);
});

test("a pair_needs_button at POST /pair counts when /info said the board was ready", async () => {
  const s = setup();
  s.board.budget = 0;
  const attempts = new pairing.PairingAttempts({ crypto: s.crypto, hardwareUid: UID, now: () => s.clock.now });
  const a = attempts.first({ pairReady: true }); // /info said pair_ready: true
  a.boardError(s.board.pair(await a.start()).error);
  assert.equal(a.neededReplugAtPairRequest, true);
  assert.equal(attempts.consecutiveFailures, 1);
});

test("a MAC-valid answer with an unknown status word is ignored", async () => {
  const s = setup();
  await toCodeShown(s);
  s.clock.now += 3000;
  s.phone.confirmDigitsMatch();
  await forge(s, "bogus");
  assert.equal(s.phone.state.name, "awaiting_press");
  assert.equal(s.phone.mayPress, false);
});

// --- Review 5 ---------------------------------------------------------------------------------

test("reviewer attack F2: hung attempts count, so a run gives at most 2 attempts that reach the board", async () => {
  const s = setup();
  const attempts = new pairing.PairingAttempts({ crypto: s.crypto, hardwareUid: UID, now: () => s.clock.now });
  let reachedBoard = 0;
  let stopped = false;
  for (let i = 0; i < 70; i += 1) {
    let current;
    try {
      current = i === 0 ? attempts.first() : attempts.retryAfterPersonTap("person_tap");
    } catch (error) {
      assert.ok(error instanceof pairing.PairingStateError);
      stopped = true;
      break;
    }
    const answer = s.board.pair(await current.start()); // the relay sees our commitment...
    s.clock.now += 2000;
    if (!answer.error) {
      await current.acceptPairAnswer(answer); // ...and then withholds the reveal's 200
      reachedBoard += 1;
    }
    if (i % 2 === 0) s.clock.now += pairing.REVEAL_ANSWER_TIMEOUT_MS; // hung: times out
    // otherwise the person taps Try again on the hung attempt
  }
  assert.equal(stopped, true);
  assert.equal(reachedBoard, 2);
  assert.equal(attempts.consecutiveFailures, 2);
  assert.equal(attempts.mayBeInterference, true);
});

test("a network error counts as a failure and says don't press", async () => {
  const s = setup();
  const attempts = new pairing.PairingAttempts({ crypto: s.crypto, hardwareUid: UID, now: () => s.clock.now });
  const a = attempts.first();
  await a.start();
  a.networkError();
  assert.deepEqual(a.state, { dontPress: true, name: "failed", reason: "network_error" });
  assert.equal(attempts.consecutiveFailures, 1);
  const b = attempts.retryAfterPersonTap("person_tap");
  s.clock.now += 2000;
  await toCodeShown({ ...s, phone: b });
  b.networkError();
  assert.equal(b.code, null);
  assert.equal(attempts.mayBeInterference, true);
});
