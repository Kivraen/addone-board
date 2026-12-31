import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createKeptFriends, KEPT_FRIENDS_MS } from "../lib/kept-friends.ts";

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
const NOW = Date.UTC(2026, 11, 30, 12);
const friends = (...ids) => ({ boards: ids.map((boardId) => ({ boardId })), choice: { answered: true, boards: 1, needsName: false, shown: true }, me: { available: true } });

test("friends come back for the same account only", async () => {
  const kept = createKeptFriends(memory());
  await kept.keep("me", friends("a"), NOW);
  assert.deepEqual((await kept.read("me", NOW)).boards, [{ boardId: "a" }]);
  assert.equal(await kept.read("someone-else", NOW), null);
});

test("an old copy is not shown", async () => {
  const kept = createKeptFriends(memory());
  await kept.keep("me", friends("a"), NOW);
  assert.ok(await kept.read("me", NOW + KEPT_FRIENDS_MS - 1));
  assert.equal(await kept.read("me", NOW + KEPT_FRIENDS_MS), null);
});

test("whoever is gone from the newest answer is gone from the copy", async () => {
  const kept = createKeptFriends(memory());
  await kept.keep("me", friends("a", "b"), NOW);
  await kept.keep("me", friends("b"), NOW + 1);
  assert.deepEqual((await kept.read("me", NOW)).boards, [{ boardId: "b" }]);
});

test("the same answer again is written once an hour, for its age", async () => {
  const storage = memory();
  const kept = createKeptFriends(storage);
  await kept.keep("me", friends("a"), NOW);
  await kept.keep("me", friends("a"), NOW + 60_000);
  assert.equal(storage.writes.length, 1);
  await kept.keep("me", friends("a"), NOW + 3_600_000);
  assert.equal(storage.writes.length, 2);
});

test("a removal wins over a write that is still under way", async () => {
  const storage = memory();
  const kept = createKeptFriends(storage);
  const write = kept.keep("me", friends("a"), NOW);
  await Promise.all([write, kept.forget()]);
  assert.equal(storage.values.size, 0);
  // And after it the same friends are written again.
  await kept.keep("me", friends("a"), NOW);
  assert.equal(storage.values.size, 1);
});

test("a broken or older copy is ignored", async () => {
  for (const text of ["{", "null", JSON.stringify({ at: NOW, friends: friends("a"), userId: "me", version: 0 }), JSON.stringify({ at: NOW, friends: {}, userId: "me", version: 1 })]) {
    const storage = memory();
    storage.values.set("addone-kept-friends", text);
    assert.equal(await createKeptFriends(storage).read("me", NOW), null);
  }
});

test("it leaves with the sign-in, with another account and once the question is open", async () => {
  const [auth, hook, button] = await Promise.all(["providers/auth-provider.tsx", "hooks/use-kept-friends.ts", "components/nudges/friend-button.tsx"].map((file) => readFile(file, "utf8")));
  assert.match(auth, /Promise\.all\(\[keptBoards\.forget\(\), keptFriends\.forget\(\)\]\)/);
  assert.match(auth, /previousSession && !sameSignedInUser\) \{[^}]*keptFriends\.forget\(\)/);
  assert.match(hook, /if \(isShut\) void keptFriends\.forget\(\)/);
  // Nothing to cheer or nudge before the first answer.
  assert.match(button, /!isOld && \(nudge \|\| cheers\.available\)/);
});

test("the kept friends know how many boards I have", async () => {
  // Through the People question they ask for that number, and the provider that gives it can't read it itself.
  const source = await readFile(new URL("../providers/cloud-realtime-provider.tsx", import.meta.url), "utf8");
  const [inside] = source.match(/<MyBoardsContext value[^]*<\/MyBoardsContext>/) ?? [""];
  assert.match(inside, /<KeptFriends \/>[^]*\{children\}/);
  const provider = source.slice(source.indexOf("export function CloudRealtimeProvider"));
  assert.doesNotMatch(provider, /\buse(KeptFriends|PeopleGate|BoardChoice|MyBoards)\(/);
});
