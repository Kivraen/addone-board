// Drawings are kept in the browser, which two tabs share: neither may write old ones over newer ones.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

const dir = await mkdtemp(path.join(os.tmpdir(), "addone-two-tabs-"));
after(() => rm(dir, { force: true, recursive: true }));

const KEY = "addone.board.drawings";
const disk = new Map();
globalThis.sharedDisk = { getItem: async (key) => disk.get(key) ?? null, removeItem: async (key) => disk.delete(key), setItem: async (key, value) => disk.set(key, value) };
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const source = ts
  .transpileModule(await readFile("store/board-art-store.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } })
  .outputText.replace(/import AsyncStorage from .*/, "const AsyncStorage = globalThis.sharedDisk;")
  .replace(/from "(zustand[^"]*)"/g, (_, name) => `from ${JSON.stringify(import.meta.resolve(name))}`);

async function openTab(name) {
  const listeners = {};
  globalThis.window = { addEventListener: (type, listener) => (listeners[type] = listener) };
  const file = path.join(dir, `${name}.mjs`);
  await writeFile(file, source);
  const { useBoardArtStore } = await import(pathToFileURL(file).href);
  delete globalThis.window;
  await settle();
  return {
    draw: async (id) => {
      useBoardArtStore.getState().saveDrawing("me", { id }, null);
      await settle();
    },
    hears: async (type, event) => {
      listeners[type]?.(event);
      await settle();
    },
  };
}
const kept = () => JSON.parse(disk.get(KEY)).state.drawings.me.map(({ id }) => id);

test("two tabs keep each other's drawings, also one that slept meanwhile", async () => {
  const before = process.env.EXPO_OS;
  process.env.EXPO_OS = "web";
  try {
    const first = await openTab("first");
    const second = await openTab("second");
    await first.draw("one");
    await second.hears("storage", { key: KEY });
    await second.draw("two");
    assert.deepEqual(kept(), ["two", "one"]);

    await first.hears("pageshow", { persisted: true });
    await first.draw("three");
    assert.deepEqual(kept(), ["three", "two", "one"]);
  } finally {
    if (before === undefined) delete process.env.EXPO_OS;
    else process.env.EXPO_OS = before;
  }
});
