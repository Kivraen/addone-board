import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { buildPage, ESPTOOL_VERSION } from "../web/setup/build.mjs";

// The local server for the setup page: malformed paths and escapes are refused.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("serve.mjs answers 400 to a malformed path and never leaves dist", async () => {
  buildPage();
  const port = 15174 + Math.floor(Math.random() * 1000);
  const server = spawn(process.execPath, [path.join(ROOT, "web/setup/serve.mjs"), String(port)], { stdio: ["ignore", "pipe", "pipe"] });
  try {
    await new Promise((resolve, reject) => {
      server.stdout.on("data", resolve);
      server.on("exit", reject);
    });
    const base = `http://127.0.0.1:${port}`;
    assert.equal((await fetch(`${base}/%E0`)).status, 400);
    assert.equal((await fetch(`${base}/%2e%2e/setup.test`)).status, 404);
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy"), /script-src 'self'/);
    assert.equal(page.headers.get("permissions-policy"), "serial=(self)");
    // Module paths carry the build's content hash; the esptool bundle its version.
    const script = /<script type="module" src="\.\/(app-[0-9a-f]{12}\/web\/setup\/src\/main\.js)"/.exec(await page.text())?.[1];
    assert.ok(script, "index.html loads a hashed module path");
    for (const asset of [script, `vendor/esptool-js-${ESPTOOL_VERSION}/bundle.js`]) {
      const response = await fetch(`${base}/${asset}`);
      assert.equal(response.status, 200, asset);
      assert.match(response.headers.get("content-type"), /^text\/javascript/, asset);
    }
    assert.equal((await fetch(`${base}/app/web/setup/src/main.js`)).status, 404, "no unhashed path");
    const preloads = [...(await (await fetch(`${base}/`)).text()).matchAll(/<link rel="modulepreload" href="\.\/([^"]+)"/g)].map((match) => match[1]);
    assert.ok(preloads.some((name) => name.endsWith("/lib/setup/machine.js")), "the page's scripts load together");
    for (const name of preloads) assert.equal((await fetch(`${base}/${name}`)).status, 200, name);
    // S6: the configured Supabase origin, and only it, is added to connect-src
    // in both the header and the meta tag; the config holds the public values only.
    const origin = new URL(JSON.parse(readFileSync(path.join(ROOT, "web/setup/setup-config.json"), "utf8")).supabaseUrl).origin;
    assert.match(page.headers.get("content-security-policy"), new RegExp(`connect-src 'self' ${origin.replace(/\./g, "\\.")};`));
    const html = await (await fetch(`${base}/`)).text();
    assert.match(html, new RegExp(`connect-src 'self' ${origin.replace(/\./g, "\\.")};`));
    const config = await (await fetch(`${base}/config.json`)).json();
    assert.deepEqual(Object.keys(config).sort(), ["supabaseAnonKey", "supabaseUrl"]);
    assert.equal(config.supabaseUrl, origin);
    assert.match(config.supabaseAnonKey, /^sb_publishable_[A-Za-z0-9_-]{16,}$/);
    assert.equal((await fetch(`${base}/`)).status, 200, "still up after the bad request");
  } finally {
    server.kill();
  }
});
