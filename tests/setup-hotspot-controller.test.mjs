import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test, { after, before } from "node:test";

import { FakeBoard, FakeClock, UID, flush } from "./setup-hotspot-fake-board.mjs";
import { loadHotspotModules } from "./setup-hotspot-loader.mjs";

// The hotspot controller (lib/setup/hotspot-pairing.ts) with the noble port,
// against a fake board (tests/setup-hotspot-fake-board.mjs) that follows the
// board's pairing rules behind the design's HTTP paths. The "person" is the
// test: it compares the digits, taps, and presses the board only while the
// phone says so.

let hotspot;
let noble;
let pairing;
let cleanup = async () => undefined;

before(async () => {
  const modules = await loadHotspotModules();
  hotspot = modules.hotspot;
  noble = modules.noble;
  pairing = modules.pairing;
  cleanup = modules.cleanup;
});

after(async () => {
  await cleanup();
});

const PAYLOAD = {
  claim_token: "claim-token-SECRET-1234",
  hardware_profile_hint: "addone-v1",
  onboarding_session_id: "3f2b8c1a-9d4e-4b6f-8a21-0c5d7e9f1a2b",
  schema_version: 1,
  wifi_password: "wifi-password-SECRET-5678",
  wifi_ssid: "Test Network",
};

const PATHS = {
  info: "/api/v1/provisioning/info",
  pair: "/api/v1/provisioning/pair",
  reveal: "/api/v1/provisioning/pair/reveal",
  session: "/api/v1/provisioning/session",
  status: "/api/v1/provisioning/pair/status",
};

const NEW_SETUP = { kind: "new_setup" };
const owned = (cloud) => ({ cloud: { firmwareVersion: "2.1.0", hardwareUid: UID, ...cloud }, kind: "owned_wifi_change" });

// Every view the controller emits must fail closed.
function checkView(view) {
  const text = view.lines.join(" ");
  if (!view.mayPress) {
    assert.ok(!/Now press/.test(text), `press instruction without mayPress: ${text}`);
    assert.equal(view.dontPress, true);
  } else {
    assert.equal(view.screen, "press");
    assert.match(text, /^Now press the board's button once — only if the board shows \d{5}\.$/);
  }
  if (view.screen === "failure") {
    assert.equal(view.lines[0], "Don't press the button.");
    assert.equal(view.dontPress, true);
    assert.equal(view.mayPress, false);
  }
  if (view.screen === "digits") {
    assert.deepEqual(view.lines, ["Don't press yet.", `Does the board show ${view.code}?`]);
    assert.equal(view.spokenLines[1], `Does the board show ${view.code.split("").join(" ")}?`);
  }
  if (view.screen === "connecting" || view.screen === "sending") assert.equal(view.lines[0], "Don't press the button.");
}

function setup({ board: boardOptions, context = NEW_SETUP, http } = {}) {
  const clock = new FakeClock();
  const board = new FakeBoard(clock, boardOptions);
  const logs = [];
  const outcomes = [];
  const views = [];
  const controller = new hotspot.HotspotSetupController({
    clock: {
      clearTimeout: (handle) => clock.clearTimeout(handle),
      now: () => clock.now,
      setTimeout: (callback, ms) => clock.setTimeout(callback, ms),
    },
    context,
    crypto: noble.createNoblePairingCrypto({ randomBytes: (n) => new Uint8Array(randomBytes(n)) }),
    http: http ?? board.http,
    log: (event, details) => logs.push({ details, event }),
    onOutcome: (outcome) => outcomes.push(outcome),
  });
  controller.subscribe((view) => {
    checkView(view);
    views.push(view);
  });
  return { board, clock, controller, logs, outcomes, views };
}

// Connect, then wait for the digits with They match enabled.
async function toDigits(s) {
  void s.controller.begin(PAYLOAD);
  assert.ok(await s.clock.until(() => s.controller.view.screen === "digits" && s.controller.view.canConfirmDigits));
}

// The person: digits match, tap They match, press only while told to.
async function personConfirms(s) {
  await toDigits(s);
  assert.equal(s.controller.view.code, s.board.shownCode()); // the person compares
  s.controller.confirmDigitsMatch();
  assert.ok(await s.clock.until(() => s.controller.view.mayPress));
  assert.equal(s.board.press(), "confirmed");
}

test("happy path: exactly one v2 session POST that opens to the payload; same uid for T and the outcome", async () => {
  const s = setup();
  await personConfirms(s);
  assert.ok(await s.clock.until(() => s.outcomes.length > 0));
  await s.clock.advance(5_000);

  const sessions = s.board.sent(PATHS.session);
  assert.equal(sessions.length, 1);
  assert.deepEqual(Object.keys(sessions[0].body).sort(), ["ct", "nonce", "pair_id", "schema_version"]);
  assert.equal(sessions[0].body.schema_version, 2);
  assert.equal(s.board.received.length, 1);
  assert.deepEqual(JSON.parse(s.board.received[0]), PAYLOAD);
  assert.equal(s.board.plaintextSessions.length, 0);
  assert.equal(s.outcomes.length, 1);
  assert.equal(s.outcomes[0].kind, "accepted");
  assert.equal(s.outcomes[0].hardwareUid, UID);
  assert.equal(s.outcomes[0].response.accepted, true);

  // Request shapes the board must accept.
  assert.deepEqual(Object.keys(s.board.sent(PATHS.pair)[0].body), ["commit"]);
  assert.deepEqual(Object.keys(s.board.sent(PATHS.reveal)[0].body).sort(), ["app_pub", "na", "pair_id"]);
  for (const poll of s.board.sent(PATHS.status)) assert.deepEqual(Object.keys(poll.query).sort(), ["nonce", "pair_id"]);
  assert.equal(s.board.sent(PATHS.info)[0].method, "GET");
  // The digits screen came before the press screen, and Now press only after They match.
  const screens = s.views.map((view) => view.screen);
  assert.ok(screens.indexOf("digits") < screens.indexOf("press"));
  assert.equal(s.controller.view.screen, "done");
});

test("status polls: one in flight, each timed out at <= 1 s, at least one a second, a fresh nonce each", async () => {
  const s = setup();
  let n = 0;
  // Some polls hang (no answer), some are slow, most answer at once.
  s.board.overrides[PATHS.status] = () => {
    n += 1;
    if (n % 4 === 0) return "hang";
    if (n % 4 === 1) return { delayMs: 600 };
    return undefined;
  };
  await toDigits(s);
  s.controller.confirmDigitsMatch();
  await s.clock.advance(8_000);

  const polls = s.board.sent(PATHS.status);
  assert.ok(polls.length >= 8, `only ${polls.length} polls in 8 s`);
  assert.equal(s.board.maxInFlight.status, 1);
  for (const poll of polls) assert.ok(poll.timeoutMs <= 1000, `timeout ${poll.timeoutMs}`);
  const nonces = polls.map((poll) => poll.query.nonce);
  assert.equal(new Set(nonces).size, nonces.length);
  for (const nonce of nonces) assert.equal(Buffer.from(nonce, "base64url").length, 16);
  for (let i = 1; i < polls.length; i += 1) {
    assert.ok(polls[i].at - polls[i - 1].at <= 1000, `gap ${polls[i].at - polls[i - 1].at} ms`);
  }
  assert.equal(s.controller.view.screen, "press"); // hung polls alone did not end it (under 10 s silence)
});

test("a MAC-less or replayed `pending` never allows the press", async () => {
  for (const mode of ["no_mac", "replay", "wrong_mac"]) {
    const s = setup();
    let first = null;
    s.board.overrides[PATHS.status] = (request, board) => {
      const real = board.route(request);
      if (mode === "no_mac") return { body: { pair_id: real.body.pair_id, status: "pending" }, status: 200 };
      if (mode === "wrong_mac") return { body: { ...real.body, mac: "A".repeat(43) }, status: 200 };
      first ??= real; // the first answer (to the first poll's nonce), replayed for every later poll
      return first;
    };
    await toDigits(s);
    s.controller.confirmDigitsMatch();
    for (let i = 0; i < 40; i += 1) {
      await s.clock.advance(200);
      assert.equal(s.controller.view.mayPress, false, mode);
    }
    assert.equal(s.board.press(), "confirmed"); // even if pressed anyway, nothing is sealed without a MAC-valid confirmed
    await s.clock.advance(12_000);
    assert.equal(s.board.sent(PATHS.session).length, 0, mode);
    assert.equal(s.controller.view.screen, "failure", mode); // silence after 10 s without a valid answer
    assert.equal(s.controller.view.failureReason, "silence");
  }
});

test("every failure reason shows Don't press the button and never a press instruction", async () => {
  const reasons = [
    "bad_answer", "board_error", "busy", "abandoned", "cancelled", "crypto_failed", "digits_mismatch", "expired",
    "needs_replug", "network_error", "out_of_order", "rate_limited", "silence", "timeout", "refused", "replaced",
    "unknown", "used", "info_unreachable", "not_ready",
  ];
  for (const reason of reasons) {
    for (const interference of [false, true]) {
      const text = hotspot.failureCopy(reason, interference);
      assert.ok(text.startsWith("Don't press the button. "), `${reason}: ${text}`);
      assert.ok(!/Now press|press the board's button/i.test(text), reason);
    }
  }
  assert.equal(hotspot.failureCopy("replaced", false), "Don't press the button. Pairing was interrupted. Tap Try again.");
  assert.equal(
    hotspot.failureCopy("digits_mismatch", false),
    "Don't press the button. Someone nearby may be imitating your board. Move closer, or set it up over USB.",
  );
  assert.equal(hotspot.failureCopy("needs_replug", false), "Don't press the button. Unplug the board, plug it back in, then tap Try again.");
  assert.equal(hotspot.failureCopy("busy", false), hotspot.failureCopy("needs_replug", false));
  assert.equal(
    hotspot.failureCopy("timeout", false),
    "Don't press the button. The board stopped answering. Check you are still on the AddOne network, then tap Try again.",
  );
  assert.equal(hotspot.failureCopy("rate_limited", false), "Don't press the button. The board is busy. Tap Try again in a moment.");
  assert.equal(hotspot.failureCopy("out_of_order", false), "Don't press the button. Pairing stopped. Tap Try again.");
  assert.equal(hotspot.failureCopy("timeout", true), "Don't press the button. Someone nearby may be interfering. Set it up over USB.");

  // And end to end, through the board's answers (checkView runs on every view).
  const cases = [
    ["replaced", (s) => (s.board.overrides[PATHS.status] = (r) => ({ body: { pair_id: r.query.pair_id, status: "replaced" }, status: 200 }))],
    ["refused", (s) => (s.board.overrides[PATHS.reveal] = () => ({ body: { error: "pair_refused" }, status: 403 }))],
    ["expired", (s) => (s.board.overrides[PATHS.pair] = () => ({ body: { error: "pair_expired" }, status: 410 }))],
    ["unknown", (s) => (s.board.overrides[PATHS.status] = (r) => ({ body: { pair_id: r.query.pair_id, status: "unknown" }, status: 200 }))],
    ["needs_replug", (s) => (s.board.overrides[PATHS.pair] = () => ({ body: { error: "pair_needs_button" }, status: 409 }))],
    ["busy", (s) => (s.board.overrides[PATHS.pair] = () => ({ body: { error: "pair_busy" }, status: 409 }))],
    ["rate_limited", (s) => (s.board.overrides[PATHS.pair] = () => ({ body: { error: "pair_rate_limited" }, status: 429 }))],
    ["board_error", (s) => (s.board.overrides[PATHS.pair] = () => ({ body: { error: "pair_internal" }, status: 500 }))],
    ["bad_answer", (s) => (s.board.overrides[PATHS.pair] = () => ({ body: { board_pub: "AAAA", nb: "AAAA", pair_id: "x" }, status: 200 }))],
    ["timeout", (s) => (s.board.overrides[PATHS.pair] = () => "hang")],
    ["network_error", (s) => (s.board.overrides[PATHS.pair] = () => "drop")],
    ["used", (s) => (s.board.overrides[PATHS.status] = (r) => ({ body: { pair_id: r.query.pair_id, status: "used" }, status: 200 }))],
  ];
  for (const [reason, arrange] of cases) {
    const s = setup();
    arrange(s);
    void s.controller.begin(PAYLOAD);
    assert.ok(await s.clock.until(() => s.controller.view.screen === "failure", 20_000), reason);
    assert.equal(s.controller.view.failureReason, reason);
    assert.equal(s.controller.view.lines[0], "Don't press the button.");
    assert.equal(s.board.sent(PATHS.session).length, 0, reason);
  }
});

test("a board confirmation before They match ends the pairing (out_of_order); nothing is sealed", async () => {
  const s = setup();
  await toDigits(s);
  assert.equal(s.board.press(), "confirmed"); // pressed before the phone asked
  assert.ok(await s.clock.until(() => s.controller.view.screen === "failure"));
  assert.equal(s.controller.view.failureReason, "out_of_order");
  assert.equal(s.board.sent(PATHS.session).length, 0);
});

test("They don't match ends it; no restart without a tap; Try again starts exactly one new pairing", async () => {
  const s = setup();
  await toDigits(s);
  s.controller.digitsDoNotMatch();
  await flush();
  assert.equal(s.controller.view.failureReason, "digits_mismatch");
  assert.equal(s.controller.view.canRetry, true);
  assert.equal(s.controller.view.recommendUsb, true);
  const pairsBefore = s.board.sent(PATHS.pair).length;
  await s.clock.advance(120_000);
  assert.equal(s.board.sent(PATHS.pair).length, pairsBefore); // the phone never re-pairs by itself
  s.board.grant(); // the person unplugged and replugged the board
  void s.controller.tryAgain();
  assert.ok(await s.clock.until(() => s.controller.view.screen === "digits"));
  assert.equal(s.board.sent(PATHS.pair).length, pairsBefore + 1);
});

test("two failures in a row: no more hotspot retries, USB recommended", async () => {
  const s = setup();
  await toDigits(s);
  s.controller.digitsDoNotMatch();
  await flush();
  s.board.grant();
  void s.controller.tryAgain();
  assert.ok(await s.clock.until(() => s.controller.view.screen === "digits" && s.controller.view.canConfirmDigits));
  s.controller.digitsDoNotMatch();
  await flush();
  const view = s.controller.view;
  assert.equal(view.screen, "failure");
  assert.deepEqual(view.lines, ["Don't press the button.", "Someone nearby may be interfering. Set it up over USB."]);
  assert.equal(view.canRetry, false);
  assert.equal(view.hotspotRetryAllowed, false);
  assert.equal(view.recommendUsb, true);
  const requestsBefore = s.board.requests.length;
  await s.controller.tryAgain();
  await s.clock.advance(5_000);
  assert.equal(s.board.requests.length, requestsBefore); // not even /info
});

test("pair_ready false: 'unplug, plug back in' before any pair request; then one uncounted pair_needs_button", async () => {
  const s = setup();
  s.board.budget = 0;
  void s.controller.begin(PAYLOAD);
  assert.ok(await s.clock.until(() => s.controller.view.screen === "failure"));
  assert.equal(s.controller.view.failureReason, "not_ready");
  assert.deepEqual(s.controller.view.lines, ["Don't press the button.", "Unplug the board, plug it back in, then tap Try again."]);
  assert.equal(s.board.sent(PATHS.pair).length, 0);
  // Tapped Try again without replugging: one pair request, answered pair_needs_button, not counted.
  void s.controller.tryAgain();
  assert.ok(await s.clock.until(() => s.controller.view.failureReason === "needs_replug"));
  assert.equal(s.controller.pairingAttempts.consecutiveFailures, 0);
  // Replugged now: pairs and finishes.
  s.board.grant();
  void s.controller.tryAgain();
  assert.ok(await s.clock.until(() => s.controller.view.screen === "digits" && s.controller.view.canConfirmDigits));
  s.controller.confirmDigitsMatch();
  assert.ok(await s.clock.until(() => s.controller.view.mayPress));
  s.board.press();
  assert.ok(await s.clock.until(() => s.outcomes.length === 1));
  assert.equal(s.outcomes[0].kind, "accepted");
});

test("the reveal retry sends the identical body, and the board's 200 to the repeat is taken", async () => {
  const s = setup();
  let reveals = 0;
  s.board.overrides[PATHS.reveal] = (request, board) => {
    reveals += 1;
    if (reveals === 1) {
      board.route(request); // the board took it, but the answer was lost
      return "drop";
    }
    return undefined;
  };
  await toDigits(s);
  const sent = s.board.sent(PATHS.reveal);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1].body, sent[0].body);
  assert.ok(sent[1].timeoutMs <= 10_000);
  assert.ok(s.logs.some((entry) => entry.event === "pairing_reveal_retry"));
});

test("the reveal gives up inside the 10 s window and counts it", async () => {
  const s = setup();
  s.board.overrides[PATHS.reveal] = () => "hang";
  void s.controller.begin(PAYLOAD);
  assert.ok(await s.clock.until(() => s.controller.view.screen === "failure", 20_000));
  assert.ok(["timeout", "network_error"].includes(s.controller.view.failureReason));
  const reveals = s.board.sent(PATHS.reveal);
  assert.ok(reveals.length <= 3);
  assert.ok(reveals.at(-1).at - reveals[0].at < 10_000);
  assert.equal(s.controller.pairingAttempts.consecutiveFailures, 1);
});

test("cancel on an unfinished pairing counts as abandoned", async () => {
  const s = setup();
  await toDigits(s);
  s.controller.cancel();
  assert.equal(s.controller.pairingAttempts.current.state.reason, "abandoned");
  assert.equal(s.controller.pairingAttempts.consecutiveFailures, 1);
  assert.equal(s.controller.view.screen, "idle");
});

test("a failed session answer: failure screen with Don't press and replug copy, no outcome, never re-sealed, nothing in plaintext", async () => {
  for (const [status, error] of [
    [400, "session_invalid"],
    [403, "pairing_required"],
    [500, "storage_failed"],
    [400, "pair_open_failed"],
  ]) {
    const s = setup();
    s.board.overrides[PATHS.session] = () => ({ body: { accepted: false, error, schema_version: 1 }, status });
    await personConfirms(s);
    assert.ok(await s.clock.until(() => s.controller.view.screen === "failure"));
    await s.clock.advance(10_000);
    assert.equal(s.board.sent(PATHS.session).length, 1, error);
    assert.equal(s.outcomes.length, 0, error);
    assert.equal(s.controller.view.failureReason, "session_failed");
    assert.deepEqual(s.controller.view.lines, [
      "Don't press the button.",
      "The board did not take the Wi-Fi details. Unplug the board, plug it back in, then tap Try again.",
    ]);
    assert.equal(s.controller.view.canRetry, true);
    assert.equal(s.board.plaintextSessions.length, 0);
    assert.equal(s.controller.holdsSetupDetails, false); // sealed once, then dropped
    assert.ok(s.logs.some((entry) => entry.event === "pairing_session_failed" && entry.details.error === error));
  }
});

test("one replug copy for new and owned boards (the firmware re-arms an owned board on power-on too)", async () => {
  const s = setup({ context: owned({}) });
  s.board.overrides[PATHS.session] = () => ({ body: { accepted: false, error: "storage_failed", schema_version: 1 }, status: 500 });
  await personConfirms(s);
  assert.ok(await s.clock.until(() => s.controller.view.screen === "failure"));
  assert.deepEqual(s.controller.view.lines, [
    "Don't press the button.",
    "The board did not take the Wi-Fi details. Unplug the board, plug it back in, then tap Try again.",
  ]);
  assert.equal(s.controller.view.canRetry, true);
  assert.equal(hotspot.PAIRING_COPY.replugRecovery, undefined);
  for (const reason of ["needs_replug", "busy", "not_ready"]) {
    assert.equal(hotspot.failureCopy(reason, false), "Don't press the button. Unplug the board, plug it back in, then tap Try again.");
  }
});

test("409 busy to the session: 'busy, tap Try again' resends the IDENTICAL body while the send window lasts", async () => {
  const s = setup();
  let busy = true;
  s.board.overrides[PATHS.session] = () =>
    busy ? { body: { accepted: false, error: "busy", schema_version: 1 }, status: 409 } : undefined;
  await personConfirms(s);
  assert.ok(await s.clock.until(() => s.controller.view.screen === "failure"));
  assert.equal(s.controller.view.failureReason, "session_busy");
  assert.deepEqual(s.controller.view.lines, [
    "Don't press the button.",
    "The board is busy. Wait a moment, then tap Try again.",
  ]);
  assert.equal(s.controller.view.canRetry, true);
  await s.clock.advance(5_000);
  assert.equal(s.board.sent(PATHS.session).length, 1); // nothing without a tap
  busy = false;
  await s.controller.tryAgain(PAYLOAD);
  await s.clock.advance(1_000);
  const sessions = s.board.sent(PATHS.session);
  assert.equal(sessions.length, 2);
  assert.deepEqual(sessions[1].body, sessions[0].body);
  assert.equal(s.board.sent(PATHS.info).length, 1); // no new pairing
  assert.equal(s.outcomes[0].kind, "accepted");
  assert.equal(s.board.received.length, 1);

  // After the send window, Try again on busy shows the replug copy instead.
  const t = setup();
  t.board.overrides[PATHS.session] = () => ({ body: { accepted: false, error: "busy", schema_version: 1 }, status: 409 });
  await personConfirms(t);
  assert.ok(await t.clock.until(() => t.controller.view.screen === "failure"));
  await t.clock.advance(pairing.SEND_WINDOW_MS);
  await t.controller.tryAgain(PAYLOAD);
  assert.equal(t.controller.view.failureReason, "session_failed");
  assert.equal(t.board.sent(PATHS.session).length, 1);
});

test("a payload the board's codec would refuse is never sent or sealed: no request at all", async () => {
  for (const [patch, error] of [
    [{ wifi_ssid: "x".repeat(33) }, "ssid_invalid"],
    [{ wifi_ssid: "é".repeat(17) }, "ssid_invalid"], // 34 bytes, 17 characters
    [{ wifi_password: "p".repeat(64) }, "password_invalid"],
    [{ claim_token: "" }, "claim_token_missing"],
    [{ onboarding_session_id: "not-a-uuid" }, "session_id_invalid"],
    [{ schema_version: 2 }, "bad_schema_version"],
  ]) {
    const s = setup();
    await s.controller.begin({ ...PAYLOAD, ...patch });
    assert.equal(s.controller.view.screen, "failure", error);
    assert.equal(s.controller.view.failureReason, "payload_invalid");
    assert.equal(s.controller.view.lines[0], "Don't press the button.");
    assert.equal(s.controller.view.canRetry, false);
    assert.equal(s.board.requests.length, 0);
    assert.equal(s.controller.holdsSetupDetails, false);
    assert.ok(s.logs.some((entry) => entry.event === "hotspot_payload_invalid" && entry.details.error === error));
  }
});

test("503 not_available: the IDENTICAL sealed body is sent again inside the send window, never re-sealed", async () => {
  const s = setup();
  let n = 0;
  s.board.overrides[PATHS.session] = () => {
    n += 1;
    if (n <= 2) return { body: { accepted: false, error: "not_available", schema_version: 1 }, status: 503 };
    return undefined;
  };
  await personConfirms(s);
  assert.ok(await s.clock.until(() => s.outcomes.length > 0, 30_000));
  const sessions = s.board.sent(PATHS.session);
  assert.equal(sessions.length, 3);
  for (const sent of sessions) assert.deepEqual(sent.body, sessions[0].body);
  assert.equal(s.board.received.length, 1);
  assert.deepEqual(JSON.parse(s.board.received[0]), PAYLOAD);
  assert.equal(s.outcomes[0].kind, "accepted");

  // Always not_available: resent until the send window (5 min less the margin) runs out, then the failure screen.
  const t = setup();
  t.board.overrides[PATHS.session] = () => ({ body: { accepted: false, error: "not_available", schema_version: 1 }, status: 503 });
  await personConfirms(t);
  const confirmedAt = t.clock.now;
  assert.ok(await t.clock.until(() => t.controller.view.screen === "failure", 400_000, 1_000));
  const resent = t.board.sent(PATHS.session);
  assert.ok(resent.length > 10);
  for (const sent of resent) assert.deepEqual(sent.body, resent[0].body);
  assert.ok(resent.at(-1).at - confirmedAt < pairing.SEND_WINDOW_MS - pairing.SEND_MARGIN_MS);
  assert.equal(t.outcomes.length, 0);
  assert.equal(t.controller.view.failureReason, "session_failed");
});

test("cancel aborts in-flight requests; a late answer after cancel fires no outcome", async () => {
  const signals = [];
  let release = null;
  const s = setup({
    http: (request) => {
      signals.push({ path: request.path, signal: request.signal });
      if (request.path === PATHS.session) {
        return new Promise((resolve) => {
          release = () => resolve(s.board.route(request));
        });
      }
      return s.board.http(request);
    },
  });
  assert.equal(s.controller.holdsSetupDetails, false);
  await toDigits(s);
  assert.equal(s.controller.holdsSetupDetails, true);
  s.controller.confirmDigitsMatch();
  assert.ok(await s.clock.until(() => s.controller.view.mayPress));
  s.board.press();
  assert.ok(await s.clock.until(() => release !== null));
  assert.equal(s.controller.holdsSetupDetails, false); // nulled once sealed, before the answer
  const session = signals.find((entry) => entry.path === PATHS.session);
  assert.ok(session.signal instanceof AbortSignal);
  assert.equal(session.signal.aborted, false);
  s.controller.cancel();
  assert.equal(session.signal.aborted, true);
  release(); // the board's 200 arrives after the cancel
  await s.clock.advance(5_000);
  assert.equal(s.outcomes.length, 0);

  // dispose aborts too.
  const u = setup({ http: (request) => (request.path === PATHS.pair ? new Promise(() => undefined) : u.board.http(request)) });
  const seen = [];
  const inner = u.controller.options.http;
  u.controller.options.http = (request) => {
    seen.push(request.signal);
    return inner(request);
  };
  void u.controller.begin(PAYLOAD);
  await u.clock.advance(1_000);
  assert.ok(seen.length >= 2);
  const pairSignal = seen.at(-1); // the hanging pair request
  assert.equal(pairSignal.aborted, false);
  u.controller.dispose();
  assert.equal(pairSignal.aborted, true);
});

test("a transport that resolves null or garbage, or throws, fails as network_error with no unhandled rejection", async () => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    for (const bad of [null, undefined, {}, { status: "200" }, { status: 99 }, "garbage", 42]) {
      for (const badPath of [PATHS.info, PATHS.pair, PATHS.status]) {
        const s = setup({
          http: (request) => (request.path === badPath ? Promise.resolve(bad) : s.board.http(request)),
        });
        void s.controller.begin(PAYLOAD);
        if (badPath === PATHS.status) {
          assert.ok(await s.clock.until(() => s.controller.view.screen === "digits" || s.controller.view.screen === "failure"));
        }
        assert.ok(await s.clock.until(() => s.controller.view.screen === "failure", 15_000), `${badPath} ${String(bad)}`);
        const expected = badPath === PATHS.info ? "info_unreachable" : "network_error";
        assert.equal(s.controller.view.failureReason, expected, `${badPath} ${JSON.stringify(bad)}`);
      }
    }
    const t = setup({
      http: (request) => {
        if (request.path === PATHS.pair) throw new Error("synchronous transport bug");
        return t.board.http(request);
      },
    });
    void t.controller.begin(PAYLOAD);
    assert.ok(await t.clock.until(() => t.controller.view.screen === "failure"));
    assert.equal(t.controller.view.failureReason, "network_error");
    await flush();
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
  assert.deepEqual(unhandled, []);
});

test("\"Now press\" ends at the exact moment mayPress does, not a tick later", async () => {
  for (const delayMs of [0, 30, 70, 110, 160]) {
    const s = setup();
    let answered = 0;
    s.board.overrides[PATHS.status] = () => {
      if (s.controller.pairingAttempts.current.state.digitsConfirmed && answered === 0) {
        answered += 1;
        return { delayMs };
      }
      // Later polls get an unusable (MAC-less) pending at once: no fresh pending, and no
      // poll timeout that could happen to land on the expiry.
      if (!s.controller.pairingAttempts.current.state.digitsConfirmed) return undefined;
      return { body: { pair_id: s.controller.pairingAttempts.current.state.pairId, status: "pending" }, status: 200 };
    };
    await toDigits(s);
    s.controller.confirmDigitsMatch();
    // The last fresh pending is the delayed answer to the first poll after They match.
    assert.ok(await s.clock.until(() => answered === 1, 5_000, 10));
    await s.clock.advance(delayMs + 1);
    assert.equal(s.controller.view.mayPress, true);
    const until = s.controller.pairingAttempts.current.mayPressUntil;
    assert.equal(typeof until, "number");
    await s.clock.advance(until - 1 - s.clock.now);
    assert.equal(s.controller.view.mayPress, true, `delay ${delayMs}`);
    await s.clock.advance(1);
    assert.equal(s.controller.view.mayPress, false, `delay ${delayMs}`);
    assert.equal(s.controller.view.screen, "press");
    assert.ok(!/Now press/.test(s.controller.view.lines.join(" ")));
  }
});

test("app to the background: an unfinished pairing ends (abandoned); on return the failure screen says Don't press", async () => {
  // On the digits screen, and on the press screen with "Now press" up.
  for (const stage of ["digits", "press"]) {
    const s = setup();
    await toDigits(s);
    if (stage === "press") {
      s.controller.confirmDigitsMatch();
      assert.ok(await s.clock.until(() => s.controller.view.mayPress));
    }
    s.controller.appBackgrounded();
    assert.equal(s.controller.view.screen, "failure");
    assert.equal(s.controller.view.mayPress, false);
    assert.equal(s.controller.view.lines[0], "Don't press the button.");
    assert.equal(s.controller.view.failureReason, "abandoned");
    assert.equal(s.controller.pairingAttempts.current.state.reason, "abandoned");
    const sentBefore = s.board.requests.length;
    s.board.press();
    await s.clock.advance(20_000);
    assert.equal(s.board.requests.length, sentBefore); // nothing more is sent
    assert.equal(s.board.sent(PATHS.session).length, 0);
    assert.equal(s.outcomes.length, 0);
    assert.equal(s.controller.view.screen, "failure");
  }
  // While reading /info.
  const t = setup({ http: (request) => (request.path === PATHS.info ? new Promise(() => undefined) : t.board.http(request)) });
  void t.controller.begin(PAYLOAD);
  await t.clock.advance(100);
  assert.equal(t.controller.view.screen, "connecting");
  t.controller.appBackgrounded();
  assert.equal(t.controller.view.screen, "failure");
  assert.equal(t.controller.view.lines[0], "Don't press the button.");
  await t.clock.advance(10_000);
  assert.equal(t.controller.view.screen, "failure");
  // Idle, or a finished run: nothing changes.
  const u = setup();
  u.controller.appBackgrounded();
  assert.equal(u.controller.view.screen, "idle");
});

// --- Downgrade guard (3.4) ---------------------------------------------------------------

test("downgrade guard: the decision table", () => {
  const info = (overrides) => ({ firmwareVersion: "2.1.0", hardwareUid: UID, pairReady: true, pairingScheme: "p256-commit-sas-v1", ...overrides });
  const decide = (i, c, run) => hotspot.decideHotspotPath(info(i), c, run);
  const oldCloud = owned({ firmwareVersion: "2.0.0-beta.24" });
  const shippedCloud = owned({ firmwareVersion: "2.0.0-beta.23" }); // before /info carried hardware_uid
  const newCloud = owned({ firmwareVersion: hotspot.FIRST_PAIRING_FIRMWARE_VERSION });

  // Pairing offered: always pair, new or owned, old cloud version or not.
  assert.deepEqual(decide({}, NEW_SETUP), { hardwareUid: UID, kind: "pair", pairReady: true });
  assert.equal(decide({}, oldCloud).kind, "pair");
  assert.equal(decide({}, newCloud).kind, "pair");
  // New setup, no pairing: never plaintext, update over USB. An unknown scheme counts as none.
  assert.deepEqual(decide({ pairingScheme: null }, NEW_SETUP), { kind: "update_over_usb" });
  assert.deepEqual(decide({ pairingScheme: "p256-commit-sas-v2" }, NEW_SETUP), { kind: "update_over_usb" });
  assert.deepEqual(decide({ pairingScheme: " p256-commit-sas-v1" }, NEW_SETUP), { kind: "update_over_usb" });
  // Owned, cloud version below the first pairing version: plaintext after the warning.
  assert.deepEqual(decide({ pairingScheme: null }, oldCloud), { hardwareUid: UID, kind: "plaintext_after_warning" });
  // Owned, cloud says pairing, /info lacks it or names an unknown scheme: refused.
  assert.deepEqual(decide({ pairingScheme: null }, newCloud), { kind: "refuse", reason: "cloud_says_pairing" });
  assert.deepEqual(decide({ pairingScheme: "other" }, newCloud), { kind: "refuse", reason: "cloud_says_pairing" });
  assert.deepEqual(decide({ pairingScheme: null }, owned({ firmwareVersion: "garbage" })), {
    kind: "refuse",
    reason: "cloud_version_unknown",
  });
  // Owned + another well-formed uid, with or without pairing: a replacement
  // board. Nothing is sent (the R2 cloud refuses a recovery claim by another
  // board); the screen hands over to onboarding.
  for (const scheme of ["p256-commit-sas-v1", null]) {
    for (const cloud of [oldCloud, newCloud]) {
      assert.deepEqual(decide({ hardwareUid: "AK_OTHERBOARD0001", pairingScheme: scheme }, cloud), {
        kind: "refuse",
        reason: "replacement_board",
      });
    }
  }
  // A new setup is never a "replacement".
  assert.equal(decide({ hardwareUid: "AK_OTHERBOARD0001" }, NEW_SETUP).kind, "pair");
  // Owned with no uid on record: nothing to compare with -> refused.
  assert.deepEqual(decide({}, owned({ hardwareUid: null })), { kind: "refuse", reason: "hardware_uid_mismatch" });
  assert.deepEqual(decide({ hardwareUid: `${UID} `, pairingScheme: null }, oldCloud), { kind: "refuse", reason: "hardware_uid_mismatch" });
  assert.deepEqual(decide({ pairingScheme: null }, owned({ firmwareVersion: "2.0.0-beta.24", hardwareUid: null })), {
    kind: "refuse",
    reason: "hardware_uid_mismatch",
  });
  // Owned, no pairing, /info sends no uid (Revision 9):
  //   cloud version < 2.0.0-beta.24 (shipped firmware) -> plaintext after the warning, bound with the cloud's uid;
  //   cloud version >= 2.0.0-beta.24, unreadable, or no cloud uid -> refused.
  assert.equal(hotspot.FIRST_HARDWARE_UID_FIRMWARE_VERSION, "2.0.0-beta.24");
  for (const version of ["2.0.0-beta.23", "2.0.0-beta.1", "1.9.9", "2.0.0-alpha.7"]) {
    assert.deepEqual(decide({ hardwareUid: null, pairingScheme: null }, owned({ firmwareVersion: version })), {
      hardwareUid: UID,
      kind: "plaintext_after_warning",
    }, version);
  }
  for (const version of ["2.0.0-beta.24", "2.0.0-beta.25", "2.0.0", "2.1.0"]) {
    assert.deepEqual(decide({ hardwareUid: null, pairingScheme: null }, owned({ firmwareVersion: version })), {
      kind: "refuse",
      reason: "hardware_uid_missing",
    }, version);
  }
  for (const version of [null, "garbage"]) {
    assert.deepEqual(decide({ hardwareUid: null, pairingScheme: null }, owned({ firmwareVersion: version })), {
      kind: "refuse",
      reason: "cloud_version_unknown",
    });
  }
  assert.deepEqual(decide({ hardwareUid: null, pairingScheme: null }, owned({ firmwareVersion: "2.0.0-beta.23", hardwareUid: null })), {
    kind: "refuse",
    reason: "hardware_uid_missing",
  });
  // A uid in /info is still checked on shipped-version records: mismatch refused, match -> plaintext.
  assert.deepEqual(decide({ hardwareUid: "AK_OTHERBOARD0001", pairingScheme: null }, shippedCloud), {
    kind: "refuse",
    reason: "replacement_board",
  });
  assert.deepEqual(decide({ pairingScheme: null }, shippedCloud), { hardwareUid: UID, kind: "plaintext_after_warning" });
  // Pairing offered but no uid: refused (T needs the board's own uid).
  assert.deepEqual(decide({ hardwareUid: null }, shippedCloud), { kind: "refuse", reason: "bad_hardware_uid" });
  // The uid used for T must also be the bind's: untrimmed or odd uids are refused, never "fixed".
  assert.deepEqual(decide({ hardwareUid: ` ${UID}` }, NEW_SETUP), { kind: "refuse", reason: "bad_hardware_uid" });
  assert.deepEqual(decide({ hardwareUid: "ak-lower" }, NEW_SETUP), { kind: "refuse", reason: "bad_hardware_uid" });
  // Within one run: pairing seen, then gone -> refused; another uid -> refused.
  assert.deepEqual(decide({ pairingScheme: null }, oldCloud, { hardwareUid: UID, pairingSeen: true }), {
    kind: "refuse",
    reason: "pairing_seen_before",
  });
  assert.deepEqual(decide({ hardwareUid: "AK_OTHERBOARD0001" }, NEW_SETUP, { hardwareUid: UID, pairingSeen: true }), {
    kind: "refuse",
    reason: "hardware_uid_changed",
  });
  assert.equal(hotspot.cloudVersionHasPairing("2.0.0-beta.24"), false);
  assert.equal(hotspot.cloudVersionHasPairing("2.1.0"), true);
  assert.equal(hotspot.cloudVersionHasPairing(null), null);
});

test("downgrade guard end to end: new setup + no pairing sends nothing but GET /info", async () => {
  const s = setup({ board: { pairingScheme: null } });
  await s.controller.begin(PAYLOAD);
  await s.clock.advance(10_000);
  assert.equal(s.controller.view.screen, "update_over_usb");
  assert.deepEqual(s.controller.view.lines, [
    "Don't press the button.",
    "This board needs a firmware update first. Update it over USB at app.justadd.one/setup.",
  ]);
  assert.deepEqual(s.board.requests.map((r) => `${r.method} ${r.path}`), [`GET ${PATHS.info}`]);
  assert.equal(s.outcomes.length, 0);
  s.controller.continuePlaintext(); // not offered here: does nothing
  await s.controller.tryAgain();
  assert.equal(s.outcomes.length, 0);
  assert.equal(s.board.sent(PATHS.session).length, 0);
});

test("downgrade guard end to end: owned + old cloud version -> plaintext only after Continue", async () => {
  const s = setup({ board: { pairingScheme: null }, context: owned({ firmwareVersion: "2.0.0-beta.24" }) });
  await s.controller.begin(PAYLOAD);
  assert.equal(s.controller.view.screen, "plaintext_warning");
  assert.deepEqual(s.controller.view.lines, [
    "Don't press the button.",
    "Your board's firmware is old; your Wi-Fi password will be sent unprotected. Update it over USB to avoid this.",
  ]);
  await s.clock.advance(30_000);
  assert.equal(s.outcomes.length, 0); // nothing until the person taps Continue
  s.controller.continuePlaintext();
  assert.deepEqual(s.outcomes, [{ hardwareUid: UID, kind: "send_plaintext" }]);
  // The controller itself never posts the v1 body: the hook does, on this outcome.
  assert.equal(s.board.sent(PATHS.session).length, 0);
});

test("downgrade guard end to end: owned + shipped firmware without a uid in /info -> plaintext after Continue, cloud's uid", async () => {
  const s = setup({ board: { pairingScheme: null, uid: null }, context: owned({ firmwareVersion: "2.0.0-beta.23" }) });
  await s.controller.begin(PAYLOAD);
  assert.equal(s.controller.view.screen, "plaintext_warning");
  assert.equal(s.controller.view.lines[0], "Don't press the button.");
  s.controller.continuePlaintext();
  assert.deepEqual(s.outcomes, [{ hardwareUid: UID, kind: "send_plaintext" }]);
  assert.deepEqual(s.board.requests.map((r) => r.path), [PATHS.info]);
});

test("recovery reaching a replacement board: nothing but GET /info, hand-over copy, no Try again or USB push", async () => {
  const OTHER = "AK_0A1B2C3D4E5F60718293A4B5";
  for (const pairingScheme of ["p256-commit-sas-v1", null]) {
    const s = setup({ board: { pairingScheme, uid: OTHER }, context: owned({}) });
    await s.controller.begin(PAYLOAD);
    await s.clock.advance(5_000);
    assert.equal(s.controller.view.screen, "refused");
    assert.equal(s.controller.view.refusal, "replacement_board");
    assert.deepEqual(s.controller.view.lines, ["Don't press the button.", hotspot.PAIRING_COPY.otherBoard]);
    assert.equal(s.controller.view.canRetry, false);
    assert.equal(s.controller.view.recommendUsb, false);
    assert.deepEqual(s.board.requests.map((r) => r.path), [PATHS.info]);
    assert.equal(s.outcomes.length, 0);
  }
});

test("downgrade guard end to end: owned + cloud says pairing + /info lacks it, or another uid without pairing -> refused", async () => {
  for (const [boardOptions, context, copy] of [
    [{ pairingScheme: null }, owned({ firmwareVersion: "2.1.0" }), "notYourBoard"],
    [{ pairingScheme: "p256-something-else" }, owned({ firmwareVersion: "2.1.0" }), "notYourBoard"],
    [{ pairingScheme: null }, owned({ firmwareVersion: "2.0.0-beta.24", hardwareUid: null }), "notYourBoard"],
  ]) {
    const s = setup({ board: boardOptions, context });
    await s.controller.begin(PAYLOAD);
    await s.clock.advance(5_000);
    assert.equal(s.controller.view.screen, "refused");
    assert.deepEqual(s.controller.view.lines, ["Don't press the button.", hotspot.PAIRING_COPY[copy]]);
    assert.deepEqual(s.board.requests.map((r) => r.path), [PATHS.info]);
    assert.equal(s.outcomes.length, 0);
  }
});

test("a later /info without pairing in the same run is refused, never downgraded", async () => {
  const s = setup({ context: owned({ firmwareVersion: "2.0.0-beta.24" }) });
  await toDigits(s);
  s.controller.digitsDoNotMatch();
  await flush();
  s.board.info.pairing_scheme = undefined; // an imitation without pairing now
  await s.controller.tryAgain();
  assert.equal(s.controller.view.screen, "refused");
  assert.equal(s.controller.view.refusal, "pairing_seen_before");
  assert.equal(s.outcomes.length, 0);
});

// --- Logs -----------------------------------------------------------------------------------

test("nothing secret reaches a log call", async () => {
  const consoleLines = [];
  const saved = { error: console.error, info: console.info, log: console.log, warn: console.warn };
  for (const name of Object.keys(saved)) console[name] = (...args) => consoleLines.push(args.map(String).join(" "));
  try {
    const s = setup();
    let first = true;
    s.board.overrides[PATHS.reveal] = (request, board) => {
      if (!first) return undefined;
      first = false;
      board.route(request);
      return "drop";
    };
    await toDigits(s);
    const code = s.controller.view.code;
    s.controller.confirmDigitsMatch();
    assert.ok(await s.clock.until(() => s.controller.view.mayPress));
    s.board.press();
    assert.ok(await s.clock.until(() => s.outcomes.length === 1));

    const secrets = [code, PAYLOAD.wifi_password, PAYLOAD.claim_token, UID];
    for (const request of s.board.requests) {
      if (request.body) for (const value of Object.values(request.body)) if (typeof value === "string") secrets.push(value);
      if (request.query) secrets.push(...Object.values(request.query));
    }
    const logged = JSON.stringify(s.logs) + consoleLines.join("\n");
    for (const secret of secrets.filter((value) => typeof value === "string" && value.length >= 5)) {
      assert.ok(!logged.includes(secret), `logged a secret value (${secret.length} chars)`);
    }
    assert.ok(s.logs.length > 0);
    for (const entry of s.logs) {
      for (const value of Object.values(entry.details ?? {})) {
        assert.ok(value === null || ["boolean", "number", "string"].includes(typeof value));
        if (typeof value === "string") assert.match(value, /^[a-z_]{1,40}$/);
      }
    }
  } finally {
    Object.assign(console, saved);
  }
});

test("the view exposes the spoken digits and the pairing scheme constant matches", async () => {
  assert.equal(hotspot.spokenDigits("04217"), "0 4 2 1 7");
  assert.equal(hotspot.pressInstruction("04217"), "Now press the board's button once — only if the board shows 04217.");
  assert.equal(hotspot.HOTSPOT_PATHS.status, pairing.PAIRING_PATHS.status);
  assert.equal(hotspot.INFO_PAIRING_SCHEME_KEY, "pairing_scheme");
});
