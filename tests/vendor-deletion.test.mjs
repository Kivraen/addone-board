import assert from "node:assert/strict";
import { test } from "node:test";

import { serverKey } from "../supabase/functions/_shared/server-key.ts";
import { purgeVendorContacts } from "../supabase/functions/_shared/vendor-deletion.ts";

function queueOf(...ids) {
  const state = Object.fromEntries(ids.map((id) => [id, "pending"]));
  return {
    claim: async ({ id }) => {
      if (state[id] !== "pending") return false;
      state[id] = "processing";
      return true;
    },
    listDue: async () => ids.map((id) => ({ email: `${id}@Example.test `, id, updated_at: "2026-12-24T00:00:00Z" })),
    markDeleted: async (id) => void (state[id] = "deleted"),
    markFailed: async (id, error) => void (state[id] = `failed: ${error}`),
    state,
  };
}

test("an address the mail provider refuses doesn't hold back the others", async () => {
  const queue = queueOf("a", "b", "c");
  const asked = [];
  await assert.rejects(
    purgeVendorContacts(queue, () => true, async (email) => {
      asked.push(email);
      if (email.startsWith("a")) throw new Error("400");
    }),
    /1 contacts were not deleted; 2 were/,
  );
  assert.deepEqual(asked, ["a@example.test", "b@example.test", "c@example.test"]);
  assert.deepEqual(queue.state, { a: "failed: 400", b: "deleted", c: "deleted" });
});

test("a row another run took is left alone, and so is an address that may not be touched", async () => {
  const queue = queueOf("a", "b");
  queue.state.a = "processing";
  const results = await purgeVendorContacts(queue, (email) => !email.startsWith("b"), async () => assert.fail("nothing to delete"));
  assert.deepEqual(results, [{ blocked: true, queueId: "b", reason: "test_only_guard" }]);
  assert.deepEqual(queue.state, { a: "processing", b: "pending" });
});

test("the old key is used until the switch, the new one after it", () => {
  const read = (env) => serverKey((name) => env[name]);
  const both = { SUPABASE_SECRET_KEYS: '{"default":"new-key"}', SUPABASE_SERVICE_ROLE_KEY: "old-key" };
  assert.equal(read(both), "old-key");
  assert.equal(read({ ...both, ADDONE_SUPABASE_KEYS: "new" }), "new-key");
  assert.equal(read({ SUPABASE_SECRET_KEYS: both.SUPABASE_SECRET_KEYS }), "new-key");
  assert.equal(read({ ADDONE_SUPABASE_KEYS: "new", SUPABASE_SECRET_KEYS: "broken", SUPABASE_SERVICE_ROLE_KEY: "old-key" }), "");
  assert.equal(read({ ADDONE_SUPABASE_KEYS: "new", SUPABASE_SECRET_KEYS: '{"other":"new-key"}', SUPABASE_SERVICE_ROLE_KEY: "old-key" }), "");
  assert.equal(read({}), "");
});
