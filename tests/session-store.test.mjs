import assert from "node:assert/strict";
import test from "node:test";

import { createClient } from "@supabase/supabase-js";

import { keepSignInOnServerFaults } from "../lib/auth-fetch.ts";
import { createSessionStore } from "../lib/session-store.ts";
import { recoverStoredSession } from "../lib/stored-session.ts";

// supabase-js goes on retrying for 30 s after its tests are done. Those waits must not keep this file open.
const setTimer = globalThis.setTimeout;
globalThis.setTimeout = (run, ms, ...args) => {
  const timer = setTimer(run, ms, ...args);
  if (ms >= 1000) timer.unref();
  return timer;
};

const KEY = "sb-test-auth-token";
const wait = async () => undefined;

/** A store whose steps can be broken, as iOS does it: an erase that fails says nothing. */
function makeStore(entries = {}) {
  const store = {
    data: new Map(Object.entries(entries)),
    failGet: 0,
    failRemove: false,
    failSet: false,
    async get(key) {
      if (store.failGet > 0) {
        store.failGet -= 1;
        throw new Error("keychain can't be read");
      }
      return store.data.get(key) ?? null;
    },
    async remove(key) {
      if (!store.failRemove) store.data.delete(key);
    },
    async set(key, value) {
      if (store.failSet) throw new Error("keychain refused the save");
      store.data.set(key, value);
    },
  };
  return store;
}

const phone = (entries = {}) => ({
  fallback: makeStore(entries.fallback),
  previous: makeStore(entries.previous),
  secure: makeStore(entries.secure),
});
const start = (stores, onFault) => createSessionStore({ ...stores, onFault, wait });
const at = (expires_at) => JSON.stringify({ access_token: `a${expires_at}`, expires_at, refresh_token: `r${expires_at}` });

test("a sign-in outlives a restart", async () => {
  const stores = phone();
  await start(stores).set(KEY, at(100));
  assert.equal(await start(stores).get(KEY), at(100));
  assert.equal(stores.fallback.data.has(KEY), false, "no copy in ordinary storage while the keychain works");
});

test("a sign-in saved by an earlier version is kept and moved", async () => {
  const stores = phone({ previous: { [KEY]: at(100) } });
  const store = start(stores);
  assert.equal(await store.get(KEY), at(100));
  await store.set(KEY, at(200));
  assert.equal(stores.previous.data.size, 0);
  assert.equal(await start(stores).get(KEY), at(200));
});

test("when the keychain refuses a save, the new sign-in wins after a restart, not the old one", async () => {
  const faults = [];
  const stores = phone({ previous: { [KEY]: at(50) }, secure: { [KEY]: at(100) } });
  stores.secure.failSet = true;
  stores.previous.failRemove = true;
  await start(stores, (step) => faults.push(step)).set(KEY, at(200));
  assert.equal(await start(stores).get(KEY), at(200));
  assert.ok(faults.includes("save"));
});

test("an old copy in ordinary storage never beats the newer one, and goes at the next save", async () => {
  const stores = phone({ fallback: { [KEY]: at(100) }, previous: { [KEY]: at(200) } });
  const store = start(stores);
  assert.equal(await store.get(KEY), at(200));
  await store.set(KEY, at(300));
  assert.equal(stores.fallback.data.has(KEY), false);
});

test("a keychain that can't be read for a moment is asked again", async () => {
  const stores = phone({ secure: { [KEY]: at(100) } });
  stores.secure.failGet = 2;
  assert.equal(await start(stores).get(KEY), at(100));
});

test("a keychain that can't be read is an error, not a sign-out", async () => {
  const stores = phone({ secure: { [KEY]: at(100) } });
  const store = start(stores);
  stores.secure.failGet = 5;
  await assert.rejects(store.get(KEY));
  assert.equal(await store.get(KEY), at(100));
});

test("an older copy is not used while the newest one can't be read", async () => {
  const stores = phone();
  await start(stores).set(KEY, at(200));
  stores.fallback.data.set(KEY, at(100));
  stores.secure.failGet = 5;
  const store = start(stores);
  await assert.rejects(store.get(KEY));
  assert.equal(await store.get(KEY), at(200));
});

test("with nowhere to save, the person stays signed in until the app closes", async () => {
  const stores = phone();
  stores.secure.failSet = stores.fallback.failSet = true;
  const store = start(stores);
  await store.set(KEY, at(100));
  assert.equal(await store.get(KEY), at(100));
});

test("signing out ends copies that can't be erased, and the next sign-in still works", async () => {
  const stores = phone({ previous: { [KEY]: at(90) }, secure: { [KEY]: at(100) } });
  stores.secure.failRemove = true;
  stores.previous.failRemove = true;
  await start(stores).remove(KEY);
  assert.equal(await start(stores).get(KEY), null);
  stores.secure.failSet = true;
  await start(stores).set(KEY, at(200));
  assert.equal(await start(stores).get(KEY), at(200));
});

test("signing out leaves nothing behind when every store works", async () => {
  const stores = phone({ fallback: { [KEY]: at(80) }, previous: { [KEY]: at(90) }, secure: { [KEY]: at(100) } });
  await start(stores).remove(KEY);
  assert.deepEqual([stores.fallback, stores.previous, stores.secure].map((store) => store.data.size), [0, 0, 0]);
});

test("a read during a save gets the new copy", async () => {
  const stores = phone({ secure: { [KEY]: at(100) } });
  const store = start(stores);
  const [, value] = await Promise.all([store.set(KEY, at(200)), store.get(KEY)]);
  assert.equal(value, at(200));
});

// The whole path with the real client: the server takes each refresh token once.
function makeServer() {
  const user = { app_metadata: {}, aud: "authenticated", created_at: "", id: "test-user", user_metadata: {} };
  let count = 0;
  let live = null;
  const issue = () => {
    count += 1;
    live = `test-refresh-${count}`;
    const now = Math.floor(Date.now() / 1000);
    // Later each time, as on a real clock.
    return { access_token: `test-access-${count}`, expires_at: now + 3600 + count, expires_in: 3600 + count, refresh_token: live, token_type: "bearer", user };
  };
  const refused = [];
  const answer = (status, body) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" }, status });
  return {
    refused,
    async fetch(url, init) {
      if (String(url).includes("/verify")) return answer(200, issue());
      if (String(url).includes("grant_type=refresh_token")) {
        const used = JSON.parse(init.body).refresh_token;
        if (used === live) return answer(200, issue());
        refused.push(used);
        return answer(400, { code: 400, error_code: "refresh_token_already_used", msg: "Invalid Refresh Token: Already Used" });
      }
      return answer(200, {});
    },
  };
}

function openApp(server, store) {
  return createClient("https://test.invalid", "test-key", {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: true,
      storage: { getItem: store.get, removeItem: store.remove, setItem: store.set },
      storageKey: KEY,
    },
    global: { fetch: server.fetch },
  });
}

/** How versions up to 2.0.0 kept it. */
function oldStore({ fallback, previous }) {
  const orElse = (first, second) => async (...args) => first(...args).catch(() => second(...args));
  return {
    get: orElse(previous.get, fallback.get),
    remove: orElse(previous.remove, fallback.remove),
    set: orElse(previous.set, fallback.set),
  };
}

const DEAD = JSON.stringify({ access_token: "test-access-0", expires_at: 1000, expires_in: 3600, refresh_token: "test-refresh-0", token_type: "bearer", user: { id: "test-user" } });

/** Signs in and starts the app again, three times. Answers how often the start still knew the person. */
async function threeSignIns(open, stores, atStart = () => undefined) {
  const server = makeServer();
  let stayed = 0;
  for (let round = 0; round < 3; round += 1) {
    const app = openApp(server, open(stores));
    // By the time someone types a code, the start is long over.
    await app.auth.initialize();
    const { error } = await app.auth.verifyOtp({ email: "test@test.invalid", token: "123456", type: "email" });
    assert.equal(error, null);
    // What the client still reads after a sign-in belongs to this run.
    await new Promise((resolve) => setTimeout(resolve, 50));
    atStart(stores);
    const restarted = openApp(server, open(stores));
    await restarted.auth.getSession();
    // A refused start removes the sign-in a moment later.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const { data } = await restarted.auth.getSession();
    if (data.session) stayed += 1;
  }
  return { refused: server.refused, stayed };
}

// Seen on the live server, 2026-12-23: after each sign-in the next start sent the same token,
// from a sign-in that had ended ten days before.
const phoneWithDeadCopy = () => phone({ fallback: { [KEY]: DEAD } });
const keychainLateAtStart = ({ previous, secure }) => {
  previous.failGet = secure.failGet = 5;
};

test("2.0.0: a dead copy and a keychain that is late at the start end every sign-in", async () => {
  const { refused, stayed } = await threeSignIns(oldStore, phoneWithDeadCopy(), keychainLateAtStart);
  assert.equal(stayed, 0);
  assert.deepEqual([...new Set(refused)], ["test-refresh-0"]);
});

test("now: on the same phone every sign-in stays", async () => {
  const { refused, stayed } = await threeSignIns((stores) => start(stores), phoneWithDeadCopy(), keychainLateAtStart);
  assert.equal(stayed, 3);
  assert.deepEqual(refused, [], "the dead copy is never sent");
});

/** Signs in, then locks the phone while the app still runs: iOS then refuses to read the entry. */
async function lockWhileRunning(open) {
  const server = makeServer();
  const stores = phoneWithDeadCopy();
  const app = openApp(server, open(stores));
  await app.auth.initialize();
  await app.auth.verifyOtp({ email: "test@test.invalid", token: "123456", type: "email" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  server.refused.length = 0;

  stores.previous.failGet = stores.secure.failGet = 3;
  // What the client does by itself every 30 seconds.
  await app.auth._autoRefreshTokenTick();
  await new Promise((resolve) => setTimeout(resolve, 50));

  stores.previous.failGet = stores.secure.failGet = 0;
  const { data } = await app.auth.getSession();
  return { refused: server.refused, session: data.session };
}

test("2.0.0: with a dead copy, locking the phone is enough to be signed out", async () => {
  const { refused, session } = await lockWhileRunning(oldStore);
  assert.ok(refused.length > 0);
  assert.equal(session, null);
});

test("now: locking the phone changes nothing", async () => {
  const { refused, session } = await lockWhileRunning((stores) => start(stores));
  assert.deepEqual(refused, []);
  assert.equal(session?.refresh_token, "test-refresh-1");
});

test("2.0.0: a refresh that finishes while the phone is locked leaves such a copy behind", async () => {
  const stores = phone({ previous: { [KEY]: at(100) } });
  stores.previous.failSet = true;
  await oldStore(stores).set(KEY, at(200));
  stores.previous.failSet = false;
  await oldStore(stores).set(KEY, at(300));
  await oldStore(stores).remove(KEY);
  assert.equal(stores.fallback.data.get(KEY), at(200));
});

test("now: every sign-in stays when an old keychain entry can't be changed or erased", async () => {
  const stores = phone({ previous: { [KEY]: DEAD }, secure: { [KEY]: DEAD } });
  for (const store of [stores.previous, stores.secure]) store.failSet = store.failRemove = true;
  assert.equal((await threeSignIns((all) => start(all), stores)).stayed, 3);
});

test("when the keychain can never be read, a new sign-in still outlives a restart", async () => {
  const stores = phoneWithDeadCopy();
  stores.previous.failGet = stores.secure.failGet = Infinity;
  await assert.rejects(start(stores).get(KEY), "the dead copy is not used instead");
  await start(stores).set(KEY, at(200));
  assert.equal(await start(stores).get(KEY), at(200));
});

test("first start after the update: the old copy doesn't win while the keychain is late", async () => {
  const stores = phone({ fallback: { [KEY]: at(100) }, previous: { [KEY]: at(200) } });
  stores.previous.failGet = 5;
  const store = start(stores);
  await assert.rejects(store.get(KEY));
  assert.equal(await store.get(KEY), at(200));
});

test("first start after the update: someone who signed out stays signed out", async () => {
  assert.equal(await start(phone({ fallback: { [KEY]: at(100) } })).get(KEY), null);
});

test("a sign-out holds when the keychain can neither be read nor erased", async () => {
  const stores = phone();
  await start(stores).set(KEY, at(100));
  stores.secure.failGet = Infinity;
  stores.secure.failRemove = true;
  await start(stores).remove(KEY);
  stores.secure.failGet = 0;
  assert.equal(await start(stores).get(KEY), null);
});

test("a sign-out holds for an older version's entry that this run had read, and can't be erased", async () => {
  const stores = phone({ previous: { [KEY]: at(100) } });
  const store = start(stores);
  assert.equal(await store.get(KEY), at(100));
  stores.previous.failGet = Infinity;
  stores.previous.failRemove = true;
  await store.remove(KEY);
  stores.previous.failGet = 0;
  assert.equal(await start(stores).get(KEY), null);
});

/** Ordinary storage whose notes can't be read for a while. The copies in it still can. */
function hideNotes(store, note) {
  const { get } = store;
  store.get = async (key) => {
    if (key === `${KEY}.${note}`) throw new Error("note can't be read");
    return get(key);
  };
  return () => (store.get = get);
}

test("an ended sign-in doesn't come back while the note about it can't be read", async () => {
  const stores = phone();
  stores.secure.failRemove = true;
  await start(stores).set(KEY, at(100));
  await start(stores).remove(KEY);
  const show = hideNotes(stores.fallback, "ended");
  const store = start(stores);
  await assert.rejects(store.get(KEY));
  show();
  assert.equal(await store.get(KEY), null);
});

test("a copy in ordinary storage is not given up while its note can't be read", async () => {
  const stores = phone();
  stores.secure.failSet = true;
  await start(stores).set(KEY, at(100));
  const show = hideNotes(stores.fallback, "saved");
  const store = start(stores);
  await assert.rejects(store.get(KEY));
  show();
  assert.equal(await store.get(KEY), at(100));
});

const JSON_TYPE = { "content-type": "application/json" };
const page = (status) => () => new Response("<html>Blocked</html>", { headers: { "content-type": "text/html" }, status });
const coded = (status, body) => () => new Response(JSON.stringify(body), { headers: JSON_TYPE, status });

/** Starts with an expired sign-in while the server answers the first refreshes with `fault`. */
async function startWith(fault, wrap) {
  const stores = phone({ secure: { [KEY]: DEAD } });
  const app = openApp({ fetch: wrap(async () => fault()) }, start(stores));
  // The client tries for up to 30 seconds; what counts is whether the sign-in is still kept.
  await Promise.race([app.auth.getSession(), new Promise((resolve) => setTimeout(resolve, 300))]);
  return stores.secure.data.has(KEY);
}

const FAULTS = {
  "403 with a web page": page(403),
  "429": coded(429, { code: 429, error_code: "over_request_rate_limit", msg: "Too many" }),
  "500": coded(500, { code: 500, error_code: "unexpected_failure", msg: "Database error" }),
  "522 from Cloudflare": page(522),
};

for (const [name, fault] of Object.entries(FAULTS)) {
  test(`a server fault keeps the sign-in: ${name}`, async () => {
    // Since 2.121 supabase-js keeps it after any 5xx by itself, but not after these.
    if (!name.startsWith("5")) assert.equal(await startWith(fault, (send) => send), false, "supabase-js alone erases it");
    assert.equal(await startWith(fault, keepSignInOnServerFaults), true);
  });
}

test("a real refusal still ends the sign-in", async () => {
  const refusal = coded(400, { code: 400, error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" });
  assert.equal(await startWith(refusal, keepSignInOnServerFaults), false);
});

test("a server fault whose answer never ends doesn't hold up the renewal", async () => {
  const endless = new Response(new ReadableStream({}), { headers: JSON_TYPE, status: 500 });
  const answer = keepSignInOnServerFaults(async () => endless)("https://test.invalid/auth/v1/token?grant_type=refresh_token");
  const late = new Promise((resolve) => setTimeout(() => resolve(null), 500));
  assert.equal((await Promise.race([answer, late]))?.status, 503);
});

for (const canErase of [true, false]) {
  test(`an earlier version's copy is not trusted after two failed saves, ${canErase ? "erased" : "not erasable"}`, async () => {
    const stores = phone({ fallback: { [KEY]: at(100) } });
    stores.secure.failSet = true;
    stores.fallback.failRemove = !canErase;
    const { set } = stores.fallback;
    // The small note fits, the copy doesn't.
    stores.fallback.set = async (key, value) => {
      if (key === KEY) throw new Error("no space");
      return set(key, value);
    };
    const store = start(stores);
    await store.set(KEY, at(200));
    assert.equal(await store.get(KEY), at(200), "still signed in for this run");
    assert.equal(await start(stores).get(KEY), null);
  });
}

test("only refresh answers are changed", async () => {
  const send = keepSignInOnServerFaults(async () => coded(500, {})());
  assert.equal((await send("https://test.invalid/rest/v1/devices")).status, 500);
  assert.equal((await send("https://test.invalid/auth/v1/token?grant_type=refresh_token")).status, 503);
});

function recovery(reads, stopAfter = Infinity) {
  const seen = { pauses: 0, unreadable: 0 };
  const result = recoverStoredSession({
    onUnreadable: () => (seen.unreadable += 1),
    pause: async () => void (seen.pauses += 1),
    read: async () => {
      const next = reads.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    stillWaiting: () => seen.pauses < stopAfter,
  });
  return result.then((found) => ({ found, ...seen }));
}

test("a start before the keychain can be read finds the sign-in as soon as it can", async () => {
  const locked = () => new Error("locked");
  const { found, unreadable } = await recovery([locked(), locked(), locked(), "session"]);
  assert.deepEqual(found, { session: "session" });
  assert.equal(unreadable, 1, "the sign-in page is asked for once, not at every try");
});

test("nothing stored is an answer, not a reason to wait", async () => {
  assert.deepEqual(await recovery([null]), { found: { session: null }, pauses: 0, unreadable: 0 });
});

test("a new sign-in ends the wait, and the older one can't replace it", async () => {
  const { found } = await recovery([new Error("locked"), "older"], 1);
  assert.equal(found, null);
});
