#!/usr/bin/env node
// Writes assets/licenses.json, the text behind Profile > Licenses.
//
//   node tools/licenses/build.mjs
//
// Run it after adding, removing or updating a package (needs npm install, takes about a minute).
// It bundles the app for the iPhone and for browsers, and lists every package that is really inside,
// the packages in package.json, and the native modules Expo links into the iPhone app.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = path.join(ROOT, "assets/licenses.json");

// Native libraries that the iPhone build downloads. Their texts aren't in node_modules, so the page links to them.
const NATIVE = [
  ["Boost", "Boost Software License 1.0", "github.com/boostorg/boost"],
  ["dav1d", "BSD 2-Clause", "code.videolan.org/videolan/dav1d"],
  ["DoubleConversion", "BSD 3-Clause", "github.com/google/double-conversion"],
  ["fast_float", "MIT", "github.com/fastfloat/fast_float"],
  ["fmt", "MIT", "github.com/fmtlib/fmt"],
  ["Folly", "Apache 2.0", "github.com/facebook/folly"],
  ["glog", "BSD 3-Clause", "github.com/google/glog"],
  ["Hermes", "MIT", "github.com/facebook/hermes"],
  ["libavif", "BSD 2-Clause", "github.com/AOMediaCodec/libavif"],
  ["libwebp", "BSD 3-Clause", "github.com/webmproject/libwebp"],
  ["lottie-ios", "Apache 2.0", "github.com/airbnb/lottie-ios"],
  ["ReachabilitySwift", "MIT", "github.com/ashleymills/Reachability.swift"],
  ["SDWebImage and its AVIF, SVG and WebP coders", "MIT", "github.com/SDWebImage"],
  ["Sentry Cocoa", "MIT", "github.com/getsentry/sentry-cocoa"],
];

// Fonts in the app that aren't packages, or whose package names no owner. The licence is the name of a file in texts/ or of a package's licence.
const FONTS = [
  { author: "Copyright 2015 The Rubik Project Authors (https://github.com/googlefonts/rubik)", license: "OFL-1.1", name: "Rubik (font)", text: "" },
  { author: "Copyright (c) 2015-present Ionic (http://ionic.io/)", license: "MIT", name: "Ionicons (icons)", text: "" },
];

const packageOf = (file) => file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/)?.[1]; // the deepest package

function bundled(platform, folder) {
  const out = path.join(folder, platform);
  execFileSync("npx", ["expo", "export", "--platform", platform, "--no-bytecode", "--source-maps", "--output-dir", out], {
    cwd: ROOT, env: { ...process.env, EXPO_NO_TELEMETRY: "1" }, stdio: ["ignore", "ignore", "inherit"],
  });
  const maps = readdirSync(out, { recursive: true }).filter((name) => name.endsWith(".js.map"));
  if (!maps.length) throw new Error(`No source map in the ${platform} export.`);
  return maps.flatMap((name) => {
    const map = JSON.parse(readFileSync(path.join(out, name), "utf8"));
    return (map.sections ? map.sections.flatMap((section) => section.map.sources) : map.sources)
      .filter((source) => source?.includes("node_modules/"))
      .map((source) => packageOf(source.slice(source.indexOf("node_modules/"))));
  });
}

function linked() {
  const found = JSON.parse(execFileSync("npx", ["expo-modules-autolinking", "resolve", "--platform", "ios", "--json"], { cwd: ROOT, encoding: "utf8" }));
  return found.modules.map((entry) => `node_modules/${entry.packageName}`);
}

function readPackage(folder) {
  const info = JSON.parse(readFileSync(path.join(ROOT, folder, "package.json"), "utf8"));
  const files = readdirSync(path.join(ROOT, folder)).filter((name) => /^(licen[cs]e|copying|notice)/i.test(name)).sort();
  const text = files.map((name) => readFileSync(path.join(ROOT, folder, name), "utf8").trim()).join("\n\n");
  const author = typeof info.author === "string" ? info.author : info.author?.name;
  return { author: author?.replace(/\s*[<(].*$/, ""), license: typeof info.license === "string" ? info.license : "See its page", name: info.name, text };
}

/** Same text, different owner: the owners go above one copy of the text. */
export function splitOwners(text) {
  const owners = [], rest = [];
  for (const line of text.replace(/\r/g, "").split("\n")) {
    if (/^\W*(copyright\s*(\(c\)|©|\d)|\(c\)\s*\d|©)/i.test(line) && line.length < 200) owners.push(line.replace(/^[\s*#>]+|\s+$/g, ""));
    else rest.push(line);
  }
  const body = rest.join("\n").trim().split(/\n\s*\n/).map((part) => part.split("\n").map((line) => line.trim()).join(" ").replace(/\s+/g, " ").trim()).filter(Boolean).join("\n\n");
  return { body, owners };
}

const compare = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/^(the)?mitlicense(mit)?/, "");

export function groupPackages(packages) {
  const groups = new Map(), bare = [];
  for (const item of [...packages].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const { body, owners } = splitOwners(item.text);
    if (!body) { bare.push(item); continue; }
    const key = compare(body);
    const group = groups.get(key) ?? { license: item.license, packages: [], text: body };
    group.packages.push([item.name, [...new Set(owners)].join("; ")].filter(Boolean).join(": "));
    groups.set(key, group);
  }
  const sorted = [...groups.values()].sort((a, b) => b.packages.length - a.packages.length);
  // A package that names its licence but ships no text goes under that licence's most common text.
  for (const item of bare) {
    let home = sorted.find((group) => group.license === item.license);
    if (!home) {
      const file = path.join(ROOT, "tools/licenses/texts", `${item.license}.txt`);
      if (!existsSync(file)) throw new Error(`${item.name} (${item.license}) has no licence text: add it to tools/licenses/texts.`);
      home = { license: item.license, packages: [], text: splitOwners(readFileSync(file, "utf8")).body };
      sorted.push(home);
    }
    home.packages.push([item.name, item.author].filter(Boolean).join(": "));
  }
  for (const group of sorted) group.packages = [...new Set(group.packages)].sort();
  return sorted;
}

function build() {
  const temp = mkdtempSync(path.join(tmpdir(), "addone-licenses-"));
  try {
    const direct = Object.keys(JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")).dependencies).map((name) => `node_modules/${name}`);
    const folders = [...new Set([...direct, ...linked(), ...bundled("ios", temp), ...bundled("web", temp)])];
    const packages = folders.filter((folder) => existsSync(path.join(ROOT, folder, "package.json"))).map(readPackage);
    const groups = groupPackages([...packages, ...FONTS]);
    writeFileSync(OUT, `${JSON.stringify({ groups, native: NATIVE.map(([name, license, url]) => ({ license, name, url })) }, null, 1)}\n`);
    console.log(`${packages.length} packages, ${groups.length} texts, ${Math.round(readFileSync(OUT).length / 1024)} KB`);
  } finally {
    rmSync(temp, { force: true, recursive: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) build();
