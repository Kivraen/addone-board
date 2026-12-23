import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

import { finishIndexHtml } from "../web/app/build.mjs";
import { webAppCsp } from "../web/app/config.mjs";
import { allowMeasuring, labelsIn, measureScript, readMeasureId, sourcesUnder } from "../web/measure/build.mjs";
import { setupCsp } from "../web/setup/config.mjs";

const ID = "G-TEST123456";
const words = labelsIn(sourcesUnder(["app", "components", "hooks", "lib"].map((name) => new URL(`../${name}`, import.meta.url).pathname)));

// A page as small as the script needs, with the time zone and cookies of one visitor.
function visit({ area = "app", cookie = "", gpc = false, path = "/", zone = "America/Los_Angeles" } = {}) {
  const clicks = [];
  const loaded = [];
  const asked = [];
  const cookies = new Map(cookie ? [cookie.split("=")] : []);
  class Element {
    constructor(tag = "div") {
      Object.assign(this, { children: [], dataset: {}, listeners: {}, style: {}, tagName: tag.toUpperCase(), attributes: {} });
    }
    addEventListener(name, run) { this.listeners[name] = run; }
    append(...nodes) { this.children.push(...nodes); }
    closest(selector) { return selector.startsWith("a[href]") ? this : null; }
    getAttribute(name) { return this.attributes[name] ?? null; }
    hasAttribute(name) { return name in this.attributes; }
    remove() { asked.length = 0; }
    setAttribute(name, value) { this.attributes[name] = value; }
  }
  const document = {
    addEventListener: (_, run) => clicks.push(run),
    body: { append: (bar) => asked.push(bar) },
    get cookie() { return [...cookies].map((pair) => pair.join("=")).join("; "); },
    set cookie(text) {
      const [name, value] = text.split(";")[0].split("=");
      if (/max-age=0/.test(text)) cookies.delete(name);
      else cookies.set(name, value);
    },
    createElement: (tag) => new Element(tag),
    documentElement: { dataset: {} },
    head: { append: (script) => loaded.push(script.src) },
    querySelectorAll: () => [],
    referrer: "https://www.reddit.com/r/esp32/?q=secret",
  };
  const window = {};
  const url = new URL(path, "https://app.justadd.one");
  vm.runInNewContext(measureScript({ area, id: ID, words: area === "site" ? null : words }).code, {
    document, Element, HTMLAnchorElement: class {}, Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: zone }) }) }, location: url, console: { warn() {} }, navigator: { globalPrivacyControl: gpc }, URL, URLSearchParams, window,
  });
  return {
    asked, cookies, loaded, window,
    answer: (text) => asked[0].children[1].children.find((button) => button.textContent === text).listeners.click(),
    press(label) {
      const button = new Element("button");
      button.attributes["aria-label"] = label;
      clicks.forEach((run) => run({ target: button }));
    },
    sent: () => (window.dataLayer ?? []).map((entry) => JSON.parse(JSON.stringify(Array.from(entry)))),
  };
}
const events = (page, name) => page.sent().filter((entry) => entry[0] === "event" && entry[1] === name).map((entry) => entry[2]);

test("without an ID a build has no analytics, and a wrong ID stops it", () => {
  assert.equal(readMeasureId(""), null);
  assert.equal(readMeasureId(ID), ID);
  assert.throws(() => readMeasureId("UA-1234"), /ADDONE_GA_ID/);
  for (const csp of [webAppCsp("https://a.co"), setupCsp("https://a.co"), setupCsp(null)]) assert.doesNotMatch(csp, /google/);
  const html = '<head><meta name="viewport" content="x"></head>';
  assert.doesNotMatch(finishIndexHtml(html, { basePath: "", csp: "" }), /<script/);
  assert.match(finishIndexHtml(html, { basePath: "", csp: "", measure: "measure-1.js" }), /<script src="\/measure-1\.js" defer>/);
});

test("with one, the policy allows Google Analytics and nothing of Google's advertising", () => {
  for (const csp of [webAppCsp("https://a.co", { measure: true }), setupCsp("https://a.co", { measure: true })]) {
    assert.match(csp, /script-src 'self'[^;]* https:\/\/www\.googletagmanager\.com;/);
    assert.match(csp, /connect-src [^;]*https:\/\/\*\.google-analytics\.com/);
    assert.doesNotMatch(csp, /doubleclick|googlesyndication/);
  }
  assert.throws(() => allowMeasuring("default-src 'self'"), /has no connect-src/);
});

test("outside the United States nothing loads before Yes, and what waited is sent after it", () => {
  const page = visit({ zone: "Europe/Berlin" });
  page.window.addoneMeasure.push(["screen", "/home"]);
  page.press("Check in");
  assert.deepEqual([page.loaded.length, page.sent().length, page.asked.length], [0, 0, 1]);
  page.answer("Yes");
  assert.equal(page.loaded.length, 1);
  assert.equal(page.cookies.get("addone_measure"), "yes");
  assert.equal(events(page, "press")[0].label, "Check in");
});

test("No keeps it off, takes Google's cookies away and isn't asked again", () => {
  const page = visit({ zone: "Europe/Berlin" });
  page.cookies.set("_ga", "1");
  page.cookies.set("_ga_TEST123456", "1");
  page.answer("No");
  page.press("Check in");
  assert.deepEqual([...page.cookies], [["addone_measure", "no"]]);
  assert.equal(page.loaded.length, 0);
  assert.equal(page.window[`ga-disable-${ID}`], true);
  const next = visit({ cookie: "addone_measure=no", zone: "America/New_York" });
  assert.deepEqual([next.asked.length, next.loaded.length], [0, 0]);
});

test("in the United States it runs at once, except with Global Privacy Control", () => {
  assert.deepEqual([visit().loaded.length, visit().asked.length], [1, 0]);
  const page = visit({ gpc: true });
  page.press("Check in");
  assert.deepEqual([page.loaded.length, page.asked.length, page.sent().length], [0, 0, 0]);
  for (const zone of ["America/Sao_Paulo", "America/Toronto", "Asia/Tokyo", ""]) assert.equal(visit({ zone }).loaded.length, 0, zone);
});

test("a No in another tab stops this one, and Global Privacy Control wins over an earlier Yes", () => {
  const page = visit();
  page.cookies.set("addone_measure", "no");
  const before = page.sent().length;
  page.press("Check in");
  assert.deepEqual([page.sent().length, page.window[`ga-disable-${ID}`]], [before, true]);
  const refused = visit({ cookie: "addone_measure=yes", gpc: true });
  refused.press("Check in");
  assert.deepEqual([refused.loaded.length, refused.asked.length, refused.sent().length], [0, 0, 0]);
  refused.window.addoneMeasure.push(["ask"]);
  assert.deepEqual(Array.from(refused.asked[0].children[1].children, (button) => button.textContent), ["OK"]);
});

test("every hit carries the clean address, and Google's script learns it before anything else", () => {
  const page = visit({ path: "/devices/BOARD-ID/history?token=SECRET" });
  page.window.addoneMeasure.push(["screen", "/devices/[deviceId]/history"]);
  page.press("Check in");
  const sent = page.sent();
  assert.deepEqual([sent[0][0], Object.keys(sent[0][1])], ["set", ["page_location", "page_referrer", "page_title"]]);
  for (const [, , params] of sent.filter(([command]) => command === "event")) {
    assert.equal(params.page_location, "https://app.justadd.one/devices/[deviceId]/history");
    assert.equal(params.page_title, "/devices/[deviceId]/history");
    assert.equal(params.page_referrer, "https://www.reddit.com");
  }
  page.window.addoneMeasure.push(["screen", "/friends"]);
  assert.equal(events(page, "page_view").at(-1).page_referrer, "https://app.justadd.one");
  assert.doesNotMatch(JSON.stringify(sent), /BOARD-ID|SECRET|esp32/);
});

test("a fault in the counting never reaches the page", () => {
  const page = visit();
  page.window.dataLayer.push = () => {
    throw new Error("blocked");
  };
  assert.doesNotThrow(() => page.window.addoneMeasure.push(["event", "setup_done", {}]));
});

test("a press in the app never sends a name, a habit or why someone is reported", () => {
  const page = visit();
  page.window.addoneMeasure.push(["screen", "/home"]);
  for (const label of ["Check in", "Unfollow Dana Fox", "Dana Fox, @dana, Evening Run", "Evening Run", "Add a board \u{F0142}"]) page.press(label);
  assert.deepEqual(Array.from(events(page, "press"), (entry) => entry.label), ["Check in", "Unfollow …", "(other)", "(other)", "Add a board"]);
  page.window.addoneMeasure.push(["screen", "/community/report"]);
  page.press("Spam");
  assert.equal(events(page, "press").at(-1).label, "(other)");
});

test("addresses go out as the page's pattern, with only the campaign words", () => {
  const page = visit({ area: "site", path: "/?utm_source=reddit&utm_campaign=dana%40a.co&token=SECRET" });
  const text = JSON.stringify(page.sent());
  assert.match(text, /utm_source=reddit/);
  assert.doesNotMatch(text, /SECRET|q=secret|dana|esp32/);
  assert.match(text, /"page_referrer":"https:\/\/www\.reddit\.com"/);
  assert.match(text, /"allow_google_signals":false/);
});

test("the privacy page and the terms in the app say what is counted", () => {
  const source = readFileSync(new URL("../app/privacy.tsx", import.meta.url), "utf8").replace(/\s+/g, " ");
  assert.match(source, /count visits and button presses with Google Analytics/);
  assert.doesNotMatch(source, /has no analytics/);
  const terms = readFileSync(new URL("../app/terms.tsx", import.meta.url), "utf8").replace(/\s+/g, " ");
  assert.match(terms, /use Google Analytics to count visits and button presses/);
});
