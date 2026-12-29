import assert from "node:assert/strict";
import test from "node:test";

import { MutationObserver, onlineManager, QueryClient } from "@tanstack/react-query";

import { optimisticSave } from "../lib/optimistic-save.ts";

const KEY = ["switches", "a"];
const later = () => new Promise((resolve) => setTimeout(resolve, 5));

/** A switch that is off on the server. `answers`: what each save ends with. */
function make(...answers) {
  // Whether the server also answers when it is asked again after a failure.
  const reachable = answers.at(-1) !== "no answer";
  const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  const server = { on: false, saves: 0 };
  queryClient.setQueryData(KEY, server.on);
  const reads = [];
  queryClient.invalidateQueries = async ({ queryKey }) => {
    reads.push(queryKey);
    if (reachable) queryClient.setQueryData(KEY, server.on);
  };
  const tap = (on) =>
    new MutationObserver(queryClient, {
      ...optimisticSave(queryClient, KEY, (_current, next) => next),
      mutationFn: async (next) => {
        server.saves += 1;
        await later();
        if (answers.shift() === "fails") throw new Error("Failed to fetch");
        server.on = next;
      },
    }).mutate(on);
  return { reads, server, shown: () => queryClient.getQueryData(KEY), tap };
}

test("a switch that couldn't be saved goes back", async () => {
  const one = make("fails");
  await assert.rejects(one.tap(true));
  assert.equal(one.shown(), false);
  assert.equal(one.reads.length, 1);
});

test("two quick taps that both fail end on what the server has", async () => {
  const both = make("fails", "fails");
  await Promise.allSettled([both.tap(true), both.tap(false)]);
  assert.equal(both.shown(), both.server.on);
});

test("two quick taps that both fail go back to what was saved, also when the server can't be asked", async () => {
  const both = make("fails", "fails", "no answer");
  await Promise.allSettled([both.tap(true), both.tap(true)]);
  assert.equal(both.shown(), false);
  const three = make("fails", "ok", "fails", "no answer");
  await Promise.allSettled([three.tap(false), three.tap(true), three.tap(false)]);
  assert.equal(three.shown(), true);
  const odd = make("fails", "fails", "fails", "no answer");
  await Promise.allSettled([odd.tap(true), odd.tap(false), odd.tap(true)]);
  assert.equal(odd.shown(), false);
});

test("an earlier tap that failed doesn't take the last one back", async () => {
  const last = make("fails", "ok");
  const [first, second] = await Promise.allSettled([last.tap(false), last.tap(true)]);
  assert.deepEqual([first.status, second.status], ["rejected", "fulfilled"]);
  assert.equal(last.server.on, true);
  assert.equal(last.shown(), true);
});

test("without a connection it fails at once instead of waiting unseen", async () => {
  onlineManager.setOnline(false);
  try {
    const offline = make("fails");
    await assert.rejects(offline.tap(true));
    assert.equal(offline.server.saves, 1);
    assert.equal(offline.shown(), false);
  } finally {
    onlineManager.setOnline(true);
  }
});
