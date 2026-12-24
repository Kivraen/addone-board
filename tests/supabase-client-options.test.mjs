import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createClient } from "@supabase/supabase-js";

// The app repeats failed reads itself. If the library's own repeats came on top, each of the app's
// tries would take 7 seconds longer, and a lost connection would be reported far too late.
test("a read without a connection fails at once with the app's setting", async () => {
  const source = await readFile("lib/supabase.ts", "utf8");
  const [, setting] = source.match(/\bdb: (\{[^}]*\})/) ?? [];
  assert.equal(setting, "{ retry: false }");

  let tries = 0;
  const client = createClient("https://project.supabase.co", "test-key", {
    auth: { autoRefreshToken: false, persistSession: false },
    db: { retry: false },
    global: {
      fetch: async () => {
        tries += 1;
        throw new TypeError("Network request failed");
      },
    },
  });
  const { error } = await client.from("devices").select("id");
  assert.equal(tries, 1);
  assert.match(error.message, /Network request failed/);
});
