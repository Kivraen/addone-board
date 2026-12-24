// The setup page served by the web app uses the app's sign-in (web/setup/src/supabase-lite.ts):
// the same storage key, format, lock and channel as the app's client, supabase-js.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";

import { createClient } from "@supabase/supabase-js";

import { buildPage } from "../web/setup/build.mjs";
import { loadWebSetupModules } from "./setup-web-loader.mjs";

const URL_ = "https://project.supabase.co";
let m;
before(async () => {
  m = await loadWebSetupModules();
});
after(() => m.cleanup());

const token = (email) => `h.${Buffer.from(JSON.stringify({ email, exp: 9999999999 })).toString("base64url")}.s`;
const stored = (n, email = "ana@example.com", expiresIn = 3600) => ({
  access_token: token(email),
  expires_at: Math.floor(Date.now() / 1000) + expiresIn,
  expires_in: expiresIn,
  refresh_token: `test-refresh-${n}`,
  token_type: "bearer",
  user: { email, id: email },
});

// One browser: tabs share the storage and the lock; a tab hears only about the others' changes.
function browser(initial) {
  const values = new Map(initial ? [["sb-project-auth-token", JSON.stringify(initial)]] : []);
  const listeners = new Map();
  const announced = [];
  const locks = [];
  let queue = Promise.resolve();
  const host = (tab) => ({
    announce: (key, message) => announced.push({ key, ...message }),
    exclusive(name, task) {
      locks.push(name);
      const run = queue.then(task);
      queue = run.catch(() => undefined);
      return run;
    },
    onStorage: (cb) => listeners.set(tab, cb),
    storage: {
      getItem: (key) => values.get(key) ?? null,
      removeItem: (key) => (values.delete(key), tell(tab, key)),
      setItem: (key, value) => (values.set(key, value), tell(tab, key)),
    },
  });
  const tell = (from, key) => {
    for (const [tab, cb] of listeners) if (tab !== from) cb(key);
  };
  return { announced, host, locks, read: () => JSON.parse(values.get("sb-project-auth-token") ?? "null"), values };
}

function page(b, tab, fetch) {
  const changes = [];
  const auth = m.supabase.createSupabaseLite({ anonKey: "k", fetch, store: m.supabase.appSignInStore(b.host(tab), URL_), url: URL_ });
  auth.onAuthChange((change) => changes.push(change));
  return { auth, changes };
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

test("a person signed in to the app is signed in on the setup page", async () => {
  const b = browser(stored(1));
  const seen = [];
  const { auth } = page(b, "setup", async (_url, init) => (seen.push(init.headers.Authorization), json([])));
  assert.equal(auth.isSignedIn(), true);
  assert.equal(auth.email(), "ana@example.com");
  await auth.select("devices", {});
  assert.deepEqual(seen, [`Bearer ${stored(1).access_token}`]);
});

test("the app's own client reads what the setup page stores", async () => {
  const b = browser();
  const { auth } = page(b, "setup", async () => json(stored(1)));
  await auth.verifyCode("ana@example.com", "123456");
  const app = createClient(URL_, "k", { auth: { autoRefreshToken: false, persistSession: true, storage: b.host("app").storage } });
  const { data } = await app.auth.getSession();
  assert.equal(data.session.refresh_token, "test-refresh-1");
  assert.equal(data.session.user.email, "ana@example.com");
  assert.equal(b.announced[0].key, app.auth.storageKey);
  assert.equal(b.announced[0].event, "SIGNED_IN");
});

test("two tabs renewing at once spend the refresh token once, under the app client's lock", async () => {
  const b = browser(stored(1, undefined, 5));
  const spent = [];
  const fetch = async (url, init) => {
    if (!url.includes("grant_type=refresh_token")) return json([]);
    const used = JSON.parse(init.body).refresh_token;
    if (spent.includes(used)) return json({ error_code: "refresh_token_already_used" }, 400);
    spent.push(used);
    return json(stored(spent.length + 1));
  };
  const one = page(b, "one", fetch);
  const two = page(b, "two", fetch);
  await Promise.all([one.auth.select("devices", {}), two.auth.select("devices", {})]);
  assert.deepEqual(spent, ["test-refresh-1"]);
  assert.deepEqual([one.changes, two.changes], [[], []]);
  assert.equal(b.read().refresh_token, "test-refresh-2");
  assert.equal(b.read().user.email, "ana@example.com");
  assert.ok(b.locks.every((name) => name === "lock:sb-project-auth-token"));
});

test("signing out in the app signs the setup page out, and the other way round", async () => {
  const b = browser(stored(1));
  const { auth, changes } = page(b, "setup", async () => json({}));
  const app = b.host("app").storage;
  app.removeItem("sb-project-auth-token");
  assert.equal(auth.isSignedIn(), false);
  assert.deepEqual(changes, ["signed_out"]);

  app.setItem("sb-project-auth-token", JSON.stringify(stored(2)));
  await auth.signOut();
  assert.equal(b.read(), null);
  assert.equal(b.announced.at(-1).event, "SIGNED_OUT");
});

test("another account in the app is a sign-out first, then a sign-in; a renewal is neither", () => {
  const b = browser(stored(1));
  const { auth, changes } = page(b, "setup", async () => json({}));
  const app = b.host("app").storage;
  app.setItem("sb-project-auth-token", JSON.stringify(stored(2)));
  assert.deepEqual(changes, []);
  app.setItem("sb-project-auth-token", JSON.stringify(stored(3, "ben@example.com")));
  assert.deepEqual(changes, ["signed_out", "signed_in"]);
  assert.equal(auth.email(), "ben@example.com");
});

test("only the app's copy shares the sign-in; the public copy's config is as before", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "addone-setup-"));
  try {
    const config = async (options) => {
      buildPage(path.join(dir, "out"), options);
      return JSON.parse(await readFile(path.join(dir, "out/config.json"), "utf8"));
    };
    assert.deepEqual(Object.keys(await config()).sort(), ["supabaseAnonKey", "supabaseUrl"]);
    assert.equal((await config({ appSignIn: true })).appSignIn, true);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
  const main = await readFile(new URL("../web/setup/src/main.ts", import.meta.url), "utf8");
  assert.match(main, /store: signInStore\(config\.appSignIn === true,/);
  assert.match(main, /return appSignIn\s*\? appSignInStore\([^\n]*\n\s*: storageStore\(window\.sessionStorage,/);
});

// Asks as `one`, and lets something happen in the app while the renewal is on its way.
function renewalWith(meanwhile, answer) {
  const b = browser(stored(1, undefined, 5));
  const app = b.host("app").storage;
  const sent = [];
  const one = page(b, "one", async (url, init) => {
    if (!url.includes("grant_type=refresh_token")) return sent.push(init.headers.Authorization), json([]);
    meanwhile(b, app);
    return answer();
  });
  return { b, one, sent };
}
const KEY = "sb-project-auth-token";

test("a sign-out in the app during a renewal stays a sign-out, also when its event comes late", async () => {
  // Straight into the storage: no event yet.
  const { b, one, sent } = renewalWith((shared) => shared.values.delete(KEY), () => json(stored(2)));
  await assert.rejects(one.auth.select("devices", {}), { status: 401 });
  assert.equal(b.read(), null);
  assert.equal(one.auth.isSignedIn(), false);
  assert.deepEqual(one.changes, ["signed_out"]);
  assert.deepEqual(sent, [], "nothing is asked as nobody");
});

test("a refusal of the old sign-in doesn't matter when the app already renewed it, with or without its event", async () => {
  const refusal = () => json({ error_code: "refresh_token_already_used" }, 400);
  for (const renew of [
    (_b, app) => app.setItem(KEY, JSON.stringify(stored(2))),
    (b) => b.values.set(KEY, JSON.stringify(stored(2))),
  ]) {
    const { b, one, sent } = renewalWith(renew, refusal);
    await one.auth.select("devices", {});
    assert.equal(sent.length, 1);
    assert.equal(b.read().refresh_token, "test-refresh-2");
    assert.deepEqual(one.changes, []);
  }
});
