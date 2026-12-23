// `addone-setup-serial-v1`: the host side of the USB setup protocol
// (Docs/plans/r5-browser-setup-design.md, 2.3). Pure: bytes in, messages out.
//
//   host -> board: one JSON object per line, at most 1024 bytes, "\n" ended.
//   board -> host: `setup_response` (with the command's `id` and an
//                  `rx: {len, crc32}` echo of the line it received) and
//                  `setup_event` lines, mixed with log noise and QA lines.
//
// The board's framing is firmware/src/provisioning_codec.*; the CRC is the same
// IEEE CRC-32 (tests share check values).

import type { BoardEvent, BoardEventName } from "./types";

export const SETUP_PROTOCOL_VERSION = 1;
export const MAX_COMMAND_BYTES = 1024;
// A board line longer than this is dropped up to its newline (noise or damage).
export const MAX_RECEIVED_LINE_BYTES = 16 * 1024;
export const MAX_SEND_ATTEMPTS = 3;
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,40}$/;

export type SetupCommandName = "setup_info" | "setup_scan" | "setup_provision" | "setup_cancel" | "setup_local" | "setup_home";

const BOARD_EVENTS: ReadonlySet<string> = new Set<BoardEventName>([
  "wifi_connecting",
  "wifi_connected",
  "wifi_failed",
  "claim_retry",
  "claimed",
  "claim_failed",
  "reverted",
  "hotspot_reopened",
]);

// --- CRC-32 (IEEE, as zlib) -----------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function crc32Hex(bytes: Uint8Array): string {
  return crc32(bytes).toString(16).padStart(8, "0");
}

const encoder = new TextEncoder();

// --- Sending ------------------------------------------------------------------------

export interface EncodedCommand {
  // The whole line without the newline: what the board's rx echo must describe.
  body: Uint8Array;
  cmd: SetupCommandName;
  crc32: string;
  id: string;
  length: number;
  // The check the line carries about itself (bytes before `,"tx":`).
  tx: RxEcho;
  // What to write to the port: body + "\n".
  wire: Uint8Array;
}

export class CommandTooLongError extends Error {
  constructor(public readonly length: number) {
    super(`Setup command is ${length} bytes; the board accepts at most ${MAX_COMMAND_BYTES}.`);
    this.name = "CommandTooLongError";
  }
}

// The line is one JSON object whose last member is a check over every byte
// before it, so the board applies nothing that did not arrive intact
// (firmware/src/provisioning_codec.h, Integrity):
//   P + ,"tx":{"len":N,"crc32":"xxxxxxxx"}}
// `fields` must not contain `cmd`, `id` or `tx`. The result holds secrets when
// the command is setup_provision: never log `wire` or `body`.
export function encodeCommand(
  cmd: SetupCommandName,
  id: string,
  fields: Record<string, unknown> = {},
): EncodedCommand {
  if (!REQUEST_ID_PATTERN.test(id)) {
    throw new Error("Setup command id must be 1 to 40 characters of [A-Za-z0-9_.:-].");
  }
  if ("cmd" in fields || "id" in fields || "tx" in fields) {
    throw new Error("Setup command fields cannot override cmd, id or tx.");
  }
  // JSON.stringify escapes every control character, so the line holds no "\n".
  const object = JSON.stringify({ cmd, id, ...fields });
  const covered = encoder.encode(object.slice(0, -1)); // without the closing brace
  const tx: RxEcho = { crc32: crc32Hex(covered), len: covered.length };
  const body = encoder.encode(`${object.slice(0, -1)},"tx":{"len":${tx.len},"crc32":"${tx.crc32}"}}`);
  if (body.length > MAX_COMMAND_BYTES) {
    throw new CommandTooLongError(body.length);
  }
  const wire = new Uint8Array(body.length + 1);
  wire.set(body);
  wire[body.length] = 0x0a;
  return { body, cmd, crc32: crc32Hex(body), id, length: body.length, tx, wire };
}

// --- Receiving ----------------------------------------------------------------------

export interface RxEcho {
  crc32: string;
  len: number;
}

export type SerialMessage =
  | {
      cmd: string | null;
      error: string | null;
      id: string;
      kind: "setup_response";
      // The board's text with an error. Read for its class only, never shown.
      message?: string | null;
      ok: boolean;
      result: Record<string, unknown>;
      rx: RxEcho | null;
    }
  | { event: BoardEvent; kind: "setup_event" }
  | { id: string | null; kind: "qa_response"; ok: boolean; result: Record<string, unknown> }
  | { kind: "qa_event"; payload: Record<string, unknown> }
  // Anything else: boot banner, log noise, broken JSON. Kept for the probe.
  | { kind: "text"; line: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readEcho(value: unknown): RxEcho | null {
  if (!isRecord(value)) {
    return null;
  }
  const { crc32: crc, len } = value;
  if (typeof len !== "number" || !Number.isInteger(len) || len < 0 || typeof crc !== "string" || !/^[0-9a-f]{8}$/i.test(crc)) {
    return null;
  }
  return { crc32: crc.toLowerCase(), len };
}

export function parseBoardLine(line: string): SerialMessage {
  const text = line.replace(/\r$/, "");
  if (!text.startsWith("{")) {
    return { kind: "text", line: text };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "text", line: text };
  }
  if (!isRecord(parsed)) {
    return { kind: "text", line: text };
  }
  const result = isRecord(parsed.result) ? parsed.result : {};
  switch (parsed.type) {
    case "setup_response":
      if (typeof parsed.id !== "string" || parsed.id.length === 0) {
        return { kind: "text", line: text };
      }
      return {
        cmd: typeof parsed.cmd === "string" ? parsed.cmd : null,
        error: typeof parsed.error === "string" ? parsed.error : null,
        id: parsed.id,
        kind: "setup_response",
        message: typeof parsed.message === "string" ? parsed.message : null,
        ok: parsed.ok === true,
        result,
        rx: readEcho(parsed.rx),
      };
    case "setup_event": {
      if (typeof parsed.event !== "string" || !BOARD_EVENTS.has(parsed.event)) {
        return { kind: "text", line: text };
      }
      const event: BoardEvent = { event: parsed.event as BoardEventName };
      if (typeof parsed.reason === "string") event.reason = parsed.reason;
      if (typeof parsed.message === "string") event.message = parsed.message;
      if (typeof parsed.final === "boolean") event.final = parsed.final;
      if (typeof parsed.wifi_reason === "number" && Number.isInteger(parsed.wifi_reason) && parsed.wifi_reason > 0 && parsed.wifi_reason < 256) {
        event.wifi_reason = parsed.wifi_reason;
      }
      return { event, kind: "setup_event" };
    }
    case "qa_response":
      return { id: typeof parsed.id === "string" ? parsed.id : null, kind: "qa_response", ok: parsed.ok === true, result };
    case "qa_event":
      return { kind: "qa_event", payload: parsed };
    default:
      return { kind: "text", line: text };
  }
}

// Splits a byte stream into lines. Chunks may cut lines (and UTF-8 characters)
// anywhere. A line over MAX_RECEIVED_LINE_BYTES is dropped up to its newline.
export class LineDecoder {
  private pending: number[] = [];
  private dropping = false;
  private readonly decoder = new TextDecoder("utf-8", { fatal: false });

  push(chunk: Uint8Array): SerialMessage[] {
    const messages: SerialMessage[] = [];
    for (let i = 0; i < chunk.length; i += 1) {
      const byte = chunk[i];
      if (byte === 0x0a) {
        if (!this.dropping) {
          messages.push(parseBoardLine(this.decoder.decode(Uint8Array.from(this.pending))));
        }
        this.pending = [];
        this.dropping = false;
        continue;
      }
      if (this.dropping) {
        continue;
      }
      if (this.pending.length >= MAX_RECEIVED_LINE_BYTES) {
        this.pending = [];
        this.dropping = true;
        continue;
      }
      this.pending.push(byte);
    }
    return messages;
  }
}

// --- Echo check and resend -------------------------------------------------------------

export type EchoCheck = "match" | "mismatch" | "missing";

export function checkEcho(sent: EncodedCommand, response: { rx: RxEcho | null }): EchoCheck {
  if (!response.rx) {
    return "missing";
  }
  return response.rx.len === sent.length && response.rx.crc32 === sent.crc32 ? "match" : "mismatch";
}

// One command's exchange. `attempts` counts sends so far (1 after the first).
// The board checks the line's own `tx` before applying anything and refuses a
// damaged line (ok:false) without applying it.
//   - echo matches: done (the board applied exactly what was sent);
//   - echo differs, no echo, a refusal of the line (check_*, line_too_long,
//     invalid_command, id_invalid) or no answer: resend, up to
//     MAX_SEND_ATTEMPTS sends. The board treats a resend as the same command
//     only when id AND check match (provisioning_codec.h, CommandMemory), so
//     an identical resend is never applied twice.
export type ExchangeStep =
  | { action: "done" }
  | { action: "resend" }
  | { action: "fail"; reason: "unreliable_link" | "no_answer" };

export const LINE_DAMAGE_ERRORS: ReadonlySet<string> = new Set([
  "check_mismatch",
  "check_missing",
  "line_too_long",
  "invalid_command",
  "id_invalid",
]);

export function nextExchangeStep(
  sent: EncodedCommand,
  outcome: { error?: string | null; kind: "response"; rx: RxEcho | null } | { kind: "timeout" },
  attempts: number,
): ExchangeStep {
  const canResend = attempts < MAX_SEND_ATTEMPTS;
  if (outcome.kind === "timeout") {
    return canResend ? { action: "resend" } : { action: "fail", reason: "no_answer" };
  }
  if (outcome.error && LINE_DAMAGE_ERRORS.has(outcome.error)) {
    // The board refused a damaged line and applied nothing.
    return canResend ? { action: "resend" } : { action: "fail", reason: "unreliable_link" };
  }
  const echo = checkEcho(sent, outcome);
  if (echo === "match") {
    return { action: "done" };
  }
  return canResend ? { action: "resend" } : { action: "fail", reason: "unreliable_link" };
}
