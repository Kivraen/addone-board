// Reads the firmware release the page offers, from its own host (design 4.2):
//
//   firmware/latest.json            { "firmware_version": "1.1.0" }
//   firmware/<version>/manifest.json   tools/firmware-release/make-web-release.mjs
//   firmware/<version>/<part>.bin
//
// The manifest is checked again on the board side by firmware-plan.ts
// (offsets, sizes, storage overlap); here it is only turned into a
// FirmwareRelease, with partitions.bin read and checked as the table to compare.

import type { FirmwarePart, FirmwarePartName, FirmwareRelease, FlashFreq, FlashMode, FlashSize } from "../../../lib/setup/types";

export class ReleaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReleaseError";
  }
}

const PART_NAMES: readonly FirmwarePartName[] = ["bootloader", "partitions", "boot_app0", "firmware"];
const MODES: readonly FlashMode[] = ["qio", "qout", "dio", "dout"];
const FREQS: readonly FlashFreq[] = ["80m", "40m", "26m", "20m"];
const SIZES: readonly FlashSize[] = ["1MB", "2MB", "4MB", "8MB", "16MB"];
const VERSION = /^[0-9A-Za-z.+-]{1,40}$/;
const FILE = /^[a-z0-9_]+\.bin$/;

export interface ParsedManifest {
  files: Record<FirmwarePartName, string>;
  release: Omit<FirmwareRelease, "partitionTable">;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseManifest(json: unknown): ParsedManifest {
  if (!isRecord(json) || json.schema_version !== 1) throw new ReleaseError("Unknown manifest format.");
  const version = json.firmware_version;
  if (typeof version !== "string" || !VERSION.test(version)) throw new ReleaseError("Manifest has no firmware version.");
  const flash = isRecord(json.flash) ? json.flash : {};
  const mode = flash.mode as FlashMode;
  const freq = flash.freq as FlashFreq;
  const size = flash.size as FlashSize;
  if (!MODES.includes(mode) || !FREQS.includes(freq) || !SIZES.includes(size)) {
    throw new ReleaseError("Manifest must state flash mode, frequency and size.");
  }
  // The page writes the images as they are (flasher-tool.ts headerMatches): only
  // the classic ESP32 settings it was built and checked for.
  if (mode !== "dio" || freq !== "40m" || size !== "4MB") {
    throw new ReleaseError("Manifest flash settings must be dio, 40m and 4MB.");
  }
  if (!Array.isArray(json.parts)) throw new ReleaseError("Manifest has no parts.");
  const parts: FirmwarePart[] = [];
  const files = {} as Record<FirmwarePartName, string>;
  for (const entry of json.parts) {
    if (!isRecord(entry)) throw new ReleaseError("Manifest part is malformed.");
    const name = entry.name as FirmwarePartName;
    if (!PART_NAMES.includes(name)) throw new ReleaseError("Manifest lists an unknown part.");
    if (typeof entry.file !== "string" || !FILE.test(entry.file)) throw new ReleaseError(`Manifest file for ${name} is malformed.`);
    const offset = typeof entry.offset === "string" && /^0x[0-9a-f]+$/i.test(entry.offset) ? parseInt(entry.offset, 16) : NaN;
    if (!Number.isInteger(offset)) throw new ReleaseError(`Manifest offset for ${name} is malformed.`);
    if (typeof entry.size !== "number" || typeof entry.sha256 !== "string") throw new ReleaseError(`Manifest entry for ${name} is incomplete.`);
    parts.push({ name, offset, sha256: entry.sha256.toLowerCase(), size: entry.size });
    files[name] = entry.file;
  }
  return { files, release: { flashFreq: freq, flashMode: mode, flashSize: size, parts, version } };
}

export interface ReleaseSource {
  // Firmware folder base URL, ending in "/".
  base: string;
  fetchBytes(url: string): Promise<Uint8Array>;
  fetchJson(url: string): Promise<unknown>;
  sha256Hex(bytes: Uint8Array): Promise<string>;
}

export interface LoadedRelease {
  fetchPart(part: FirmwarePart): Promise<Uint8Array>;
  release: FirmwareRelease;
}

export async function loadRelease(source: ReleaseSource): Promise<LoadedRelease> {
  const latest = await source.fetchJson(`${source.base}latest.json`);
  const version = isRecord(latest) ? latest.firmware_version : null;
  if (typeof version !== "string" || !VERSION.test(version)) throw new ReleaseError("latest.json names no version.");
  const folder = `${source.base}${encodeURIComponent(version)}/`;
  const { files, release } = parseManifest(await source.fetchJson(`${folder}manifest.json`));
  if (release.version !== version) throw new ReleaseError("Manifest version differs from latest.json.");
  const table = release.parts.find((part) => part.name === "partitions");
  if (!table) throw new ReleaseError("Manifest has no partition table.");
  const tableBytes = await source.fetchBytes(`${folder}${files.partitions}`);
  if (tableBytes.length !== table.size || (await source.sha256Hex(tableBytes)) !== table.sha256) {
    throw new ReleaseError("partitions.bin does not match the manifest.");
  }
  const cache = new Map<FirmwarePartName, Uint8Array>([["partitions", tableBytes]]);
  return {
    async fetchPart(part) {
      const cached = cache.get(part.name);
      if (cached) return cached.slice();
      const bytes = await source.fetchBytes(`${folder}${files[part.name]}`);
      cache.set(part.name, bytes);
      return bytes.slice();
    },
    release: { ...release, partitionTable: tableBytes },
  };
}
