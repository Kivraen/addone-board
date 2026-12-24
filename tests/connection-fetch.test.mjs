import assert from "node:assert/strict";
import test, { afterEach } from "node:test";

import { createClient } from "@supabase/supabase-js";

import { keepSignInOnServerFaults } from "../lib/auth-fetch.ts";
import { connectionFetch } from "../lib/connection-fetch.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.EXPO_OS;
});

// What Expo's fetch throws: its own prefix, then the system's text in the phone's language.
const expoFailure = (text) => Object.assign(new Error(`fetch failed: ${text}`), { name: "Error" });

test("a lost connection has the standard name in every phone language", async () => {
  for (const text of ["The Internet connection appears to be offline.", "Es besteht anscheinend keine Verbindung zum Internet."]) {
    globalThis.fetch = async () => Promise.reject(expoFailure(text));
    await assert.rejects(connectionFetch("https://a.example"), { name: "TypeError", message: "Network request failed" });
  }
});

test("a request the app stopped itself is an AbortError, not a lost connection", async () => {
  const stop = new AbortController();
  globalThis.fetch = async () => {
    stop.abort();
    throw expoFailure("Fetch request has been canceled");
  };
  await assert.rejects(connectionFetch("https://a.example", { signal: stop.signal }), { name: "AbortError" });
});

test("a connection that breaks halfway through the answer counts as lost", async () => {
  const response = new Response("x");
  response.text = async () => Promise.reject(new Error("The network connection was lost."));
  globalThis.fetch = async () => response;
  await assert.rejects((await connectionFetch("https://a.example")).text(), { message: "Network request failed" });
});

test("an answer that isn't JSON is not a connection problem, and a good answer passes through", async () => {
  globalThis.fetch = async () => new Response("<html>");
  await assert.rejects((await connectionFetch("https://a.example")).json(), SyntaxError);
  globalThis.fetch = async () => Response.json({ ok: 1 }, { status: 201 });
  const response = await connectionFetch("https://a.example");
  assert.equal(response.status, 201);
  assert.deepEqual(await response.clone().json(), { ok: 1 });
  assert.deepEqual(await response.json(), { ok: 1 });
});

test("a browser keeps its own error", async () => {
  process.env.EXPO_OS = "web";
  globalThis.fetch = async () => Promise.reject(new TypeError("Failed to fetch"));
  await assert.rejects(connectionFetch("https://a.example"), { message: "Failed to fetch" });
});

test("supabase-js passes the standard text on, for data and for sign-in", async () => {
  globalThis.fetch = async () => Promise.reject(expoFailure("Could not connect to the server."));
  const client = createClient("https://a.example", "key", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: keepSignInOnServerFaults(connectionFetch) },
  });
  const rpc = await client.rpc("anything").retry(false);
  assert.match(rpc.error.message, /network request failed/i);
  const otp = await client.auth.signInWithOtp({ email: "test@a.example" });
  assert.match(otp.error.message, /network request failed/i);
});
