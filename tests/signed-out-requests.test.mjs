import assert from "node:assert/strict";
import test from "node:test";

import { createClient } from "@supabase/supabase-js";

import { keepSignInOnServerFaults, neverWithoutSignIn } from "../lib/auth-fetch.ts";

// supabase-js spends about 25 s on tries to renew a sign-in. The waits are shortened, the tries stay.
const setTimer = globalThis.setTimeout;
globalThis.setTimeout = (run, ms, ...args) => setTimer(run, ms / 100, ...args);

const URL_BASE = "https://test.supabase.co";
const PUBLIC_KEY = "test-public-key";
const KEY = "sb-test-auth-token";
const token = (name) => `${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify({ name })).toString("base64url")}.x`;
const session = (name, secondsLeft) => ({
  access_token: token(name),
  expires_at: Math.floor(Date.now() / 1000) + secondsLeft,
  expires_in: secondsLeft,
  refresh_token: `r-${name}`,
  token_type: "bearer",
  user: { id: "u1" },
});

/** A phone with a stored sign-in and a server that writes down how each data request arrived. */
function phone({ stored, onRenew }) {
  const data = new Map(stored ? [[KEY, JSON.stringify(stored)]] : []);
  const arrived = [];
  const storage = {
    getItem: async (key) => data.get(key) ?? null,
    removeItem: async (key) => void data.delete(key),
    setItem: async (key, value) => void data.set(key, value),
  };
  const server = async (input, init) => {
    if (String(input).includes("/auth/v1/token")) return onRenew(data);
    arrived.push(new Headers(init?.headers).get("authorization"));
    return Response.json([]);
  };
  const client = createClient(URL_BASE, PUBLIC_KEY, {
    auth: { autoRefreshToken: false, detectSessionInUrl: false, persistSession: true, storage, storageKey: KEY },
    db: { retry: false },
    global: {
      fetch: neverWithoutSignIn(keepSignInOnServerFaults(server), { hasStoredSignIn: async () => data.has(KEY), publicKey: PUBLIC_KEY }),
    },
  });
  return { arrived, client, data };
}

test("a renewed sign-in that the library throws away doesn't send requests without it", async () => {
  const { arrived, client, data } = phone({
    stored: session("old", -10),
    // Something else on the phone saves another sign-in while the server answers.
    onRenew: (kept) => {
      kept.set(KEY, JSON.stringify(session("other", -5)));
      return Response.json(session("new", 3600));
    },
  });
  const { error } = await client.from("devices").select("*");
  assert.match(error.message, /Network request failed/);
  assert.deepEqual(arrived, []);
  assert.ok(data.has(KEY), "still signed in");
});

test("while the server can't renew the sign-in, requests wait for it", async () => {
  const { arrived, client } = phone({ stored: session("old", -10), onRenew: () => { throw new TypeError("Network request failed"); } });
  const { error } = await client.rpc("list_devices");
  assert.match(error.message, /Network request failed/);
  assert.deepEqual(arrived, []);
});

test("with a good sign-in every request carries it", async () => {
  const { arrived, client } = phone({ stored: session("good", 3600) });
  assert.equal((await client.from("devices").select("*")).error, null);
  assert.deepEqual(arrived, [`Bearer ${token("good")}`]);
});

test("someone who isn't signed in can still read what is public", async () => {
  const { arrived, client } = phone({});
  assert.equal((await client.from("app_release_gates").select("*")).error, null);
  assert.equal(arrived.length, 1);
});

test("a sign-in the phone can't read counts as stored, and the version check always goes out", async () => {
  const sent = [];
  const send = neverWithoutSignIn(async (input) => { sent.push(input); return Response.json([]); }, {
    hasStoredSignIn: async () => { throw new Error("keychain can't be read"); },
    publicKey: PUBLIC_KEY,
  });
  const headers = { Authorization: `Bearer ${PUBLIC_KEY}` };
  await assert.rejects(send(`${URL_BASE}/rest/v1/devices`, { headers }), /Network request failed/);
  await send(`${URL_BASE}/rest/v1/app_release_gates?select=min_version`, { headers });
  assert.equal(sent.length, 1);
});
