// What the flasher does with a board (Docs/plans/r5-browser-setup-design.md, 4.2-4.3).
// Pure: the probe's bytes and lines in, a plan out.
//
// The rule that protects people's boards: erase is pre-ticked only when the
// whole storage area (0x9000-0xE000, all 20 KB) reads blank, and an update
// without erase is offered only when the partition table matches ours, or is
// the one older table known to keep storage in the same place.

import type { FirmwarePart, FirmwarePartName, FirmwareRelease, FlashPlan, FlashWarning, ProbeResult } from "./types";

export const PARTITION_TABLE_OFFSET = 0x8000;
export const PARTITION_TABLE_MAX_BYTES = 0x1000;
// What the page reads at 0x8000: the table area gen_esp32part fills (0xC00).
export const PARTITION_TABLE_READ_BYTES = 0xc00;
export const STORAGE_START = 0x9000;
export const STORAGE_END = 0xe000;
export const STORAGE_BYTES = STORAGE_END - STORAGE_START; // 20 KB, five 4 KB pages
export const APP_SLOT_END = 0x10000 + 0x1f0000; // app0, partitions/addone_ota_v2.csv

// partitions/addone_ota.csv as built: the smaller update slots of every board
// flashed before 2.0.0. Storage, otadata and the first slot start where v2
// has them, so such a board moves to v2 over USB without losing anything.
const V1_PARTITION_TABLE = Uint8Array.from(
  (
    "aa50010200900000005000006e76730000000000000000000000000000000000" +
    "aa50010000e00000002000006f74616461746100000000000000000000000000" +
    "aa50001000000100000014006170703000000000000000000000000000000000" +
    "aa50001100001500000014006170703100000000000000000000000000000000" +
    "aa50018200002900000016007370696666730000000000000000000000000000" +
    "aa50010300003f0000000100636f726564756d70000000000000000000000000" +
    "ebebffffffffffffffffffffffffffff972dae2ff872a0142d60bad124c0666b"
  )
    .match(/../g)!
    .map((byte) => Number.parseInt(byte, 16)),
);
const STORAGE_ENTRIES_BYTES = 2 * 32; // nvs and otadata

// The bench's four parts and offsets (releases/factory-stable.json).
export const PART_OFFSETS: Readonly<Record<FirmwarePartName, number>> = {
  boot_app0: 0xe000,
  bootloader: 0x1000,
  firmware: 0x10000,
  partitions: 0x8000,
};

// Where each part must end, so none spills into the next or into storage.
const PART_LIMITS: Readonly<Record<FirmwarePartName, number>> = {
  boot_app0: 0x10000,
  bootloader: PARTITION_TABLE_OFFSET,
  firmware: APP_SLOT_END,
  partitions: STORAGE_START,
};

const PART_ORDER: readonly FirmwarePartName[] = ["bootloader", "partitions", "boot_app0", "firmware"];

const BOOT_LINE = /^AddOne firmware (\S+)/;

// --- Probe readings -------------------------------------------------------------------

export interface AddOneSign {
  seen: boolean;
  // From the boot line, when one was printed.
  version: string | null;
}

// Any `AddOne firmware` boot line, any `qa_response` or `setup_response` means
// AddOne firmware. A missing setup_info alone means nothing: shipped boards
// answer QA but predate setup_*.
export function detectAddOne(lines: readonly string[]): AddOneSign {
  let seen = false;
  let version: string | null = null;
  for (const raw of lines) {
    const line = raw.replace(/\r$/, "");
    const boot = BOOT_LINE.exec(line);
    if (boot) {
      seen = true;
      version = boot[1];
      continue;
    }
    if (!line.startsWith("{")) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(line);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        ((parsed as { type?: unknown }).type === "qa_response" || (parsed as { type?: unknown }).type === "setup_response")
      ) {
        seen = true;
      }
    } catch {
      // noise
    }
  }
  return { seen, version };
}

// Blank means every one of the 20 KB reads 0xFF. A short read is not blank
// (and planFirmware treats it as no read at all).
export function isStorageBlank(storage: Uint8Array | null): boolean {
  if (!storage || storage.length !== STORAGE_BYTES) {
    return false;
  }
  for (let i = 0; i < storage.length; i += 1) {
    if (storage[i] !== 0xff) {
      return false;
    }
  }
  return true;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// The board's table matches when it holds our partitions.bin byte for byte.
export function partitionTableMatches(read: Uint8Array, ours: Uint8Array): boolean {
  if (ours.length === 0 || read.length < ours.length) {
    return false;
  }
  for (let i = 0; i < ours.length; i += 1) {
    if (read[i] !== ours[i]) {
      return false;
    }
  }
  return true;
}

// True for a v1 board whose storage the release keeps in place.
export function canGrowSlots(read: Uint8Array, ours: Uint8Array): boolean {
  return (
    partitionTableMatches(read, V1_PARTITION_TABLE) &&
    partitionTableMatches(ours, V1_PARTITION_TABLE.subarray(0, STORAGE_ENTRIES_BYTES))
  );
}

// --- Versions (as firmware/src/firmware_version.cpp and the server) ----------------------

interface ParsedVersion {
  label: string | null;
  labelNumber: number;
  numbers: [number, number, number];
}

const VERSION_PATTERN = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z]{1,23})(?:\.(\d{1,9}))?)?$/;

function parseVersion(text: string | null | undefined): ParsedVersion | null {
  const match = VERSION_PATTERN.exec((text ?? "").trim());
  if (!match) {
    return null;
  }
  return {
    label: match[4] ?? null,
    labelNumber: match[5] ? Number(match[5]) : 0,
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
  };
}

// -1, 0, 1, or null when either cannot be read. A release without a label
// sorts after any labelled build of the same number.
export function compareFirmwareVersions(left: string | null | undefined, right: string | null | undefined): -1 | 0 | 1 | null {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) {
    return null;
  }
  for (let i = 0; i < 3; i += 1) {
    if (a.numbers[i] !== b.numbers[i]) {
      return a.numbers[i] > b.numbers[i] ? 1 : -1;
    }
  }
  if (a.label === null || b.label === null) {
    if (a.label === b.label) return 0;
    return a.label === null ? 1 : -1;
  }
  if (a.label !== b.label) {
    // Byte order, as strcmp in the firmware.
    return a.label > b.label ? 1 : -1;
  }
  if (a.labelNumber !== b.labelNumber) {
    return a.labelNumber > b.labelNumber ? 1 : -1;
  }
  return 0;
}

// --- Release checks ----------------------------------------------------------------------

export class InvalidReleaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidReleaseError";
  }
}

// The four parts, in write order, each at its fixed offset and inside its
// bounds. No part may touch the storage area: that would wipe the identity.
export function checkReleaseParts(release: FirmwareRelease): FirmwarePart[] {
  const byName = new Map<FirmwarePartName, FirmwarePart>();
  for (const part of release.parts) {
    if (byName.has(part.name)) {
      throw new InvalidReleaseError(`Release lists ${part.name} twice.`);
    }
    byName.set(part.name, part);
  }
  if (byName.size !== PART_ORDER.length || release.parts.length !== PART_ORDER.length) {
    throw new InvalidReleaseError("Release must hold exactly bootloader, partitions, boot_app0 and firmware.");
  }
  return PART_ORDER.map((name) => {
    const part = byName.get(name);
    if (!part) {
      throw new InvalidReleaseError(`Release is missing ${name}.`);
    }
    if (part.offset !== PART_OFFSETS[name]) {
      throw new InvalidReleaseError(`${name} must be written at 0x${PART_OFFSETS[name].toString(16)}.`);
    }
    if (!Number.isInteger(part.size) || part.size <= 0) {
      throw new InvalidReleaseError(`${name} is empty.`);
    }
    const end = part.offset + part.size;
    if (end > PART_LIMITS[name]) {
      throw new InvalidReleaseError(`${name} runs past 0x${PART_LIMITS[name].toString(16)}.`);
    }
    if (part.offset < STORAGE_END && end > STORAGE_START) {
      throw new InvalidReleaseError(`${name} overlaps the storage area.`);
    }
    if (!/^[0-9a-f]{64}$/.test(part.sha256)) {
      throw new InvalidReleaseError(`${name} has no SHA-256.`);
    }
    return { ...part };
  });
}

function checkFlashSettings(release: FirmwareRelease) {
  if (!release.flashMode || !release.flashFreq || !release.flashSize) {
    throw new InvalidReleaseError("Release must state flash mode, frequency and size explicitly.");
  }
  if (release.partitionTable.length === 0 || release.partitionTable.length > PARTITION_TABLE_READ_BYTES) {
    throw new InvalidReleaseError("Release partition table is missing or too large.");
  }
  if (!parseVersion(release.version)) {
    throw new InvalidReleaseError("Release version cannot be read.");
  }
}

// --- The plan --------------------------------------------------------------------------------

// `accounts: false` is a page whose release has no server. Updating a board that
// belongs to an account with it would cut the board off from that account, so
// only a board that says it has none keeps its data. Older firmware cannot say.
export function planFirmware(probe: ProbeResult, release: FirmwareRelease, { accounts = true } = {}): FlashPlan {
  checkFlashSettings(release);
  const parts = checkReleaseParts(release);

  const sign = detectAddOne(probe.bootLines);
  const boardVersion =
    (typeof probe.info?.firmware_version === "string" && probe.info.firmware_version) || sign.version || null;
  // An info result with a readable version only comes from AddOne firmware.
  const addOneSeen = sign.seen || (typeof probe.info?.firmware_version === "string" && probe.info.firmware_version.length > 0);

  const warnings: FlashWarning[] = [];
  const env = probe.info?.identity_env;
  if (typeof env === "string" && env.length > 0 && env !== "prod") {
    warnings.push("identity_env_not_prod");
  }

  const base = {
    addOneSeen,
    askKeepOrErase: false,
    boardVersion,
    eraseOffered: true,
    erasePreTicked: false,
    eraseRequired: false,
    flashFreq: release.flashFreq,
    flashMode: release.flashMode,
    flashSize: release.flashSize,
    parts,
    releaseVersion: release.version,
    retry: null,
    warnings,
  };

  // A failed, short or empty read decides nothing: guessing could wipe a board.
  if (
    !probe.partitionTable ||
    probe.partitionTable.length !== PARTITION_TABLE_READ_BYTES ||
    !probe.storage ||
    probe.storage.length !== STORAGE_BYTES
  ) {
    return { ...base, eraseOffered: false, kind: "probe_incomplete", retry: "read_again" };
  }

  const tableMatches = partitionTableMatches(probe.partitionTable, release.partitionTable);
  const blank = isStorageBlank(probe.storage);
  const own = boardVersion !== null && isOwnFirmware(boardVersion);
  if (!tableMatches && (own || !blank)) {
    // A mismatch over something that is there counts only when a second read
    // agrees byte for byte: one bad read must not lead to an erase.
    const reread = probe.partitionTableReread;
    if (!reread || reread.length !== probe.partitionTable.length || !sameBytes(reread, probe.partitionTable)) {
      return { ...base, eraseOffered: false, kind: "probe_incomplete", retry: "reread_table" };
    }
  }

  const mayHaveAccount = !accounts && probe.info?.ready_for_tracking !== false;
  // Firmware the owner changed (Docs/CORE.md), before an install, an erase or an
  // update is offered: it stays and can join as it is. Replacing it is a choice of its own.
  if (own) {
    const fits = tableMatches || canGrowSlots(probe.partitionTable, release.partitionTable);
    const ownWarnings: FlashWarning[] = ["own_firmware", ...(fits ? [] : (["own_layout"] as const)), ...(mayHaveAccount ? (["may_have_account"] as const) : [])];
    return { ...base, kind: "none", warnings: [...warnings, ...ownWarnings] };
  }

  if (blank) {
    // Nothing to lose. A different table makes the erase required as well.
    return { ...base, erasePreTicked: true, eraseRequired: !tableMatches, kind: "install" };
  }

  const comparison = compareFirmwareVersions(release.version, boardVersion);
  if (addOneSeen && comparison === -1 && !mayHaveAccount) {
    // Newer than this page, whatever its layout: it stays as it is and goes on
    // to its Wi-Fi. Only an erase puts the older release on it.
    return { ...base, kind: "newer" };
  }

  const growsSlots = !tableMatches && canGrowSlots(probe.partitionTable, release.partitionTable);
  if (!tableMatches && !growsSlots) {
    // A different layout breaks OTA and may not match our storage area, so no
    // update without erase. Erasing data that is there stays the user's own
    // explicit choice: required to go ahead, never ticked for them.
    return { ...base, askKeepOrErase: !addOneSeen, eraseRequired: true, kind: "install" };
  }

  if (!addOneSeen) {
    return { ...base, askKeepOrErase: true, kind: "install" };
  }
  if (mayHaveAccount && (comparison !== 0 || growsSlots)) {
    return { ...base, eraseRequired: true, kind: "install", warnings: [...warnings, "may_have_account"] };
  }
  if (growsSlots) {
    warnings.push("grows_slots");
  }

  if (comparison === null) {
    // AddOne board of unknown version: update without erase, but say so.
    return { ...base, kind: "update", warnings: [...warnings, "version_unknown"] };
  }
  if (comparison === 0 && !growsSlots) {
    // The same number can be a build with a server: going on writes nothing,
    // writing it again without an erase is not offered.
    return { ...base, kind: "none", warnings: mayHaveAccount ? [...warnings, "may_have_account"] : warnings };
  }
  return { ...base, kind: "update" };
}

function isOwnFirmware(version: string): boolean {
  return /-mine\b/.test(version);
}

// Our release may go over the owner's firmware and keep what is stored, as an
// update would. A lower number or another layout needs an erase, as for any board.
export function canReplaceOwnFirmware(plan: FlashPlan): boolean {
  if (!plan.warnings.includes("own_firmware") || plan.warnings.includes("own_layout") || plan.warnings.includes("may_have_account")) return false;
  const comparison = compareFirmwareVersions(plan.releaseVersion, plan.boardVersion);
  return comparison !== null && comparison >= 0;
}

// Whether the user's choice may go ahead. `erase` is the box as the user left it.
export type PlanChoiceCheck =
  | { ok: true; writes: boolean }
  | { ok: false; reason: "erase_required" | "downgrade_needs_erase" | "probe_incomplete" };

export function checkPlanChoice(plan: FlashPlan, choice: { erase: boolean; reinstall?: boolean }): PlanChoiceCheck {
  if (plan.kind === "probe_incomplete") {
    return { ok: false, reason: "probe_incomplete" };
  }
  if (plan.eraseRequired && !choice.erase) {
    return { ok: false, reason: "erase_required" };
  }
  if (plan.kind === "newer" && !choice.erase) {
    return choice.reinstall ? { ok: false, reason: "downgrade_needs_erase" } : { ok: true, writes: false };
  }
  if (plan.kind === "none" && !choice.erase) {
    if (!choice.reinstall) return { ok: true, writes: false };
    if (plan.warnings.includes("may_have_account") || (plan.warnings.includes("own_firmware") && !canReplaceOwnFirmware(plan))) return { ok: false, reason: "erase_required" };
  }
  return { ok: true, writes: true };
}
