import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after, before } from "node:test";

import { loadSetupModules } from "./setup-test-loader.mjs";

let plan;
let wayOut;
let cleanup = async () => undefined;

before(async () => {
  const modules = await loadSetupModules();
  plan = modules.plan;
  wayOut = modules.wayOut;
  cleanup = modules.cleanup;
});

after(async () => {
  await cleanup();
});

const SHA = "a".repeat(64);
const OUR_TABLE = Uint8Array.from([0xaa, 0x50, 0x01, 0x02, 0x00, 0x90, 0x00, 0x00, 0x00, 0x50, 0x00, 0x00]);

function release(overrides = {}) {
  return {
    flashFreq: "40m",
    flashMode: "dio",
    flashSize: "4MB",
    partitionTable: OUR_TABLE,
    parts: [
      { name: "bootloader", offset: 0x1000, sha256: SHA, size: 0x4000 },
      { name: "partitions", offset: 0x8000, sha256: SHA, size: 0xc00 },
      { name: "boot_app0", offset: 0xe000, sha256: SHA, size: 0x2000 },
      { name: "firmware", offset: 0x10000, sha256: SHA, size: 0x100000 },
    ],
    version: "2.1.0",
    ...overrides,
  };
}

const blankStorage = () => new Uint8Array(0x5000).fill(0xff);
const usedStorage = (at = 0x4fff) => {
  const storage = blankStorage();
  storage[at] = 0x00;
  return storage;
};
const ourTable = () => {
  const table = new Uint8Array(0xc00).fill(0xff);
  table.set(OUR_TABLE);
  return table;
};
const otherTable = () => {
  const table = ourTable();
  table[5] = 0x91;
  return table;
};

function probe(overrides = {}) {
  return { bootLines: [], info: null, partitionTable: ourTable(), storage: usedStorage(), ...overrides };
}

test("erase is pre-ticked only when all 20 KB of storage read blank", () => {
  const fresh = plan.planFirmware(probe({ storage: blankStorage() }), release());
  assert.equal(fresh.kind, "install");
  assert.equal(fresh.erasePreTicked, true);
  assert.equal(fresh.eraseRequired, false);

  // Storage rotates through five pages: a blank first page proves nothing.
  for (const at of [0x0000, 0x1000, 0x2fff, 0x4fff]) {
    const result = plan.planFirmware(probe({ storage: usedStorage(at) }), release());
    assert.equal(result.erasePreTicked, false, `used byte at 0x${at.toString(16)}`);
  }
  assert.equal(plan.isStorageBlank(blankStorage().subarray(0, 0x1000)), false);
  assert.equal(plan.isStorageBlank(null), false);
});

test("a different partition table over data: erase required but never ticked, after a second read agrees", () => {
  const first = plan.planFirmware(probe({ bootLines: ["AddOne firmware 2.0.0"], partitionTable: otherTable() }), release());
  assert.equal(first.kind, "probe_incomplete");
  assert.equal(first.retry, "reread_table");
  assert.equal(first.eraseOffered, false);

  // The second read disagrees with the first: still nothing decided.
  const flaky = otherTable();
  flaky[6] = 0x13;
  assert.equal(
    plan.planFirmware(probe({ partitionTable: otherTable(), partitionTableReread: flaky }), release()).kind,
    "probe_incomplete",
  );

  const result = plan.planFirmware(
    probe({ bootLines: ["AddOne firmware 2.0.0"], partitionTable: otherTable(), partitionTableReread: otherTable() }),
    release(),
  );
  assert.equal(result.kind, "install");
  assert.equal(result.eraseRequired, true);
  assert.equal(result.erasePreTicked, false); // erasing data that is there is the user's own choice
  assert.deepEqual(plan.checkPlanChoice(result, { erase: false }), { ok: false, reason: "erase_required" });
  assert.deepEqual(plan.checkPlanChoice(result, { erase: true }), { ok: true, writes: true });

  // Blank storage: nothing to lose, so ticked and required.
  const blankOther = plan.planFirmware(probe({ partitionTable: otherTable(), storage: blankStorage() }), release());
  assert.equal(blankOther.eraseRequired, true);
  assert.equal(blankOther.erasePreTicked, true);
});

test("a board with the older, smaller update slots moves to the larger ones without an erase", () => {
  const v1 = new Uint8Array(readFileSync(new URL("../firmware/releases/factory-fw-prod-1.0.0/partitions.bin", import.meta.url)));
  const larger = v1.slice(0, 6 * 32);
  larger[2 * 32 + 10] = 0x1f; // app0 size, 0x140000 to 0x1f0000
  const grown = release({ partitionTable: larger });
  const board = (overrides = {}) =>
    probe({ bootLines: ["AddOne firmware 1.0.0"], partitionTable: v1, partitionTableReread: v1, ...overrides });

  const update = plan.planFirmware(board(), grown);
  assert.equal(update.kind, "update");
  assert.equal(update.eraseRequired, false);
  assert.deepEqual(update.warnings, ["grows_slots"]);
  assert.deepEqual(plan.checkPlanChoice(update, { erase: false }), { ok: true, writes: true });

  // Same version, small slots: still worth writing. A newer board stays as it is.
  assert.equal(plan.planFirmware(board({ bootLines: ["AddOne firmware 2.1.0"] }), grown).kind, "update");
  assert.equal(plan.planFirmware(board({ bootLines: ["AddOne firmware 2.2.0"] }), grown).kind, "newer");

  // One read is not enough, and a table one byte off is not ours.
  assert.equal(plan.planFirmware(board({ partitionTableReread: undefined }), grown).kind, "probe_incomplete");
  const near = v1.slice();
  near[5] = 0xa0;
  assert.equal(plan.planFirmware(board({ partitionTable: near, partitionTableReread: near }), grown).eraseRequired, true);

  // A release that moves storage cannot keep the board's data.
  const moved = larger.slice();
  moved[5] = 0xa0;
  assert.equal(plan.planFirmware(board(), release({ partitionTable: moved })).eraseRequired, true);
});

test("a short, empty or failed table read on a used board suggests nothing destructive", () => {
  // Review repro (plan_check): these planned an install with erase ticked and required.
  for (const partitionTable of [ourTable().subarray(0, 16), new Uint8Array(0), null, new Uint8Array(0xc01).fill(0xff)]) {
    const result = plan.planFirmware(probe({ bootLines: ["AddOne firmware 2.0.0"], partitionTable }), release());
    assert.equal(result.kind, "probe_incomplete", `table of ${partitionTable?.length}`);
    assert.equal(result.erasePreTicked, false);
    assert.equal(result.eraseRequired, false);
    assert.equal(result.eraseOffered, false);
  }
});

test("an empty info object is not an AddOne sign", () => {
  const result = plan.planFirmware(probe({ info: {} }), release());
  assert.equal(result.addOneSeen, false);
  assert.equal(result.askKeepOrErase, true);
});

test("any AddOne boot line or qa_response means AddOne firmware", () => {
  assert.deepEqual(plan.detectAddOne(["ets Jun  8 2016", "AddOne firmware 2.0.0-beta.24\r"]), { seen: true, version: "2.0.0-beta.24" });
  assert.equal(plan.detectAddOne(['{"type":"qa_response","id":"1","ok":true}']).seen, true);
  assert.equal(plan.detectAddOne(['{"type":"setup_response","id":"1","ok":true}']).seen, true);
  assert.equal(plan.detectAddOne(["Some other firmware", '{"type":"hello"}', "{broken"]).seen, false);
});

test("table matches and AddOne seen: update without erase, by version", () => {
  const older = plan.planFirmware(probe({ bootLines: ["AddOne firmware 2.0.0"] }), release());
  assert.equal(older.kind, "update");
  assert.equal(older.erasePreTicked, false);
  assert.equal(older.eraseRequired, false);
  assert.equal(older.boardVersion, "2.0.0");
  assert.deepEqual(plan.checkPlanChoice(older, { erase: false }), { ok: true, writes: true });

  const same = plan.planFirmware(probe({ bootLines: ["AddOne firmware 2.1.0"] }), release());
  assert.equal(same.kind, "none");
  assert.deepEqual(plan.checkPlanChoice(same, { erase: false }), { ok: true, writes: false });
  assert.deepEqual(plan.checkPlanChoice(same, { erase: false, reinstall: true }), { ok: true, writes: true });

  const newer = plan.planFirmware(probe({ info: { firmware_version: "2.2.0" } }), release());
  // A newer board stays as it is and goes on to its Wi-Fi; the older release needs an erase.
  assert.equal(newer.kind, "newer");
  assert.equal(newer.eraseRequired, false);
  assert.deepEqual(plan.checkPlanChoice(newer, { erase: false }), { ok: true, writes: false });
  assert.deepEqual(plan.checkPlanChoice(newer, { erase: false, reinstall: true }), { ok: false, reason: "downgrade_needs_erase" });
  assert.deepEqual(plan.checkPlanChoice(newer, { erase: true }), { ok: true, writes: true });

  // A labelled build sorts before the release of the same number.
  assert.equal(plan.planFirmware(probe({ bootLines: ["AddOne firmware 2.1.0-beta.3"] }), release()).kind, "update");
});

test("table matches, data present, no AddOne sign: ask, erase not ticked", () => {
  const result = plan.planFirmware(probe({ bootLines: ["hello from someone else"] }), release());
  assert.equal(result.kind, "install");
  assert.equal(result.askKeepOrErase, true);
  assert.equal(result.erasePreTicked, false);
  assert.equal(result.eraseRequired, false);
});

test("a failed read decides nothing", () => {
  for (const overrides of [{ partitionTable: null }, { storage: null }, { storage: usedStorage().subarray(0, 0x4000) }]) {
    const result = plan.planFirmware(probe(overrides), release());
    assert.equal(result.kind, "probe_incomplete");
    assert.equal(result.retry, "read_again");
    assert.equal(result.eraseOffered, false);
    assert.deepEqual(plan.checkPlanChoice(result, { erase: true }), { ok: false, reason: "probe_incomplete" });
  }
});

test("warnings: identity env not prod, AddOne of unknown version", () => {
  const dev = plan.planFirmware(probe({ info: { firmware_version: "2.0.0", identity_env: "dev" } }), release());
  assert.deepEqual(dev.warnings, ["identity_env_not_prod"]);
  const unknown = plan.planFirmware(probe({ bootLines: ['{"type":"qa_response","id":"1","ok":true}'] }), release());
  assert.equal(unknown.kind, "update");
  assert.deepEqual(unknown.warnings, ["version_unknown"]);
});

test("four parts at 0x1000, 0x8000, 0xE000, 0x10000 with explicit flash settings", () => {
  const shuffled = release();
  shuffled.parts = [...shuffled.parts].reverse();
  const result = plan.planFirmware(probe({ storage: blankStorage() }), shuffled);
  assert.deepEqual(
    result.parts.map((part) => [part.name, part.offset]),
    [
      ["bootloader", 0x1000],
      ["partitions", 0x8000],
      ["boot_app0", 0xe000],
      ["firmware", 0x10000],
    ],
  );
  assert.equal(result.flashMode, "dio");
  assert.equal(result.flashFreq, "40m");
  assert.equal(result.flashSize, "4MB");
});

test("a release that would touch storage or misplace a part is refused", () => {
  const cases = [
    (r) => (r.parts[1].size = 0x1001), // partitions into 0x9000
    (r) => (r.parts[0].size = 0x8000), // bootloader into the table
    (r) => (r.parts[2].offset = 0xd000), // boot_app0 into storage
    (r) => (r.parts[3].offset = 0x9000), // a merged image at storage
    (r) => (r.parts[3].size = 0x1f0001), // past app0
    (r) => r.parts.pop(),
    (r) => r.parts.push({ ...r.parts[0] }),
    (r) => (r.parts[0].sha256 = ""),
    (r) => (r.flashMode = undefined),
    (r) => (r.flashSize = ""),
    (r) => (r.version = "latest"),
  ];
  for (const mutate of cases) {
    const r = release();
    r.parts = r.parts.map((part) => ({ ...part }));
    mutate(r);
    assert.throws(() => plan.planFirmware(probe(), r), plan.InvalidReleaseError, mutate.toString());
  }
});

test("compareFirmwareVersions follows the firmware's rules", () => {
  assert.equal(plan.compareFirmwareVersions("2.0.0", "2.0.0"), 0);
  assert.equal(plan.compareFirmwareVersions("2.0.1", "2.0.0"), 1);
  assert.equal(plan.compareFirmwareVersions("2.0.0", "2.0.0-beta.24"), 1);
  assert.equal(plan.compareFirmwareVersions("2.0.0-beta.9", "2.0.0-beta.24"), -1);
  assert.equal(plan.compareFirmwareVersions("2.0.0-alpha.9", "2.0.0-beta.1"), -1);
  assert.equal(plan.compareFirmwareVersions("10.0.0", "9.9.9"), 1);
  assert.equal(plan.compareFirmwareVersions(" 1.1.0 ", "1.1.0"), 0);
  assert.equal(plan.compareFirmwareVersions("1.1", "1.1.0"), null);
  assert.equal(plan.compareFirmwareVersions(null, "1.1.0"), null);
});

test("a release without a server never updates a board that may belong to an account", () => {
  const old = probe({ bootLines: ["AddOne firmware 1.0.0"] });
  const refused = plan.planFirmware(old, release(), { accounts: false });
  assert.equal(refused.eraseRequired, true);
  assert.equal(refused.erasePreTicked, false);
  assert.deepEqual(refused.warnings, ["may_have_account"]);
  assert.equal(plan.checkPlanChoice(refused, { erase: false }).ok, false);
  assert.equal(plan.planFirmware(old, release()).kind, "update");

  const says = (ready) => probe({ info: { firmware_version: "2.0.0", ready_for_tracking: ready } });
  assert.equal(plan.planFirmware(says(true), release(), { accounts: false }).eraseRequired, true);
  // The same version number: going on is fine, writing over it needs an erase.
  const same = plan.planFirmware(probe({ bootLines: ["AddOne firmware 2.1.0"] }), release(), { accounts: false });
  assert.equal(same.kind, "none");
  assert.deepEqual(plan.checkPlanChoice(same, { erase: false }), { ok: true, writes: false });
  assert.deepEqual(plan.checkPlanChoice(same, { erase: false, reinstall: true }), { ok: false, reason: "erase_required" });
  assert.deepEqual(plan.checkPlanChoice(same, { erase: true, reinstall: true }), { ok: true, writes: true });
  assert.equal(plan.planFirmware(says(false), release(), { accounts: false }).kind, "update");
});

test("changed firmware is never offered an update, also with a lower number; replacing it is a separate choice", () => {
  for (const version of ["2.0.1-mine.1", "2.1.0-mine.1"]) {
    const older = plan.planFirmware(probe({ bootLines: [`AddOne firmware ${version}`] }), release());
    assert.equal(older.kind, "none", version);
    assert.ok(older.warnings.includes("own_firmware"));
    assert.equal(plan.canReplaceOwnFirmware(older), true);
    assert.deepEqual(plan.checkPlanChoice(older, { erase: false }), { ok: true, writes: false });
    assert.deepEqual(plan.checkPlanChoice(older, { erase: false, reinstall: true }), { ok: true, writes: true });
  }
  // A page without accounts: the board may be in one, so only an erase replaces it.
  const alone = plan.planFirmware(probe({ bootLines: ["AddOne firmware 2.0.1-mine.1"] }), release(), { accounts: false });
  assert.equal(alone.kind, "none");
  assert.equal(plan.canReplaceOwnFirmware(alone), false);
  assert.deepEqual(plan.checkPlanChoice(alone, { erase: false, reinstall: true }), { ok: false, reason: "erase_required" });
});

test("changed firmware also stays with empty storage or another layout; another layout is replaced only with an erase", () => {
  const lines = { bootLines: ["AddOne firmware 2.0.1-mine.1"] };
  const empty = plan.planFirmware(probe({ ...lines, storage: blankStorage() }), release());
  assert.equal(empty.kind, "none");
  assert.equal(empty.erasePreTicked, false);
  assert.equal(plan.canReplaceOwnFirmware(empty), true);
  for (const storage of [blankStorage(), usedStorage()]) {
    const other = plan.planFirmware(probe({ ...lines, partitionTable: otherTable(), partitionTableReread: otherTable(), storage }), release());
    assert.equal(other.kind, "none");
    // One bad read of the table decides nothing, here as for every board.
    assert.equal(plan.planFirmware(probe({ ...lines, partitionTable: otherTable(), partitionTableReread: ourTable(), storage }), release()).kind, "probe_incomplete");
    assert.deepEqual(plan.checkPlanChoice(other, { erase: false }), { ok: true, writes: false });
    assert.deepEqual(plan.checkPlanChoice(other, { erase: false, reinstall: true }), { ok: false, reason: "erase_required" });
    assert.deepEqual(plan.checkPlanChoice(other, { erase: true }), { ok: true, writes: true });
  }
  // A failed read still decides nothing.
  assert.equal(plan.planFirmware(probe({ ...lines, storage: null }), release()).kind, "probe_incomplete");
});

test("a newer board goes on also with another layout, once two reads agree", () => {
  const lines = { bootLines: ["AddOne firmware 2.2.0"] };
  const other = plan.planFirmware(probe({ ...lines, partitionTable: otherTable(), partitionTableReread: otherTable() }), release());
  assert.equal(other.kind, "newer");
  assert.deepEqual(plan.checkPlanChoice(other, { erase: false }), { ok: true, writes: false });
  assert.equal(plan.planFirmware(probe({ ...lines, partitionTable: otherTable(), partitionTableReread: ourTable() }), release()).kind, "probe_incomplete");
  // A page without accounts never takes a board that may be in one.
  const alone = plan.planFirmware(probe(lines), release(), { accounts: false });
  assert.equal(alone.kind, "install");
  assert.equal(alone.eraseRequired, true);
});

test("changed firmware with a higher number stays and can join; going back to ours needs an erase", () => {
  const mine = plan.planFirmware(probe({ bootLines: ["AddOne firmware 99.0.1-mine.1"] }), release());
  assert.equal(mine.kind, "none");
  assert.ok(mine.warnings.includes("own_firmware"));
  assert.deepEqual(plan.checkPlanChoice(mine, { erase: false }), { ok: true, writes: false });
  assert.deepEqual(plan.checkPlanChoice(mine, { erase: false, reinstall: true }), { ok: false, reason: "erase_required" });
  assert.deepEqual(plan.checkPlanChoice(mine, { erase: true }), { ok: true, writes: true });
});

test("a Wi-Fi change is ended with one press only on a board that knows it", () => {
  for (const version of ["2.2.1", "2.3.0"]) assert.match(wayOut.wifiChangeWayOut(version), /button once/);
  for (const version of ["2.1.3", "2.2.0", "2.2.0-art.1", null, "?"]) assert.match(wayOut.wifiChangeWayOut(version), /current Wi/);
});
