// The browser version of the app: layout and route rules, the Back guard, and the build's
// page, manifest and content security policy (web/app).

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import ts from "typescript";

import { appleAppSiteAssociation, finishIndexHtml, webManifest } from "../web/app/build.mjs";
import { validateBasePath, webAppCsp } from "../web/app/config.mjs";
import { resolveFile } from "../web/app/serve.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function load(file, edit = (source) => source) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "addone-web-app-"));
  try {
    const { outputText } = ts.transpileModule(edit(await readFile(path.join(ROOT, file), "utf8")), {
      compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
    });
    const target = path.join(dir, "module.mjs");
    await writeFile(target, outputText, "utf8");
    return await import(pathToFileURL(target).href);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}

test("only a wide browser gets the wide layout", async () => {
  const { isWideWebLayout, WIDE_LAYOUT_MIN_WIDTH } = await load("lib/web-layout.ts");
  assert.equal(isWideWebLayout(WIDE_LAYOUT_MIN_WIDTH, "web"), true);
  assert.equal(isWideWebLayout(WIDE_LAYOUT_MIN_WIDTH - 1, "web"), false);
  assert.equal(isWideWebLayout(2000, "ios"), false);
});

test("the tab title names the deepest known screen", async () => {
  const { webTitle } = await load("lib/web-titles.ts");
  assert.equal(webTitle(["(app)", "devices", "[deviceId]", "settings", "colors"]), "Edit palette · AddOne");
  assert.equal(webTitle(["(app)", "community", "profile"]), "Blocked people · AddOne");
  assert.equal(webTitle(["(app)", "community", "people"]), "People · AddOne");
  assert.equal(webTitle(["(app)", "community", "u", "[handle]"], "ava"), "@ava · AddOne");
  assert.equal(webTitle(["(app)", "profile", "edit"]), "Edit profile · AddOne");
  assert.equal(webTitle(["(app)", "(tabs)"]), "AddOne");
});

test("USB setup is offered only where the browser has Web Serial", async () => {
  const { browserCanReachUsb } = await load("lib/web-setup.ts", (source) => source.replace(/^import .*$/m, 'const USB_SETUP_URL = "https://app.justadd.one/setup/";'));
  assert.equal(browserCanReachUsb({ serial: {} }), true);
  assert.equal(browserCanReachUsb({}), false);
});

test("the Back guard hides a step from later listeners only while a screen holds it", async () => {
  const target = new EventTarget();
  globalThis.window = target;
  try {
    const { holdBrowserBack } = await load("lib/web-back-guard.web.ts");
    let seen = 0;
    target.addEventListener("popstate", () => (seen += 1));
    const back = () => target.dispatchEvent(new Event("popstate"));

    back();
    assert.equal(seen, 1, "nothing held: the navigator sees Back");
    let handled = true;
    const release = holdBrowserBack({ handle: () => handled });
    back();
    assert.equal(seen, 1, "held: hidden from the navigator");
    handled = false;
    back();
    assert.equal(seen, 2, "the guard may let a step through");
    handled = true;
    const releaseNext = holdBrowserBack({ handle: () => true });
    release();
    back();
    assert.equal(seen, 2, "releasing an old guard leaves the new one in place");
    releaseNext();
    back();
    assert.equal(seen, 3);
  } finally {
    delete globalThis.window;
  }
});

test("the policy allows the bundle, WebAssembly and one cloud, and no other script source", () => {
  const csp = webAppCsp("https://abc.supabase.co", { frameAncestors: true });
  assert.match(csp, /script-src 'self' 'wasm-unsafe-eval';/);
  assert.match(csp, /connect-src 'self' data: blob: https:\/\/abc\.supabase\.co wss:\/\/abc\.supabase\.co;/);
  assert.match(csp, /frame-ancestors 'none'$/);
  // A <meta> policy may not carry frame-ancestors; browsers warn about it.
  assert.doesNotMatch(webAppCsp("https://abc.supabase.co"), /frame-ancestors/);
});

test("the built page gets the policy and the manifest, and an inline script stops the build", () => {
  const page = '<html><head><meta name="viewport" content="x"></head><body><script src="/app/a.js"></script></body></html>';
  const done = finishIndexHtml(page, { basePath: "/app", csp: "default-src 'self'" });
  assert.match(done, /http-equiv="Content-Security-Policy" content="default-src 'self'"/);
  assert.match(done, /href="\/app\/manifest\.webmanifest"/);
  assert.equal(done.match(/name="viewport"/g).length, 1);
  assert.throws(() => finishIndexHtml(page.replace("</body>", "<script>1</script></body>"), { basePath: "/app", csp: "" }), /inline script/);
  assert.throws(() => finishIndexHtml("<html></html>", { basePath: "/app", csp: "" }), /changed/);
});

test("invite links can open the iPhone app only with a real team ID", () => {
  const { appIDs, components } = appleAppSiteAssociation("ABCDE12345").applinks.details[0];
  assert.deepEqual(appIDs, ["ABCDE12345.studio.addone"]);
  assert.deepEqual(components, [{ "/": "/invite" }]);
  assert.throws(() => appleAppSiteAssociation("nope"), /team ID/);
});

test("the installed web app stays inside its base path", () => {
  assert.equal(webManifest("").scope, "/");
  assert.equal(webManifest("").start_url, "/");
  const manifest = webManifest("/app");
  assert.equal(manifest.scope, "/app/");
  assert.equal(manifest.start_url, "/app/");
  assert.equal(validateBasePath("/app"), "/app");
  assert.equal(validateBasePath(""), "");
  for (const bad of ["app", "/app/", "/", "/a b", "https://x"]) assert.throws(() => validateBasePath(bad));
});

test("the local trial server serves the app and its setup page, and nothing outside them", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "addone-serve-"));
  try {
    const root = path.join(dir, "dist");
    await mkdir(path.join(root, "setup"), { recursive: true });
    for (const name of ["index.html", "a.js", "setup/index.html", "setup/a.js", "../secret.json"]) await writeFile(path.join(root, name), "");
    const at = (pathname) => resolveFile(pathname, root);
    assert.equal(at("/"), path.join(root, "index.html"));
    assert.equal(at("/devices/1/settings"), path.join(root, "index.html"));
    assert.equal(at("/a.js"), path.join(root, "a.js"));
    assert.equal(at("/setup/"), path.join(root, "setup/index.html"));
    assert.equal(at("/setup/a.js"), path.join(root, "setup/a.js"));
    for (const missing of ["/none.js", "/setup/none", "/../secret.json", "/setup/../../secret.json"]) assert.equal(at(missing), null);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test("a tap on a field keeps the keyboard open, and an iPhone does not zoom in on it", async () => {
  const signIn = await readFile(path.join(ROOT, "app/sign-in.tsx"), "utf8");
  // A press handler around the form also runs when a field inside it is tapped in a browser.
  assert.doesNotMatch(signIn, /<(Pressable|FormArea)[^>]*onPress=\{Keyboard\.dismiss\}/);
  assert.match(signIn, /FormArea = process\.env\.EXPO_OS === "web" \? View : Pressable/);
  const html = finishIndexHtml('<head><meta name="viewport" content="x"></head>', { basePath: "", csp: "" });
  assert.match(html, /pointer:coarse\)\{input[^}]*font-size:16px!important/);
});
