import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// Several parts of the app listen at the same time. The realtime library returns the open channel
// when a name is used twice and, from 2.121 on, throws when a listener is added to it: a signed-in
// person then sees "Something went wrong" instead of Home.
test("every live channel of the friends hook has a name of its own", async () => {
  const source = await readFile("hooks/use-friends.ts", "utf8");
  const names = [...source.matchAll(/\.channel\(([^)]*)\)/g)].map((match) => match[1]);

  assert.equal(names.length, 3);
  for (const name of names) {
    assert.match(name, /:\$\{instanceId\}`$/);
  }

  assert.match(source, /listenerRuns \+= 1;\s+const instanceId = listenerRuns;/);
});
