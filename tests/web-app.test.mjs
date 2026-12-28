// The browser version of the app: layout and route rules, the Back guard, and the build's
// page, manifest and content security policy (web/app).

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { brotliDecompressSync } from "node:zlib";

import ts from "typescript";

import { appleAppSiteAssociation, compressFiles, finishIndexHtml, webManifest } from "../web/app/build.mjs";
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
  assert.equal(webTitle(["(app)", "devices", "[deviceId]", "restore"]), "Move a habit here · AddOne");
  assert.equal(webTitle(["+not-found"]), "Page not found · AddOne");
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

test("the build puts a compressed copy beside large files, and leaves pictures and firmware alone", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "addone-web-br-"));
  try {
    const text = "export const day = 1;\n".repeat(200);
    await mkdir(path.join(dir, "setup/firmware"), { recursive: true });
    for (const name of ["app.js", "picture.png", "setup/firmware/latest.json"]) await writeFile(path.join(dir, name), text);
    await writeFile(path.join(dir, "small.json"), "{}");
    compressFiles(dir);
    const files = (await readdir(dir, { recursive: true })).filter((name) => name.endsWith(".br"));
    assert.deepEqual(files, ["app.js.br"]);
    assert.equal(brotliDecompressSync(await readFile(path.join(dir, "app.js.br"))).toString(), text);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

// The public copy has no deploy/ folder.
const SERVER_FILES = existsSync(path.join(ROOT, "deploy/web-app/Caddyfile"));
test("the server sends the compressed copies, and a changed Caddyfile starts a new container", { skip: !SERVER_FILES }, async () => {
  const read = (name) => readFile(path.join(ROOT, "deploy/web-app", name), "utf8");
  assert.equal((await read("Caddyfile")).match(/precompressed br/g).length, 3);
  assert.match(await read("docker-compose.yml"), /CADDYFILE_SUM/);
  // 2.10.2 answers those copies with 206 instead of 200. A fixed version, not whatever 2 means today.
  const [, minor] = (await read("docker-compose.yml")).match(/image: caddy:2\.(\d+)\.\d+-alpine/);
  assert.ok(Number(minor) >= 11);
  // Once for a publish and once for a rollback.
  assert.equal((await read("publish.sh")).match(/\$SETTINGS\b/g).length, 2);
});

test("arrow keys move through the days and a slider, and stop at the ends", async () => {
  const { gridStep, sliderStep } = await load("lib/web-a11y.ts");
  assert.deepEqual(gridStep("ArrowRight", 2, 3, 7, 21), { col: 4, row: 2 });
  assert.deepEqual(gridStep("ArrowUp", 0, 3, 7, 21), { col: 3, row: 0 });
  assert.deepEqual(gridStep("ArrowDown", 6, 20, 7, 21), { col: 20, row: 6 });
  assert.deepEqual(gridStep("End", 2, 3, 7, 21), { col: 20, row: 2 });
  assert.equal(gridStep("a", 2, 3, 7, 21), null);
  assert.equal(sliderStep("ArrowUp", 100, 0, 100), 100);
  assert.equal(sliderStep("ArrowLeft", 50, 0, 100), 49);
  assert.equal(sliderStep("PageDown", 5, 0, 100), 0);
  assert.equal(sliderStep("Home", 50, 1, 100), 1);
  assert.equal(sliderStep("Tab", 50, 0, 100), null);
});

/** Just enough of a page for the two files below; the tests put back what was there. */
async function withPage(run) {
  class Element {
    clicks = 0;
    isConnected = true;
    style = { outline: "" };
    addEventListener() {}
    removeEventListener() {}
    shown = true;
    constructor(tagName, role) {
      Object.assign(this, { role, tagName });
    }
    checkVisibility() {
      return this.shown;
    }
    click() {
      this.clicks += 1;
    }
    closest() {
      return null;
    }
    focus() {
      page.activeElement = this;
    }
    matches(selector) {
      return selector.split(", ").some((part) => part === `[role=${this.role}]` || (part === `[role=${this.role}]:not(a)` && this.tagName !== "A")) || selector.split(", ").includes(this.tagName.toLowerCase());
    }
  }
  const page = { addEventListener: (type, listener) => ((page[type] = listener), (page.press = page.keydown)), removeEventListener: () => {}, body: new Element("BODY"), coarse: false };
  page.activeElement = page.body;
  const before = { HTMLElement: globalThis.HTMLElement, document: globalThis.document, window: globalThis.window };
  Object.assign(globalThis, { HTMLElement: Element, document: page, window: { matchMedia: () => ({ matches: page.coarse }) } });
  try {
    await run(page, Element);
  } finally {
    Object.assign(globalThis, before);
  }
}

test("the space bar presses a switch once, Enter opens a link once, and the browser keeps buttons and text", async () => {
  await withPage(async (page, Element) => {
    await load("lib/web-space-key.web.ts");
    const press = (target, more = {}) => {
      let stopped = false;
      page.press({ key: " ", preventDefault: () => (stopped = true), target, ...more });
      return stopped;
    };
    const toggle = new Element("DIV", "switch");
    assert.equal(press(toggle), true, "or the page scrolls");
    press(toggle, { repeat: true });
    assert.equal(toggle.clicks, 1);
    press(toggle, { key: "Enter" });
    assert.equal(toggle.clicks, 1, "react-native-web handles Enter itself");
    for (const other of [new Element("BUTTON", "switch"), new Element("INPUT"), new Element("DIV", "button")]) {
      assert.equal(press(other), false);
      assert.equal(other.clicks, 0);
    }
    // Enter on a link: react-native-web leaves it to the browser, which opens only an <a>.
    const [link, real] = [new Element("DIV", "link"), new Element("A", "link")];
    press(link, { key: "Enter" });
    press(link, { key: "Enter", repeat: true });
    press(link);
    assert.equal(link.clicks, 1);
    press(real, { key: "Enter" });
    assert.equal(real.clicks, 0);
  });
});

test("the focus goes back only when it is lost, and never opens a phone's keyboard", async () => {
  await withPage(async (page, Element) => {
    const { returnFocus } = await load("lib/web-focus.web.ts");
    const [opener, elsewhere, field] = [new Element("BUTTON"), new Element("BUTTON"), new Element("INPUT")];
    page.keydown();
    returnFocus(opener);
    assert.equal(page.activeElement, opener);
    assert.equal(opener.style.outline, "", "with keys the ring shows where one is");
    page.activeElement = page.body;
    page.pointerdown();
    returnFocus(opener);
    assert.equal(opener.style.outline, "none", "with a mouse it does not");
    page.keydown();
    assert.equal(opener.style.outline, "");
    page.activeElement = elsewhere;
    returnFocus(opener);
    assert.equal(page.activeElement, elsewhere, "the person has moved on");
    page.activeElement = page.body;
    page.coarse = true;
    returnFocus(field);
    assert.equal(page.activeElement, page.body);
    opener.isConnected = false;
    returnFocus(opener);
    assert.equal(page.activeElement, page.body);
  });
});
