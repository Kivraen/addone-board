// The board's own pages: firmware/src/board_page_html.h on its hotspot, to a
// phone that has no internet, and home_page_html.h on the home network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { gunzipSync } from "node:zlib";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const page = (path) => read(path).match(/R"HTML\(([\s\S]*)\)HTML"/)[1];
const html = page("firmware/src/board_page_html.h");
const home = page("firmware/src/home_page_html.h");
const routes = read("firmware/src/pairing_http.h");

for (const [name, text] of [["hotspot page", html], ["home page", home]]) {
  test(`the ${name} needs nothing from outside the board`, () => {
    // "http://" + its own address, for the person to read, is the only one in it.
    assert.doesNotMatch(text.replaceAll('"http://"+', "").replaceAll('" or http://"+', ""), /https?:|\/\/[a-z]|@import|url\(|<link(?! rel="icon" href="data:,")/i);
  });

  test(`the ${name}'s script parses and never writes HTML from an answer`, () => {
    const script = text.match(/<script>([\s\S]*)<\/script>/)[1];
    assert.doesNotThrow(() => new vm.Script(script));
    assert.doesNotMatch(script, /innerHTML|insertAdjacentHTML|document\.write|eval\(/);
  });

  test(`the ${name} uses only elements it has`, () => {
    const ids = new Set([...text.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]));
    for (const [, id] of text.matchAll(/\$\("([^"]+)"\)/g)) assert.ok(ids.has(id), id);
  });
}

test("the pages call only the routes the board has", () => {
  const called = (text) => [...new Set([...text.matchAll(/"(\/api\/[^"]+)"/g)].map((match) => match[1]))].sort();
  assert.deepEqual(called(html), [
    "/api/v1/local/forget-wifi",
    "/api/v1/local/info",
    "/api/v1/local/setup",
    "/api/v1/local/update",
    "/api/v1/provisioning/info",
    "/api/v1/provisioning/networks",
  ]);
  assert.deepEqual(called(home), ["board", "code", "connect", "day", "forget-others", "info", "look", "setup"].map((name) => `/api/v1/home/${name}`));
  for (const path of [...called(html), ...called(home), "/wifi.js"]) assert.ok(routes.includes(`"${path}"`), path);
});

// Building it needs the app's installed packages; the public firmware checks run without them.
let build = null;
try {
  build = await import("../web/board/build.mjs");
} catch (error) {
  if (error.code !== "MODULE_NOT_FOUND" && error.code !== "ERR_MODULE_NOT_FOUND") throw error;
}
test("the pairing script in the firmware is the one its sources give", { skip: !build && "packages not installed" }, async () => {
  const bytes = read("firmware/src/home_wifi_js.h").match(/kWifiJs\[\] = \{([\d,\s]+)\}/)[1].split(",").slice(0, -1).map(Number);
  assert.equal(gunzipSync(Buffer.from(bytes)).toString(), await build.buildScript(), "run: node web/board/build.mjs");
});

test("the script asks for the home network the way the firmware expects", () => {
  const token = read("firmware/src/home_page.h").match(/kHomeClaimToken = "([^"]+)"/)[1];
  assert.ok(read("web/board/wifi.ts").includes(`claim_token: "${token}"`));
});

test("the home page's colors are the app's", () => {
  const palettes = vm.runInNewContext(`(${home.match(/PALETTES=(\{.*?\});/)[1]})`);
  const long = (color) => (color.length === 4 ? color.replace(/[^#]/g, "$&$&") : color).toUpperCase();
  const app = read("constants/palettes.ts");
  assert.equal(Object.keys(palettes).length, 4);
  for (const [id, [name, ...colors]] of Object.entries(palettes)) {
    const own = app.slice(app.indexOf(`id: "${id}"`));
    const wanted = { dayOn: long(colors[0]), name, weekFail: long(colors[2]), weekSuccess: long(colors[1]) };
    for (const [key, value] of Object.entries(wanted)) assert.equal(own.match(new RegExp(`${key}: "([^"]+)"`))[1], value, `${id} ${key}`);
  }
});

test("a firmware file is marked for the board it is built for", () => {
  const config = read("firmware/include/config.h");
  const profile = config.match(/kHardwareProfile = "([^"]+)"/)[1];
  assert.ok(config.includes(`kFirmwareMark = "ADDONE-FIRMWARE|" "${profile}" "|" ADDONE_FIRMWARE_VERSION "|"`));
});

test("a board never set up starts with Main habit and a goal of 3 days, one in use keeps its own", async () => {
  const run = async (host, info) => {
    const elements = {};
    const element = (id) => (elements[id] ??= { add() {}, focus() {}, value: "" });
    let moved = null;
    const context = {
      Intl, Option: class {}, TextEncoder, setTimeout,
      document: { getElementById: element },
      fetch: async () => ({ json: async () => info }),
      location: { host, replace: (to) => (moved = to) },
    };
    vm.runInNewContext(html.match(/<script>([\s\S]*)<\/script>/)[1], context);
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { goal: elements.goal.value, moved, name: elements.name?.value };
  };
  const board = "192.168.4.1";
  assert.deepEqual(await run(board, { standalone: false }), { goal: 3, moved: null, name: "Main habit" });
  assert.deepEqual(await run(board, { habit_name: "Read", standalone: true, weekly_target: null }), { goal: "", moved: null, name: "Read" });
  assert.deepEqual(await run(board, { habit_name: "Read", standalone: true, weekly_target: 5 }), { goal: 5, moved: null, name: "Read" });
  // A phone looking for the internet lands here under another name.
  assert.equal((await run("captive.apple.com", {})).moved, "//192.168.4.1/");
});
