// /wifi.js on the board: joins the home network from the board's own page
// (firmware/src/board_page_html.h). The hotspot is open Wi-Fi, so the password
// goes through the same encrypted pairing as every other setup: a code on the
// board, a press of its button. A plain http page has no crypto.subtle, hence
// the @noble port. Built into the firmware by build.mjs.

import { checkProvisioningPayload } from "../../lib/ap-provisioning-codec";
import { PAIRING_PATHS, PhonePairing } from "../../lib/setup/pairing";
import { createNoblePairingCrypto } from "../../lib/setup/pairing-noble";

interface JoinOptions {
  // The code the board must show. Resolve true when the person says it does.
  confirmCode: (code: string) => Promise<boolean>;
  password: string;
  // "press": now press the button; "wait": not yet; "joining": sent.
  progress: (step: "press" | "wait" | "joining") => void;
  ssid: string;
}

const PROVISIONING = "/api/v1/provisioning";
const LOST = "The board did not answer. Stay on its Wi-Fi and try again.";
// One more pairing needs one more hold (the board's pair budget).
const HOLD_AGAIN = "Hold the board's button for 5 seconds to close this Wi-Fi, hold it again to open it, then reload this page.";
const FAILURES: Record<string, string> = {
  busy: "The board is busy. Wait a minute and try again.",
  digits_mismatch: "The codes did not match, so nothing was sent. Try again.",
  expired: "That took too long, so nothing was sent. Try again.",
  needs_replug: HOLD_AGAIN,
  rate_limited: "Wait a few seconds and try again.",
};

const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function sessionId(): string {
  const bytes = random(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

async function call(path: string, body?: unknown, timeoutMs = 8000): Promise<{ json: Record<string, unknown>; ok: boolean }> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const answer = await fetch(path, {
      cache: "no-store",
      signal: abort.signal,
      ...(body ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" }, method: "POST" } : {}),
    });
    return { json: await answer.json(), ok: answer.ok };
  } finally {
    clearTimeout(timer);
  }
}

// Resolves when the board's own Wi-Fi is gone, which it closes once it is on the
// other one. (Or the phone lost it when the board changed radio channel: the
// page then says what to do if the board does not turn up.) Throws an Error
// with the text to show otherwise.
async function join(options: JoinOptions): Promise<void> {
  const { json: info } = await call(`${PROVISIONING}/info`);
  if (!info.pair_ready) throw new Error(HOLD_AGAIN);
  const payload = checkProvisioningPayload({
    claim_token: "addone-home-network",
    hardware_profile_hint: null,
    onboarding_session_id: sessionId(),
    schema_version: 1,
    wifi_password: options.password,
    wifi_ssid: options.ssid,
  });
  if (!payload.ok) throw new Error("Check the Wi-Fi name and password.");

  const pairing = new PhonePairing({
    crypto: createNoblePairingCrypto({ randomBytes: random }),
    hardwareUid: String(info.hardware_uid),
    now: () => performance.now(),
  });
  const ended = () => {
    const state = pairing.state;
    return state.name === "failed" ? new Error(FAILURES[state.reason] ?? "The board did not take it. Try again.") : null;
  };
  const step = async (path: string, body: unknown) => {
    const answer = await call(path, body);
    if (!answer.ok) pairing.boardError(String(answer.json.error));
    const failure = ended();
    if (failure) throw failure;
    return answer.json;
  };

  let polling = true;
  const poll = async () => {
    while (polling && !ended()) {
      const mark = pairing.beginStatusPoll();
      const query = `?pair_id=${mark.query.pair_id}&nonce=${mark.query.nonce}`;
      const answer = await call(PAIRING_PATHS.status + query, undefined, 1000).catch(() => null);
      if (answer) await pairing.onStatus(answer.json, mark);
      if (pairing.state.name === "confirmed") return;
      options.progress(pairing.mayPress ? "press" : "wait");
      await sleep(400);
    }
  };

  const answer = await step(PAIRING_PATHS.pair, await pairing.start());
  await step(PAIRING_PATHS.reveal, await pairing.acceptPairAnswer(answer));
  pairing.revealAccepted();
  const polls = poll();
  try {
    const matches = await options.confirmCode(String(pairing.code));
    while (matches && !pairing.canConfirmDigits && !ended()) await sleep(100);
    if (!ended()) {
      if (matches) pairing.confirmDigitsMatch();
      else pairing.digitsDoNotMatch();
    }
    await polls;
  } finally {
    polling = false;
  }
  const failure = ended();
  if (failure) throw failure;
  await call(PAIRING_PATHS.session, await pairing.sealSession(payload.json));
  options.progress("joining");

  // The board closes this Wi-Fi once it is on the other one: silence is good.
  for (let silent = 0, i = 0; i < 120; i += 1) {
    await sleep(1000);
    const state = await call(`${PROVISIONING}/info`, undefined, 2000).catch(() => null);
    if (!state) {
      if ((silent += 1) >= 8) return;
      continue;
    }
    silent = 0;
    if (state.json.provisioning_state === "ready" && state.json.last_failure_reason) {
      throw new Error(`The board could not join. Check the name and password; it needs 2.4 GHz Wi-Fi. ${HOLD_AGAIN}`);
    }
  }
  throw new Error(LOST);
}

(globalThis as unknown as { joinWifi: typeof join }).joinWifi = join;
