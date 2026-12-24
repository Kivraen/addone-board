import assert from "node:assert/strict";
import { test } from "node:test";

import { checkIn, probeAll } from "../supabase/functions/_shared/status-probes.ts";

const page = (body, status = 200) => new Response(body, { status });
const tools = (over) => ({ connect: async () => {}, fetch: async () => page("<title>AddOne</title>"), pause: async () => {}, ...over });

test("a page that answers and an open port are fine", async () => {
  const connected = [];
  const result = await probeAll(["Website=https://a.test/x?y=1", "Boards=tcp://b.test:8883"], tools({ connect: async (...to) => void connected.push(to) }));
  assert.deepEqual(result, [{ name: "Website", ok: true }, { name: "Boards", ok: true }]);
  assert.deepEqual(connected, [["b.test", 8883]]);
});

test("one failed try is no outage, three are", async () => {
  let calls = 0;
  const shaky = tools({ fetch: async () => (++calls < 3 ? page("", 502) : page("AddOne")) });
  assert.deepEqual(await probeAll(["Website=https://a.test/"], shaky), [{ name: "Website", ok: true }]);
  assert.deepEqual(await probeAll(["Website=https://a.test/"], tools({ fetch: async () => page("", 502) })), [{ name: "Website", ok: false, why: "answered 502" }]);
  assert.deepEqual(await probeAll(["Website=https://a.test/"], tools({ fetch: async () => page("Parked domain") })), [{ name: "Website", ok: false, why: "answered with another page" }]);
  assert.equal((await probeAll(["nonsense"], tools({})))[0].ok, false);
});

test("Sentry hears of the run, and its own outage breaks nothing", async () => {
  let sent;
  assert.equal(await checkIn("https://s.test/", "ok", { fetch: async (url, init) => ((sent = JSON.parse(init.body)), page("", 202)) }), "told");
  assert.equal(sent.status, "ok");
  assert.equal(sent.monitor_config.schedule.value, "32 * * * *");
  assert.equal(await checkIn("https://s.test/", "ok", { fetch: async () => page("", 429) }), "refused with 429");
  assert.equal(await checkIn("https://s.test/", "ok", { fetch: async () => { throw new Error("down"); } }), "not reached");
  assert.equal(await checkIn("", "ok"), "off");
});
