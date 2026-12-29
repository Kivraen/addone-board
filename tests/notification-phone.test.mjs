import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

// lib/notifications.ios.ts with a pretend phone and a pretend server.
const phone = (globalThis.__phone = {});
const dir = await mkdtemp(path.join(os.tmpdir(), "addone-phone-"));
const { outputText } = ts.transpileModule(await readFile(path.resolve("lib/notifications.ios.ts"), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
});
await writeFile(
  path.join(dir, "phone.mjs"),
  `const { AsyncStorage, Application, Notifications, failures, forgetWidgetKey, getCalendars, getSupabaseClient } = globalThis.__phone.modules;\n${outputText.replace(/^import .*$/gm, "")}`,
);
test.after(() => rm(dir, { force: true, recursive: true }));

const never = () => new Promise(() => undefined);
let starts = 0;

/** The app after a new start, with what the phone still has stored. */
async function start(stored = new Map(), changes = {}) {
  const calls = [];
  const noted = [];
  phone.modules = {
    Application: { applicationId: "app", getIosPushNotificationServiceEnvironmentAsync: async () => "production" },
    AsyncStorage: {
      getItem: async (key) => stored.get(key) ?? null,
      removeItem: async (key) => void stored.delete(key),
      setItem: async (key, value) => void stored.set(key, value),
    },
    Notifications: {
      clearLastNotificationResponse: () => void calls.push("clear"),
      dismissAllNotificationsAsync: async () => void calls.push("dismiss"),
      getDevicePushTokenAsync: async () => ({ data: "abc" }),
      setNotificationCategoryAsync: async () => undefined,
      unregisterForNotificationsAsync: async () => void calls.push("unregister"),
      ...changes.notifications,
    },
    failures: { note: (error) => noted.push(error) },
    forgetWidgetKey: async () => void stored.delete("addone.widgets.key"),
    getCalendars: () => [{ timeZone: "UTC" }],
    getSupabaseClient: () => ({
      rpc: changes.rpc ?? (async (name, { p_token }) => {
        calls.push(`${name}:${p_token}`);
        return { error: null };
      }),
    }),
  };
  starts += 1;
  const app = await import(`${pathToFileURL(path.join(dir, "phone.mjs")).href}?${starts}`);
  return { ...app, calls, noted, stored };
}

test("a sign-out takes this phone off the server, also after a new start", async () => {
  const first = await start();
  await first.registerThisPhone();
  const later = await start(first.stored);
  await later.forgetThisPhone();
  assert.ok(later.calls.includes("forget_notification_phone:abc"));
  for (const call of ["clear", "unregister", "dismiss"]) assert.ok(later.calls.includes(call), call);
  assert.equal(later.stored.size, 0);
});

test("a sign-out waits at most 2.5 seconds, whatever hangs or fails", async () => {
  for (const changes of [
    { rpc: never },
    { notifications: { unregisterForNotificationsAsync: never } },
    { notifications: { clearLastNotificationResponse: () => { throw new Error("no"); } } },
    { rpc: async () => ({ error: { message: "offline" } }) },
  ]) {
    const app = await start(new Map([["addone.notifications.token", "abc"]]), changes);
    const began = Date.now();
    await app.forgetThisPhone();
    assert.ok(Date.now() - began < 3_500);
  }
});

test("a registration that is still on its way doesn't outlive the sign-out", async () => {
  let give;
  const early = await start(new Map(), { notifications: { getDevicePushTokenAsync: () => new Promise((resolve) => (give = resolve)) } });
  const registering = early.registerThisPhone();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const leaving = early.forgetThisPhone();
  give({ data: "abc" });
  await Promise.all([registering, leaving]);
  assert.ok(!early.calls.includes("register_notification_phone:abc"));

  // Already sent: it is taken back after it arrived.
  const order = [];
  let arrive;
  const late = await start(new Map(), {
    rpc: (name) => {
      order.push(name);
      return name === "register_notification_phone" ? new Promise((resolve) => (arrive = () => resolve({ error: null }))) : Promise.resolve({ error: null });
    },
  });
  const sending = late.registerThisPhone();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const out = late.forgetThisPhone();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(order, ["register_notification_phone"]);
  arrive();
  await Promise.all([sending, out]);
  assert.deepEqual(order, ["register_notification_phone", "forget_notification_phone"]);
});
