import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { QueryClient } from "@tanstack/react-query";
import ts from "typescript";

const { outputText } = ts.transpileModule(await readFile("lib/finished-setup.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
});
const { markSetupFinishedInList } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

const KEY = ["devices", "someone"];
const board = (id, session) => ({ id, pendingOnboardingFinalization: session !== null, pendingOnboardingSessionId: session });

test("a list asked for before the setup ended does not bring the unfinished board back", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  client.setQueryData(KEY, [board("a", "session-1"), board("b", "session-2")], { updatedAt: 1000 });

  let answer;
  const running = client
    .fetchQuery({ queryKey: KEY, queryFn: () => new Promise((resolve) => (answer = resolve)), staleTime: 0 })
    .catch(() => null);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(client.getQueryState(KEY).fetchStatus, "fetching");

  await markSetupFinishedInList(client, KEY, "session-1");
  answer([board("a", "session-1"), board("b", "session-2")]);
  await running;
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(client.getQueryData(KEY), [board("a", null), board("b", "session-2")]);
  assert.equal(client.getQueryState(KEY).dataUpdatedAt, 1000, "the list keeps its age");
  assert.equal(client.getQueryState(KEY).fetchStatus, "idle", "the next request can start");
});

test("without a list there is nothing to mark", async () => {
  const client = new QueryClient();
  await markSetupFinishedInList(client, KEY, "session-1");
  assert.equal(client.getQueryData(KEY), undefined);
});
