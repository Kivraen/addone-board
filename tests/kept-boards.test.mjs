import assert from "node:assert/strict";
import test from "node:test";

import { createKeptBoards } from "../lib/kept-boards.ts";

function memory() {
  const values = new Map();
  const writes = [];
  return {
    values,
    writes,
    getItem: async (key) => values.get(key) ?? null,
    removeItem: async (key) => void values.delete(key),
    setItem: async (key, value) => {
      writes.push(value);
      values.set(key, value);
    },
  };
}

function rows(device = {}, more = {}) {
  return {
    claimedSessions: [],
    currentUserName: "Test",
    memberships: [{ device: { account_removal_state: "active", device_auth_token_hash: "secret", id: "d1", last_seen_at: "a", recovery_state: "ready", ...device }, device_id: "d1" }],
    metrics: [],
    snapshots: [{ device_id: "d1", revision: 3 }],
    ...more,
  };
}

test("the boards come back for the same person only", async () => {
  const kept = createKeptBoards(memory());
  await kept.keep("me", rows());
  assert.equal((await kept.read("me")).snapshots[0].revision, 3);
  assert.equal(await kept.read("someone-else"), null);
});

test("the board's token never reaches the storage", async () => {
  const storage = memory();
  await createKeptBoards(storage).keep("me", rows());
  assert.ok(!storage.writes[0].includes("secret"));
});

test("a heartbeat alone writes nothing, a change does", async () => {
  const storage = memory();
  const kept = createKeptBoards(storage);
  await kept.keep("me", rows());
  await kept.keep("me", rows({ last_seen_at: "b" }));
  assert.equal(storage.writes.length, 1);
  await kept.keep("me", rows({}, { snapshots: [{ device_id: "d1", revision: 4 }] }));
  assert.equal(storage.writes.length, 2);
});

test("a board in setup, recovery or removal isn't kept, and the older copy goes", async () => {
  for (const special of [
    rows({ recovery_state: "needs_recovery" }),
    rows({ account_removal_state: "pending_device_reset" }),
    rows({}, { claimedSessions: [{ device_id: "d1", finalized_at: null }, { device_id: "d1", finalized_at: "x" }] }),
    rows({}, { memberships: [] }),
  ]) {
    const kept = createKeptBoards(memory());
    await kept.keep("me", rows());
    await kept.keep("me", special);
    assert.equal(await kept.read("me"), null);
  }
});

test("signing out wins over a write that has only just begun", async () => {
  const kept = createKeptBoards(memory());
  void kept.keep("me", rows());
  await kept.forget();
  assert.equal(await kept.read("me"), null);
});

test("something unreadable or from another shape counts as nothing", async () => {
  const storage = memory();
  const kept = createKeptBoards(storage);
  for (const text of ["{", "null", JSON.stringify({ rows: rows(), userId: "me", version: 0 }), JSON.stringify({ rows: {}, userId: "me", version: 1 })]) {
    storage.values.set("addone-kept-boards", text);
    assert.equal(await kept.read("me"), null);
  }
});
