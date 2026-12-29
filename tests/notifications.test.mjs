// What a phone is told, and what Apple is sent. Nothing leaves this process.
import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { test } from "node:test";

import { applePass, pushToPhone, pushToWidgets } from "../supabase/functions/_shared/apple-push.ts";
import { applePayload, nameList, notificationText, validFor } from "../supabase/functions/_shared/notification-text.ts";

const phones = [{ token: "ab".repeat(32), app: "studio.addone", sandbox: false }];
const people = (...names) => names.map((name, index) => ({ name, day: "2026-12-27", user_id: `person-${index}`, week: "2026-12-21" }));
const SUNDAY = Date.parse("2026-12-27T11:00:00Z");
const claimed = (kind, more) => ({ id: "10000000-0000-4000-8000-000000000001", kind, phones, ...more });

test("names stay short", () => {
  assert.equal(nameList(["Mia"]), "Mia");
  assert.equal(nameList(["Mia", "Noah"]), "Mia and Noah");
  assert.equal(nameList(["Mia", "Noah", "Ines"]), "Mia, Noah and Ines");
  assert.equal(nameList(["Mia", "Noah", "Ines", "Leo", "Sam"]), "Mia, Noah and 3 others");
  assert.equal([...nameList(["👩‍🚀 a very long name that goes on and on"])].length <= 24, true);
});

test("each kind has its words", () => {
  assert.deepEqual(notificationText(claimed("week")), { title: "One light left", body: "One press today completes your week." });
  assert.equal(notificationText(claimed("week", { in_app: true })).body, "One check-in today completes your week.");
  assert.deepEqual(notificationText(claimed("people", { people: people("Mia", "Noah") })), { title: "Mia and Noah completed the week", body: "" });
  assert.deepEqual(notificationText(claimed("cheer", { people: people("Mia", "Noah") })), { title: "Mia and Noah cheered you", body: "" });
  assert.deepEqual(applePayload(claimed("followers", { people: people("Mia") })).aps.alert, { title: "Mia follows you now" });
  assert.equal(notificationText(claimed("followers", { people: people("Mia", "Noah") })).title, "Mia and Noah follow you now");
  assert.equal(notificationText(claimed("checkins", { people: people("Mia", "Noah") })).title, "Mia and Noah checked in today");
  const nudge = claimed("nudge", { people: [{ name: "Mia", message: "Come on, you!" }] });
  assert.deepEqual(notificationText(nudge), { title: "Mia nudged you", body: "Come on, you!" });
  assert.deepEqual(notificationText(claimed("nudge", { people: [...nudge.people, { name: "Noah", message: "Ten minutes!" }] })), { title: "Mia and Noah nudged you", body: "Ten minutes!" });
  assert.equal(notificationText(claimed("nudged", { people: people("Mia") })).title, "Mia did it");
  // A nudge is for today: late at night it's gone by midnight.
  assert.deepEqual([validFor("nudge"), validFor("week"), validFor("cheer")], [7200, 7200, 43200]);
});

test("a message about people who did something offers a cheer, once cheers are on", () => {
  for (const kind of ["people", "checkins"]) {
    const { aps, body } = applePayload(claimed(kind, { people: people("Mia", "Noah") }), true, SUNDAY);
    assert.equal(aps.category, "cheerable", kind);
    assert.deepEqual(body, { cheer: ["person-0", "person-1"], days: Array(2).fill(kind === "people" ? "2026-12-21" : "2026-12-27"), kind }, kind);
    assert.equal(applePayload(claimed(kind, { people: people("Mia") })).aps.category, undefined, kind);
  }
  // The week before is named, and can't be cheered any more.
  const late = people("Mia", "Noah").map((person, index) => ({ ...person, week: index ? "2026-12-14" : "2026-12-21" }));
  assert.deepEqual(applePayload(claimed("people", { people: late }), true, SUNDAY).body.cheer, ["person-0"]);
  assert.equal(applePayload(claimed("people", { people: late.slice(1) }), true, SUNDAY).aps.category, undefined);
  for (const kind of ["cheer", "followers", "restart", "week"]) assert.equal(applePayload(claimed(kind, { people: people("Mia") }), true, SUNDAY).aps.category, undefined, kind);
});

test("only the week makes a sound, no message offers the old cheer, and Apple's 4 KB are enough", () => {
  assert.equal(applePayload(claimed("week")).aps.sound, "default");
  for (const kind of ["restart", "people", "cheer", "followers", "checkins", "nudge", "nudged"]) {
    const { aps, body } = applePayload(claimed(kind, { people: people("Mia") }), true);
    assert.equal(aps.sound, undefined, kind);
    assert.equal(aps["interruption-level"], ["checkins", "nudge", "nudged"].includes(kind) ? "active" : "passive", kind);
    // App 2.3.0 shows its "Cheer" for either of these.
    assert.notEqual(aps.category, "people", kind);
    assert.equal(body.people, undefined, kind);
  }
  const crowd = Array.from({ length: 300 }, () => ({ name: "Ж".repeat(60), user_id: "10000000-0000-4000-8000-000000000001", week: "2026-12-21" }));
  assert.ok(Buffer.byteLength(JSON.stringify(applePayload(claimed("people", { people: crowd }), true, SUNDAY))) <= 4096);
});

test("the pass is signed the way Apple checks it", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pass = await applePass({ key: privateKey.export({ format: "pem", type: "pkcs8" }), keyId: "KEY", teamId: "TEAM" }, 1_800_000_000_000);
  const [head, claims, signature] = pass.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(head, "base64url")), { alg: "ES256", kid: "KEY" });
  assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url")), { iss: "TEAM", iat: 1_800_000_000 });
  assert.ok(verify("sha256", Buffer.from(`${head}.${claims}`), { dsaEncoding: "ieee-p1363", key: publicKey }, Buffer.from(signature, "base64url")));
});

test("the key works however it was pasted", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const file = privateKey.export({ format: "pem", type: "pkcs8" });
  const pasted = {
    "as in the file": file,
    "line breaks of Windows": file.replace(/\n/g, "\r\n"),
    "line breaks lost": file.replace(/\n/g, ""),
    "line breaks as spaces": file.replace(/\n/g, " "),
    "line breaks written out": file.replace(/\n/g, "\\n"),
    "space around it": `\n  ${file}\n\n`,
    "without first and last line": file.replace(/-----[^-]+-----/g, ""),
  };
  for (const [how, key] of Object.entries(pasted)) {
    const [head, claims, signature] = (await applePass({ key, keyId: "KEY", teamId: "TEAM" })).split(".");
    assert.ok(verify("sha256", Buffer.from(`${head}.${claims}`), { dsaEncoding: "ieee-p1363", key: publicKey }, Buffer.from(signature, "base64url")), how);
  }
});

test("a phone without AddOne is dropped, and trouble at Apple is tried once more", async () => {
  const message = { id: "x", kind: "week", payload: {}, seconds: 60 };
  const asked = [];
  const answers = (...list) => async (url, options) => { asked.push([url, options.headers]); const [status, body] = list.shift(); return new Response(body && JSON.stringify(body), { status }); };
  assert.equal((await pushToPhone(phones[0], message, "pass", answers([200]))).result, "sent");
  assert.equal(asked[0][0], `https://api.push.apple.com/3/device/${phones[0].token}`);
  assert.equal(asked[0][1]["apns-topic"], "studio.addone");
  assert.equal((await pushToPhone(phones[0], message, "pass", answers([410, { reason: "Unregistered" }]))).result, "gone");
  assert.equal((await pushToPhone(phones[0], message, "pass", answers([503, {}], [200]))).result, "sent");
  assert.deepEqual(await pushToPhone(phones[0], message, "pass", answers([403, { reason: "InvalidProviderToken" }])), { reason: "InvalidProviderToken", result: "failed" });
});

test("a push to the widgets carries nothing and goes to their own topic", async () => {
  let sent;
  const answer = await pushToWidgets(phones[0], "pass", async (_url, options) => { sent = options; return new Response(null, { status: 200 }); });
  assert.equal(answer.result, "sent");
  assert.equal(sent.headers["apns-topic"], "studio.addone.push-type.widgets");
  assert.equal(sent.headers["apns-push-type"], "widgets");
  assert.equal(sent.body, '{"aps":{"content-changed":true}}');
});
