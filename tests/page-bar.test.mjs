import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync("lib/page-bar-options.ts", "utf8");
const names = [...source.slice(source.indexOf("new Set([")).matchAll(/^ {2}"([^"]+)",$/gm)].map((match) => match[1]);
const folders = ["app", "app/(app)", "app/(app)/devices/[deviceId]"];

test("every page that opens with the bar exists", () => {
  assert.ok(names.length > 20);
  for (const name of names) assert.ok(folders.some((folder) => existsSync(`${folder}/${name}.tsx`)), name);
});

test("no page draws a back button of its own, which would scroll away", () => {
  const files = ["app", "components"].flatMap((folder) => readdirSync(folder, { recursive: true }).map((file) => `${folder}/${file}`)).filter((file) => file.endsWith(".tsx"));
  // History held sideways never scrolls, and its controls lie on the lights.
  const allowed = ["app/(app)/devices/[deviceId]/history.tsx", "components/app/studio-controls.tsx"];
  assert.deepEqual(files.filter((file) => /<StudioBack\b/.test(readFileSync(file, "utf8")) && !allowed.includes(file)), []);
});
