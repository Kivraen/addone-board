// A fake board's hotspot for the controller tests: the board's pairing rules
// (firmware/src/pairing_core.*, as tests/setup-pairing-machine.test.mjs fakes
// them) written with node:crypto, behind the HTTP paths of the design's path
// table, plus a fake clock. Not a test file itself.

import { createDecipheriv, createECDH, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const sha256 = (...parts) => createHash("sha256").update(Buffer.concat(parts)).digest();
const hmac = (key, ...parts) => createHmac("sha256", key).update(Buffer.concat(parts)).digest();
const ascii = (text) => Buffer.from(text, "ascii");
const unb64 = (text) => Buffer.from(typeof text === "string" ? text : "", "base64url");
const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
const transcript = (uid, appPub, boardPub, na, nb) =>
  Buffer.concat([Buffer.from([uid.length]), ascii(uid), appPub, boardPub, na, nb]);
const codeOf = (t) => String(sha256(ascii("addone-sas-v1"), t).readUInt32BE(0) % 100000).padStart(5, "0");

export const UID = "AK_97D32912D195EDB9315B1824";

const ERROR_STATUS = {
  pair_already_revealed: 409,
  pair_bad_request: 400,
  pair_busy: 409,
  pair_expired: 410,
  pair_internal: 500,
  pair_needs_button: 409,
  pair_not_confirmed: 409,
  pair_open_failed: 400,
  pair_rate_limited: 429,
  pair_refused: 403,
  pair_replaced: 409,
  pair_unknown: 404,
  pair_used: 409,
};

// Lets pending promises and their continuations run (the noble port and
// node:crypto are synchronous under their promises).
export async function flush(rounds = 30) {
  for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

export class FakeClock {
  constructor(start = 1_000_000) {
    this.now = start;
    this.timers = new Map();
    this.seq = 0;
  }

  setTimeout(callback, ms) {
    this.seq += 1;
    this.timers.set(this.seq, { at: this.now + Math.max(0, ms), callback, seq: this.seq });
    return this.seq;
  }

  clearTimeout(handle) {
    this.timers.delete(handle);
  }

  async advance(ms) {
    const end = this.now + ms;
    for (;;) {
      await flush();
      const due = [...this.timers.values()].filter((t) => t.at <= end).sort((a, b) => a.at - b.at || a.seq - b.seq)[0];
      if (!due) break;
      this.timers.delete(due.seq);
      this.now = Math.max(this.now, due.at);
      due.callback();
    }
    this.now = end;
    await flush();
  }

  // Advance in small steps until `predicate()` holds (or `limitMs` passes).
  async until(predicate, limitMs = 30_000, stepMs = 50) {
    for (let waited = 0; waited <= limitMs; waited += stepMs) {
      if (predicate()) return true;
      await this.advance(stepMs);
    }
    return predicate();
  }
}

export class FakeBoard {
  constructor(clock, { uid = UID, firmwareVersion = "2.1.0", pairingScheme = "p256-commit-sas-v1" } = {}) {
    this.clock = clock;
    this.uid = uid;
    this.info = { firmware_version: firmwareVersion, hardware_uid: uid, pairing_scheme: pairingScheme };
    this.current = null;
    this.ended = new Map();
    this.budget = 3; // a boot into setup after power-on
    this.lastAnswerAt = null;
    this.lastEndAt = null;
    this.requests = []; // every request the phone sent, as sent
    this.inFlight = { status: 0 };
    this.maxInFlight = { status: 0 };
    this.overrides = {}; // path -> (request) => response | Promise | "drop" | "hang"
    this.received = []; // decrypted session payloads
    this.plaintextSessions = [];
  }

  // The hotspot's HTTP: what the phone's transport sees.
  http = (request) => {
    this.requests.push({ ...request, at: this.clock.now });
    const isStatus = request.path === "/api/v1/provisioning/pair/status";
    const override = this.overrides[request.path];
    let result = override ? override(request, this) : undefined;
    if (result === undefined) result = this.route(request);
    if (result === "hang") {
      // Never answered; the phone gives up at its deadline (request.timeoutMs).
      if (isStatus) {
        this.track(1);
        // (1 ms early, so a poll the phone starts AT its deadline is not counted twice)
        this.clock.setTimeout(() => this.track(-1), request.timeoutMs - 1);
      }
      return new Promise(() => undefined);
    }
    if (result === "drop") return Promise.reject(new TypeError("Network request failed"));
    if (result && typeof result.delayMs === "number") {
      // Answered after delayMs of board time (a slow hotspot).
      if (isStatus) this.track(1);
      return new Promise((resolve) => {
        this.clock.setTimeout(() => {
          if (isStatus) this.track(-1);
          resolve(result.response ?? this.route(request));
        }, result.delayMs);
      });
    }
    if (isStatus) {
      this.track(1);
      return Promise.resolve(result).then((value) => {
        this.track(-1);
        return value;
      });
    }
    return Promise.resolve(result);
  };

  track(delta) {
    this.inFlight.status += delta;
    this.maxInFlight.status = Math.max(this.maxInFlight.status, this.inFlight.status);
  }

  route(request) {
    const { method, path } = request;
    if (method === "GET" && path === "/api/v1/provisioning/info") {
      return this.ok({
        device_ap_ssid: "AddOne-TEST",
        pair_ready: this.pairReady(),
        provisioning_state: "ready",
        schema_version: 1,
        ...this.info,
      });
    }
    if (method === "POST" && path === "/api/v1/provisioning/pair") return this.answer(this.pair(request.body));
    if (method === "POST" && path === "/api/v1/provisioning/pair/reveal") return this.answer(this.reveal(request.body));
    if (method === "GET" && path === "/api/v1/provisioning/pair/status") {
      const nonce = unb64(request.query?.nonce);
      if (nonce.length !== 16) return this.answer({ error: "pair_bad_request" });
      return this.ok(this.status(request.query?.pair_id, nonce));
    }
    if (method === "POST" && path === "/api/v1/provisioning/session") {
      const body = request.body ?? {};
      if (body.schema_version === 1) {
        this.plaintextSessions.push(body);
        return this.ok({ accepted: true, next_step: "connect_to_cloud", reboot_required: false, schema_version: 1 });
      }
      const result = this.session(body);
      if (result.error) return this.answer(result);
      this.received.push(result.plaintext);
      return this.ok({ accepted: true, next_step: "connect_to_cloud", reboot_required: false, schema_version: 1 });
    }
    return { body: { error: "not_found" }, status: 404 };
  }

  ok(body) {
    return { body, status: 200 };
  }

  answer(result) {
    if (result && result.error) return { body: { error: result.error }, status: ERROR_STATUS[result.error] ?? 500 };
    return this.ok(result);
  }

  pair(body) {
    const commit = unb64(body?.commit);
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
    const c = this.check(body?.pair_id);
    if (c.error) return c;
    if (c.phase !== "awaiting_reveal") {
      // An exact repeat of the accepted reveal is answered 200.
      return c.revealKey === JSON.stringify(body) ? { status: "pending" } : { error: "pair_already_revealed" };
    }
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
    c.revealKey = JSON.stringify(body);
    c.since = this.clock.now;
    c.visibleAt = this.interrupted() ? this.lastEndAt + 3000 : this.clock.now;
    c.failedOpens = 0;
    return { status: "pending" };
  }

  grant() {
    if (this.current && this.current.phase !== "confirmed") this.end("replaced");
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

  status(pairId, nonce) {
    this.tick();
    if (this.current?.pairId === pairId) {
      const status = this.current.phase === "confirmed" ? "confirmed" : "pending";
      const answer = { pair_id: pairId, status };
      if (this.current.statusKey) answer.mac = this.sign(pairId, status, nonce);
      return answer;
    }
    return { pair_id: pairId, status: this.ended.get(pairId) ?? "unknown" };
  }

  sign(pairId, status, nonce) {
    return b64(hmac(this.current.statusKey, ascii("addone-pair-status-v1"), ascii(pairId), ascii(status), Buffer.from(nonce)));
  }

  session(body) {
    const c = this.check(body.pair_id);
    if (c.error) return c;
    if (c.phase !== "confirmed") return { error: "pair_not_confirmed" };
    try {
      const ct = unb64(body.ct);
      const nonce = unb64(body.nonce);
      if (nonce.length !== 12 || ct.length <= 16) return { error: "pair_bad_request" };
      const decipher = createDecipheriv("aes-256-gcm", c.key, nonce, { authTagLength: 16 });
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
    if (this.current && (this.current.phase === "code_shown" || this.current.phase === "confirmed")) this.budget = 0;
    if (this.current) this.ended.set(this.current.pairId, outcome);
    if (this.current && outcome !== "used") this.lastEndAt = this.clock.now;
    this.current = null;
    return error ? { error } : undefined;
  }

  // Requests by path, in order.
  sent(path) {
    return this.requests.filter((request) => request.path === path);
  }
}
