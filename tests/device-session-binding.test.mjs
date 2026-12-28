import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

// The binding module and setup-flow copy are pure, so the real ones are loaded
// here (no stubs). "@/a/b" imports are rewritten to sibling files.
const SOURCES = ["types/addone.ts", "lib/device-session-binding.ts", "lib/setup-flow.ts"];

let binding;
let setupFlow;
let cleanup = async () => undefined;

before(async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "addone-device-session-binding-"));
  cleanup = async () => rm(tempDir, { force: true, recursive: true });

  const outputName = (specifier) => `${specifier.replaceAll("/", "__")}.mjs`;
  for (const sourcePath of SOURCES) {
    const source = (await readFile(path.resolve(sourcePath), "utf8")).replace(
      /from "@\/([^"]+)"/g,
      (_, specifier) => `from "./${outputName(specifier)}"`,
    );
    const transpiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
      fileName: sourcePath,
    });
    await writeFile(path.join(tempDir, outputName(sourcePath.replace(/\.ts$/, ""))), transpiled.outputText, "utf8");
  }

  binding = await import(pathToFileURL(path.join(tempDir, outputName("lib/device-session-binding"))).href);
  setupFlow = await import(pathToFileURL(path.join(tempDir, outputName("lib/setup-flow"))).href);
});

after(async () => {
  await cleanup();
});

const AK_UID = "AK_0123456789ABCDEF01234567";
const AO_UID = "AO_A1B2C3D4E5F6";

// ---------------------------------------------------------------------------
// /info contents
// ---------------------------------------------------------------------------

test("normalizeHardwareUid accepts the server's well-formed IDs", () => {
  assert.equal(binding.normalizeHardwareUid(AK_UID), AK_UID);
  assert.equal(binding.normalizeHardwareUid(AO_UID), AO_UID);
  assert.equal(binding.normalizeHardwareUid(`  ${AK_UID} `), AK_UID);
  assert.equal(binding.normalizeHardwareUid("ABCDEF"), "ABCDEF");
  assert.equal(binding.normalizeHardwareUid("A".repeat(40)), "A".repeat(40));
});

test("normalizeHardwareUid rejects missing or malformed IDs", () => {
  for (const value of [undefined, null, "", "   ", 42, {}, "ABCDE", "A".repeat(41), "ak_0123456789", "AK-0123456789", "AK_01234 5678", "AO_A1:B2:C3"]) {
    assert.equal(binding.normalizeHardwareUid(value), null, `value ${JSON.stringify(value)}`);
  }
});

test("normalizeIdentityScheme keeps a short string and drops anything else", () => {
  assert.equal(binding.normalizeIdentityScheme("hmac-sha256-v1"), "hmac-sha256-v1");
  assert.equal(binding.normalizeIdentityScheme("none"), "none");
  assert.equal(binding.normalizeIdentityScheme(""), null);
  assert.equal(binding.normalizeIdentityScheme(undefined), null);
  assert.equal(binding.normalizeIdentityScheme(7), null);
  assert.equal(binding.normalizeIdentityScheme("x".repeat(41)), null);
});

test("planSessionBind binds when /info carried a hardware_uid (new firmware)", () => {
  assert.deepEqual(binding.planSessionBind({ hardware_uid: AK_UID }), { hardwareUid: AK_UID, kind: "bind" });
  assert.deepEqual(binding.planSessionBind({ hardware_uid: AO_UID }), { hardwareUid: AO_UID, kind: "bind" });
});

test("planSessionBind skips for old firmware (no field) and for unusable IDs", () => {
  const skip = { kind: "skip", reason: "no_hardware_uid" };
  assert.deepEqual(binding.planSessionBind({}), skip);
  assert.deepEqual(binding.planSessionBind(null), skip);
  assert.deepEqual(binding.planSessionBind(undefined), skip);
  assert.deepEqual(binding.planSessionBind({ hardware_uid: "" }), skip);
  assert.deepEqual(binding.planSessionBind({ hardware_uid: "bad id" }), skip);
});

// ---------------------------------------------------------------------------
// Bind errors
// ---------------------------------------------------------------------------

test("classifySessionBindError: an old backend without the RPC is missing_rpc", () => {
  const cases = [
    {
      code: "PGRST202",
      message:
        "Could not find the function public.bind_device_onboarding_session(p_hardware_uid, p_session_id) in the schema cache",
      status: 404,
    },
    { code: "PGRST202", message: "anything" },
    { code: "42883", message: "function public.bind_device_onboarding_session(uuid, text) does not exist", status: 404 },
  ];
  for (const error of cases) {
    assert.equal(binding.classifySessionBindError(error), "missing_rpc", JSON.stringify(error));
  }
});

test("classifySessionBindError: a 404 without a PostgREST code is not an old backend", () => {
  assert.equal(binding.classifySessionBindError({ code: "", message: "<html>Not Found</html>", status: 404 }), "unavailable");
  assert.equal(binding.classifySessionBindError({ code: null, message: "Not Found", status: 404 }), "unavailable");
});

test("classifySessionBindError: an offline phone is offline", () => {
  const cases = [
    { code: "", message: "TypeError: Network request failed", status: 0 },
    { message: "Network request failed" },
    { message: "FetchError: The Internet connection appears to be offline." },
    { message: "The network connection was lost." },
    { message: "A server with the specified hostname could not be found." },
    { message: "Failed to fetch" },
    { message: "Load failed" },
    { message: "Request timed out" },
  ];
  for (const error of cases) {
    assert.equal(binding.classifySessionBindError(error), "offline", JSON.stringify(error));
  }
});

test("classifySessionBindError: server hiccups are unavailable", () => {
  const cases = [
    { code: "", message: "Bad gateway", status: 502 },
    { code: "", message: "Service unavailable", status: 503 },
    { code: "", message: "Too many requests", status: 429 },
    { code: "", message: "Request Timeout", status: 408 },
  ];
  for (const error of cases) {
    assert.equal(binding.classifySessionBindError(error), "unavailable", JSON.stringify(error));
  }
});

test("classifySessionBindError: a lapsed sign-in is auth", () => {
  const cases = [
    { code: "", message: "Unauthorized", status: 401 },
    { code: "PGRST301", message: "JWT expired", status: 401 },
    { code: "PGRST303", message: "JWT claims check failed", status: 401 },
    { code: "42501", message: "permission denied for function bind_device_onboarding_session", status: 403 },
    { code: "P0001", message: "Authentication required.", status: 400 },
  ];
  for (const error of cases) {
    assert.equal(binding.classifySessionBindError(error), "auth", JSON.stringify(error));
  }
  for (const kind of ["offline", "unavailable", "auth"]) {
    assert.equal(binding.isTransientSessionBindErrorKind(kind), true);
  }
  for (const kind of ["missing_rpc", "rejected", "bound_to_other_board", "session_inactive"]) {
    assert.equal(binding.isTransientSessionBindErrorKind(kind), false);
  }
});

test("classifySessionBindError: the RPC's own refusals", () => {
  assert.equal(
    binding.classifySessionBindError({ code: "P0001", message: "Onboarding session is already bound to another board.", status: 400 }),
    "bound_to_other_board",
  );
  assert.equal(
    binding.classifySessionBindError({ code: "P0001", message: "Onboarding session is no longer active.", status: 400 }),
    "session_inactive",
  );
  assert.equal(
    binding.classifySessionBindError({ code: "P0001", message: "Onboarding session not found.", status: 400 }),
    "session_inactive",
  );
  assert.equal(
    binding.classifySessionBindError({ code: "22023", message: "hardware_uid is malformed.", status: 400 }),
    "rejected",
  );
  assert.equal(
    binding.classifySessionBindError({ code: null, message: "Could not find the function, but no code", status: 400 }),
    "rejected",
  );
  assert.equal(binding.classifySessionBindError(null), "rejected");
  assert.equal(binding.classifySessionBindError({}), "rejected");
});

// ---------------------------------------------------------------------------
// Next step
// ---------------------------------------------------------------------------

test("nextSessionBindStep: a successful bind continues to mark_waiting, bound", () => {
  assert.deepEqual(binding.nextSessionBindStep({ ok: true }, { elapsedMs: 0 }), { action: "continue", bound: true });
});

test("nextSessionBindStep: a missing RPC continues exactly as before, unbound", () => {
  assert.deepEqual(
    binding.nextSessionBindStep({ error: { code: "PGRST202", message: "x", status: 404 }, ok: false }, { elapsedMs: 0 }),
    { action: "continue", bound: false },
  );
});

test("nextSessionBindStep: offline retries quietly inside the window, then fails with a retryable message", () => {
  const offline = { error: { code: "", message: "TypeError: Network request failed", status: 0 }, ok: false };
  assert.deepEqual(binding.nextSessionBindStep(offline, { elapsedMs: 0 }), {
    action: "retry",
    delayMs: binding.SESSION_BIND_RETRY_DELAY_MS,
    refreshAuth: false,
  });
  assert.deepEqual(
    binding.nextSessionBindStep(offline, {
      elapsedMs: binding.SESSION_BIND_RETRY_WINDOW_MS - binding.SESSION_BIND_RETRY_DELAY_MS,
    }),
    { action: "retry", delayMs: binding.SESSION_BIND_RETRY_DELAY_MS, refreshAuth: false },
  );

  const step = binding.nextSessionBindStep(offline, { elapsedMs: binding.SESSION_BIND_RETRY_WINDOW_MS });
  assert.equal(step.action, "fail");
  assert.equal(step.failure.kind, "offline");
  assert.equal(step.failure.terminal, false);
  assert.match(step.failure.message, /internet/i);
});

test("nextSessionBindStep: 5xx/429 retries, then blames the service, not the phone", () => {
  const busy = { error: { code: "", message: "Service unavailable", status: 503 }, ok: false };
  assert.deepEqual(binding.nextSessionBindStep(busy, { elapsedMs: 0 }), {
    action: "retry",
    delayMs: binding.SESSION_BIND_RETRY_DELAY_MS,
    refreshAuth: false,
  });
  const step = binding.nextSessionBindStep(busy, { elapsedMs: binding.SESSION_BIND_RETRY_WINDOW_MS });
  assert.equal(step.action, "fail");
  assert.equal(step.failure.kind, "unavailable");
  assert.equal(step.failure.terminal, false);
  assert.doesNotMatch(step.failure.message, /internet/i);
  assert.match(step.failure.message, /could not be reached/i);
  assert.match(step.failure.message, /try/i);
});

test("nextSessionBindStep: an auth lapse retries with an auth refresh", () => {
  const lapsed = { error: { code: "PGRST301", message: "JWT expired", status: 401 }, ok: false };
  assert.deepEqual(binding.nextSessionBindStep(lapsed, { elapsedMs: 0 }), {
    action: "retry",
    delayMs: binding.SESSION_BIND_RETRY_DELAY_MS,
    refreshAuth: true,
  });
  const step = binding.nextSessionBindStep(lapsed, { elapsedMs: binding.SESSION_BIND_RETRY_WINDOW_MS });
  assert.equal(step.action, "fail");
  assert.equal(step.failure.kind, "auth");
  assert.equal(step.failure.terminal, false);
});

test("the retry window ends before the 90 s reconnect timeout", () => {
  assert.ok(binding.SESSION_BIND_RETRY_WINDOW_MS < 90_000);
  // The board asks every 3 s; one retry at least as often keeps the delay short.
  assert.ok(binding.SESSION_BIND_RETRY_DELAY_MS <= 3_000);
});

test("nextSessionBindStep: a session bound to another board or no longer active is terminal", () => {
  const other = binding.nextSessionBindStep(
    { error: { message: "Onboarding session is already bound to another board." }, ok: false },
    { elapsedMs: 0 },
  );
  assert.equal(other.action, "fail");
  assert.equal(other.failure.kind, "bound_to_other_board");
  assert.equal(other.failure.terminal, true);
  assert.match(other.failure.message, /start setup again/i);

  const inactive = binding.nextSessionBindStep(
    { error: { message: "Onboarding session is no longer active." }, ok: false },
    { elapsedMs: 0 },
  );
  assert.equal(inactive.action, "fail");
  assert.equal(inactive.failure.kind, "session_inactive");
  assert.equal(inactive.failure.terminal, true);
});

test("nextSessionBindStep: any other bind error fails visibly and lets the user retry", () => {
  const step = binding.nextSessionBindStep(
    { error: { code: "22023", message: "hardware_uid is malformed.", status: 400 }, ok: false },
    { elapsedMs: 0 },
  );
  assert.equal(step.action, "fail");
  assert.equal(step.failure.kind, "rejected");
  assert.equal(step.failure.terminal, false);
  assert.ok(step.failure.title.length > 0);
  assert.ok(step.failure.message.length > 0);

  const unknown = binding.nextSessionBindStep({ error: null, ok: false }, { elapsedMs: 0 });
  assert.equal(unknown.action, "fail");
  assert.equal(unknown.failure.kind, "rejected");
});

test("old/new firmware x old/new backend: what the client does", () => {
  const runFlow = (info, bindResults) => {
    const plan = binding.planSessionBind(info);
    if (plan.kind === "skip") {
      return "mark_waiting_only";
    }

    let elapsedMs = 0;
    for (const result of bindResults) {
      const step = binding.nextSessionBindStep(result, { elapsedMs });
      if (step.action === "retry") {
        elapsedMs += step.delayMs;
        continue;
      }

      if (step.action === "continue") {
        return step.bound ? "bound_then_mark_waiting" : "mark_waiting_only";
      }

      return `fail:${step.failure.kind}`;
    }

    return "still_retrying";
  };
  const offline = { error: { message: "Network request failed", status: 0 }, ok: false };
  const missing = { error: { code: "PGRST202", message: "Could not find the function", status: 404 }, ok: false };

  // Old firmware: nothing to bind, whatever the backend.
  assert.equal(runFlow({ device_ap_ssid: "AddOne-1234" }, []), "mark_waiting_only");
  // New firmware, old backend: bind is unknown there; continue as today.
  assert.equal(runFlow({ hardware_uid: AK_UID }, [offline, offline, missing]), "mark_waiting_only");
  // New firmware, new backend: bind lands once the phone is back online.
  assert.equal(runFlow({ hardware_uid: AK_UID }, [offline, offline, { ok: true }]), "bound_then_mark_waiting");
  // New firmware, new backend, phone never gets online.
  const forever = Array.from({ length: 100 }, () => offline);
  assert.equal(runFlow({ hardware_uid: AK_UID }, forever), "fail:offline");
});

// ---------------------------------------------------------------------------
// Session refusal copy (texts from device_claim_answer_message)
// ---------------------------------------------------------------------------

test("describeSessionRefusal keeps the server text and adds a plain title", () => {
  const cases = [
    [
      "This board belongs to another account. The owner can remove it in the app, or you can wipe the board to start fresh.",
      "owned_by_other_account",
      "Board belongs to another account",
    ],
    [
      "This board is still linked to an earlier setup. Remove it from the account it belongs to, or factory reset it while it is online, then run setup again.",
      "owned_by_other_account",
      "Board belongs to another account",
    ],
    ["Too many new boards are being added right now. Try again tomorrow.", "registration_limit", "Too many new boards"],
    ["New boards cannot be added right now.", "registration_closed", "New boards are paused"],
    ["This board needs current firmware. Wipe it to start fresh.", "firmware_required", "Firmware update needed"],
    ["This board needs a firmware update before it can be set up.", "firmware_required", "Firmware update needed"],
  ];
  for (const [text, kind, title] of cases) {
    assert.deepEqual(binding.describeSessionRefusal(text), { kind, message: text, title }, text);
  }
});

test("a full account is told what to do, whichever limit it met", () => {
  const refusal = binding.describeSessionRefusal("This account has added the maximum number of new boards for now.");
  assert.equal(refusal.kind, "account_registration_limit");
  assert.equal(refusal.title, "Board limit reached");
  assert.match(refusal.message, /5 boards/);
  assert.match(refusal.message, /Remove a board/);
});

test("describeSessionRefusal leaves other session errors to the existing copy", () => {
  assert.equal(binding.describeSessionRefusal(null), null);
  assert.equal(binding.describeSessionRefusal(""), null);
  assert.equal(binding.describeSessionRefusal("Recovery only works on the current device. Use onboarding for replacement hardware."), null);
  assert.equal(binding.describeSessionRefusal("Session expired before the claim was redeemed."), null);
});

test("setup-flow has default copy for the new board_not_confirmed failure", () => {
  const failure = setupFlow.buildSetupFailureState("board_not_confirmed");
  assert.equal(failure.code, "board_not_confirmed");
  assert.equal(failure.retryable, true);
  assert.ok(failure.title.length > 0);
  assert.ok(failure.message.length > 0);
});

// ---------------------------------------------------------------------------
// runSessionBindLoop
// ---------------------------------------------------------------------------

function makePorts(options = {}) {
  const calls = [];
  const bindResults = [...(options.bindResults ?? [])];
  let clock = 0;
  let cancelled = false;
  const ports = {
    bind: async () => {
      calls.push("bind");
      const next = bindResults.length > 0 ? bindResults.shift() : options.bindDefault ?? null;
      options.onBind?.(calls.filter((c) => c === "bind").length, () => {
        cancelled = true;
      });
      if (next) {
        throw next;
      }
    },
    isCancelled: () => cancelled,
    isClaimInProgress: () => options.claimInProgress ?? false,
    log: (event) => calls.push(`log:${event}`),
    markWaiting: async () => {
      calls.push("markWaiting");
      if (options.markWaitingError) {
        throw options.markWaitingError;
      }
    },
    now: () => clock,
    refreshAuth: async () => {
      calls.push("refreshAuth");
    },
    refreshSession: async () => {
      calls.push("refreshSession");
      return options.refreshed ?? { isExpired: false, status: "awaiting_cloud" };
    },
    sleep: async (ms) => {
      calls.push(`sleep:${ms}`);
      clock += ms;
    },
  };
  return { calls, cancel: () => (cancelled = true), ports };
}

const OFFLINE = Object.assign(new Error("TypeError: Network request failed"), { code: "", status: 0 });
const LAPSED = Object.assign(new Error("JWT expired"), { code: "PGRST301", status: 401 });
const MISSING = Object.assign(new Error("Could not find the function"), { code: "PGRST202", status: 404 });
const OTHER_BOARD = Object.assign(new Error("Onboarding session is already bound to another board."), { code: "P0001", status: 400 });

test("runSessionBindLoop: offline tries are retried, then bind and mark waiting again", async () => {
  const { calls, ports } = makePorts({ bindResults: [OFFLINE, OFFLINE, null] });
  const outcome = await binding.runSessionBindLoop(ports, { flow: "onboarding" });
  assert.deepEqual(outcome, { kind: "bound" });
  assert.deepEqual(calls, ["bind", "sleep:2000", "bind", "sleep:2000", "bind", "log:session_bound", "markWaiting"]);
});

test("runSessionBindLoop: a mark-waiting error after bind is logged, still bound", async () => {
  const { calls, ports } = makePorts({ bindResults: [null], markWaitingError: new Error("offline") });
  const outcome = await binding.runSessionBindLoop(ports, { flow: "onboarding" });
  assert.deepEqual(outcome, { kind: "bound" });
  assert.ok(calls.includes("log:mark_waiting_after_bind_failed"));
});

test("runSessionBindLoop: an auth lapse refreshes the sign-in before the next try", async () => {
  const { calls, ports } = makePorts({ bindResults: [LAPSED, null] });
  const outcome = await binding.runSessionBindLoop(ports, { flow: "onboarding" });
  assert.deepEqual(outcome, { kind: "bound" });
  assert.deepEqual(calls.slice(0, 4), ["bind", "refreshAuth", "sleep:2000", "bind"]);
});

test("runSessionBindLoop: an old backend continues without marking waiting again", async () => {
  const { calls, ports } = makePorts({ bindResults: [OFFLINE, MISSING] });
  const outcome = await binding.runSessionBindLoop(ports, { flow: "onboarding" });
  assert.deepEqual(outcome, { kind: "unsupported" });
  assert.equal(calls.includes("markWaiting"), false);
  assert.equal(calls.includes("refreshSession"), false);
});

test("runSessionBindLoop: refreshes the session before reporting an error", async () => {
  const { calls, ports } = makePorts({ bindResults: [OTHER_BOARD] });
  const outcome = await binding.runSessionBindLoop(ports, { flow: "onboarding" });
  assert.equal(outcome.kind, "failed");
  assert.equal(outcome.failure.kind, "bound_to_other_board");
  assert.equal(outcome.failure.terminal, true);
  assert.deepEqual(calls, ["bind", "log:session_bind_failed", "refreshSession"]);
});

test("runSessionBindLoop: no error when the session already ended or the claim is under way", async () => {
  for (const status of ["claimed", "failed", "expired", "cancelled"]) {
    const { ports } = makePorts({ bindResults: [OTHER_BOARD], refreshed: { isExpired: false, status } });
    assert.deepEqual(await binding.runSessionBindLoop(ports, { flow: "onboarding" }), { kind: "session_settled" }, status);
  }

  const expired = makePorts({ bindResults: [OTHER_BOARD], refreshed: { isExpired: true, status: "awaiting_cloud" } });
  assert.deepEqual(await binding.runSessionBindLoop(expired.ports, { flow: "onboarding" }), { kind: "session_settled" });

  const claiming = makePorts({ bindResults: [OTHER_BOARD], claimInProgress: true });
  assert.deepEqual(await binding.runSessionBindLoop(claiming.ports, { flow: "onboarding" }), { kind: "session_settled" });
});

test("runSessionBindLoop: a failed refresh still reports the error", async () => {
  const { ports } = makePorts({ bindResults: [OTHER_BOARD] });
  ports.refreshSession = async () => {
    throw new Error("offline");
  };
  const outcome = await binding.runSessionBindLoop(ports, { flow: "onboarding" });
  assert.equal(outcome.kind, "failed");
});

test("runSessionBindLoop: offline for the whole window fails with the internet message", async () => {
  const { calls, ports } = makePorts({ bindDefault: OFFLINE });
  const outcome = await binding.runSessionBindLoop(ports, { flow: "onboarding" });
  assert.equal(outcome.kind, "failed");
  assert.equal(outcome.failure.kind, "offline");
  const binds = calls.filter((c) => c === "bind").length;
  assert.equal(binds, Math.floor(binding.SESSION_BIND_RETRY_WINDOW_MS / binding.SESSION_BIND_RETRY_DELAY_MS) + 1);
});

test("runSessionBindLoop: recovery never fails on a bind error", async () => {
  for (const error of [OTHER_BOARD, Object.assign(new Error("hardware_uid is malformed."), { code: "22023", status: 400 })]) {
    const { calls, ports } = makePorts({ bindResults: [error] });
    const outcome = await binding.runSessionBindLoop(ports, { flow: "recovery" });
    assert.equal(outcome.kind, "ignored_in_recovery");
    assert.ok(calls.includes("log:session_bind_failed"));
    assert.equal(calls.includes("refreshSession"), false);
  }

  const offline = makePorts({ bindDefault: OFFLINE });
  assert.equal((await binding.runSessionBindLoop(offline.ports, { flow: "recovery" })).kind, "ignored_in_recovery");
});

test("runSessionBindLoop: cancellation stops the loop and changes nothing", async () => {
  const beforeStart = makePorts({ bindResults: [null] });
  beforeStart.cancel();
  assert.deepEqual(await binding.runSessionBindLoop(beforeStart.ports, { flow: "onboarding" }), { kind: "cancelled" });
  assert.deepEqual(beforeStart.calls, []);

  const duringBind = makePorts({
    bindResults: [OFFLINE, null],
    onBind: (count, cancel) => {
      if (count === 2) cancel();
    },
  });
  assert.deepEqual(await binding.runSessionBindLoop(duringBind.ports, { flow: "onboarding" }), { kind: "cancelled" });
  assert.equal(duringBind.calls.includes("markWaiting"), false);

  const duringError = makePorts({
    bindResults: [OTHER_BOARD],
    onBind: (_count, cancel) => cancel(),
  });
  assert.deepEqual(await binding.runSessionBindLoop(duringError.ports, { flow: "onboarding" }), { kind: "cancelled" });
  assert.equal(duringError.calls.includes("refreshSession"), false);

  const duringRefresh = makePorts({ bindResults: [OTHER_BOARD] });
  duringRefresh.ports.refreshSession = async () => {
    duringRefresh.cancel();
    return { isExpired: false, status: "awaiting_cloud" };
  };
  assert.deepEqual(await binding.runSessionBindLoop(duringRefresh.ports, { flow: "onboarding" }), { kind: "cancelled" });
});

test("runSessionBindLoop: a lasting auth error refreshes the sign-in only once", async () => {
  const { calls, ports } = makePorts({ bindResults: [LAPSED, LAPSED, LAPSED, null] });
  const outcome = await binding.runSessionBindLoop(ports, { flow: "onboarding" });
  assert.deepEqual(outcome, { kind: "bound" });
  assert.equal(calls.filter((call) => call === "refreshAuth").length, 1);
});
