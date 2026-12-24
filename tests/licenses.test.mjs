import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { groupPackages, splitOwners } from "../tools/licenses/build.mjs";

const read = (file) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));

test("the Licenses page names every package in package.json", () => {
  const names = new Set(read("assets/licenses.json").groups.flatMap((group) => group.packages.map((line) => line.split(": ")[0])));
  const missing = Object.keys(read("package.json").dependencies).filter((name) => !names.has(name));
  assert.deepEqual(missing, [], "run: node tools/licenses/build.mjs");
});

test("the same licence text appears once, with every owner kept", () => {
  const text = (owner) => `MIT License\n\nCopyright (c) 2020 ${owner}\n\nPermission is\nhereby granted.`;
  const groups = groupPackages([
    { license: "MIT", name: "b", text: text("Bea") },
    { license: "MIT", name: "a", text: text("Ada").replace("MIT License", "The MIT License (MIT)") },
    { author: "Cy", license: "MIT", name: "c", text: "" },
  ]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].packages, ["a: Copyright (c) 2020 Ada", "b: Copyright (c) 2020 Bea", "c: Cy"]);
});

test("a sentence about copyright stays in the text", () => {
  const { body, owners } = splitOwners("Copyright 2015 Someone\n\nThe above copyright notice shall be included.");
  assert.deepEqual(owners, ["Copyright 2015 Someone"]);
  assert.equal(body, "The above copyright notice shall be included.");
});
