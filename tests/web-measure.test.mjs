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

// A page as small as the script needs, with the time zone and cookies of one visitor, who said "Yes" before unless a test says otherwise.
function visit({ area = "app", cookie = "addone_measure=yes", gpc = false, path = "/", zone = "America/Los_Angeles" } = {}) {
  const state = { blocked: false, now: 0, refuseCookies: false, refuseDeleting: false };
  const clicks = [];
  const returns = [];
  const loaded = [];
  const asked = [];
  const cookies = new Map(cookie ? [cookie.split("=")] : []);
  class Element {
    constructor(tag = "div") {
      Object.assign(this, { children: [], dataset: {}, listeners: {}, style: {}, tagName: tag.toUpperCase(), attributes: {} });
    }
    addEventListener(name, run) { this.listeners[name] = run; }
    append(...nodes) { this.children.push(...nodes); }
    closest(selector) { return selector.startsWith("a[href]") || (selector === "[data-measure-private]" && "measurePrivate" in this.dataset) ? this : null; }
    getAttribute(name) { return this.attributes[name] ?? null; }
    hasAttribute(name) { return name in this.attributes; }
    remove() { asked.length = 0; }
    setAttribute(name, value) { this.attributes[name] = value; }
  }
  const document = {
    addEventListener: (name, run) => (name === "click" ? clicks : returns).push(run),
    body: { append: (bar) => asked.push(bar) },
    get cookie() { return [...cookies].map((pair) => pair.join("=")).join("; "); },
    set cookie(text) {
      if (state.refuseCookies) throw new Error("SecurityError");
      if (state.refuseDeleting && /max-age=0/.test(text)) throw new Error("SecurityError");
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
  const hits = [];
  const url = new URL(path, "https://app.justadd.one");
  vm.runInNewContext(measureScript({ area, id: ID, words: area === "site" ? null : words }).code, {
    document, Element, HTMLAnchorElement: class {}, Intl: { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: zone }) }) }, location: url, console: { warn() {} }, navigator: { globalPrivacyControl: gpc, language: "en-US" }, performance: { now: () => state.now }, Date: { now: () => 1_800_000_000_000 + state.now }, URL,
    fetch: (address, options) => {
      if (state.blocked) throw new Error("blocked");
      hits.push({ address: new URL(address), options });
      return Promise.resolve();
    },
    URLSearchParams, window,
  });
  return {
    asked, cookies, document, hits, loaded, state, window,
    answer: (text) => asked[0].children[1].children.find((button) => button.textContent === text).listeners.click(),
    press(label, dataset = {}) {
      const button = new Element("button");
      Object.assign(button.dataset, dataset);
      button.attributes["aria-label"] = label;
      clicks.forEach((run) => run({ target: button }));
    },
    comeBack: () => returns.forEach((run) => run()),
sent: () => hits.map(({ address }) => Object.fromEntries(address.searchParams)),
  };
}
const events = (page, name) => page.sent().filter((hit) => hit.en === name);

test("without an ID a build has no analytics, and a wrong ID stops it", () => {
  assert.equal(readMeasureId(""), null);
  assert.equal(readMeasureId(ID), ID);
  assert.throws(() => readMeasureId("UA-1234"), /ADDONE_GA_ID/);
  for (const csp of [webAppCsp("https://a.co"), setupCsp("https://a.co"), setupCsp(null)]) assert.doesNotMatch(csp, /google/);
  const html = '<head><meta name="viewport" content="x"></head>';
  assert.doesNotMatch(finishIndexHtml(html, { basePath: "", csp: "" }), /<script/);
  assert.match(finishIndexHtml(html, { basePath: "", csp: "", measure: "measure-1.js" }), /<script src="\/measure-1\.js" defer>/);
});

test("with one, the policy allows hits to Google Analytics, but no script or picture of Google's", () => {
  for (const csp of [webAppCsp("https://a.co", { measure: true }), setupCsp("https://a.co", { measure: true })]) {
    assert.deepEqual(csp.match(/https:\/\/[^ ;]*google[^ ;]*/g), ["https://www.google-analytics.com"]);
    assert.match(csp, /connect-src [^;]*https:\/\/www\.google-analytics\.com/);
  }
  assert.throws(() => allowMeasuring("default-src 'self'"), /has no connect-src/);
});

test("nothing is sent and no cookie is set before Yes, and what waited is sent after it", () => {
  const page = visit({ cookie: "" });
  page.window.addoneMeasure.push(["screen", "/home"]);
  page.press("Check in");
  assert.deepEqual([page.sent().length, page.cookies.size, page.asked.length], [0, 0, 1]);
  page.answer("Yes");
  assert.equal(events(page, "page_view").length, 1);
  assert.equal(page.cookies.get("addone_measure"), "yes");
  assert.equal(events(page, "press")[0]["ep.label"], "Check in");
});

test("No keeps it off, takes Google's cookies away and isn't asked again", () => {
  const page = visit({ cookie: "" });
  page.cookies.set("_ga", "1");
  page.cookies.set("_ga_TEST123456", "1");
  page.answer("No");
  page.press("Check in");
  assert.deepEqual([...page.cookies], [["addone_measure", "no"]]);
  assert.equal(page.sent().length, 0);
  const next = visit({ cookie: "addone_measure=no", zone: "America/New_York" });
  assert.deepEqual([next.asked.length, next.sent().length], [0, 0]);
});

test("everyone is asked, in the United States too, except with Global Privacy Control", () => {
  const pressed = (options) => {
    const page = visit({ cookie: "", ...options });
    page.press("Check in");
    return [events(page, "press").length, page.asked.length, page.cookies.size];
  };
  for (const zone of ["America/Los_Angeles", "America/Sao_Paulo", "Europe/Berlin", "Asia/Tokyo", ""]) assert.deepEqual(pressed({ zone }), [0, 1, 0], zone);
  assert.deepEqual(pressed({ gpc: true }), [0, 0, 0]);
  const page = visit({ cookie: "" });
  assert.match(page.asked[0].children[0].textContent, /cookies .*Google Analytics/);
  assert.deepEqual(Array.from(page.asked[0].children[1].children, (button) => button.textContent), ["No", "Yes"]);
});

test("Google's cookies from before the question are gone while it is open, and the first page still counts after Yes", () => {
  const page = visit({ area: "site", cookie: "_ga=GA1.1.1.1" });
  assert.deepEqual([page.asked.length, page.cookies.size, page.sent().length], [1, 0, 0]);
  page.answer("Yes");
  assert.equal(events(page, "page_view").length, 1);
});

test("a No in another tab stops this one, and Global Privacy Control wins over an earlier Yes", () => {
  const page = visit();
  page.cookies.set("addone_measure", "no");
  const before = page.sent().length;
  page.press("Check in");
  assert.equal(page.sent().length, before);
  const quiet = visit();
  quiet.cookies.set("addone_measure", "no");
  quiet.cookies.set("_ga", "GA1.1.1.1");
  quiet.comeBack();
  assert.equal(quiet.cookies.has("_ga"), false, "also without an event, once the tab is looked at again");
  const refused = visit({ cookie: "addone_measure=yes", gpc: true });
  refused.press("Check in");
  assert.deepEqual([refused.asked.length, refused.sent().length], [0, 0]);
  refused.window.addoneMeasure.push(["ask"]);
  assert.deepEqual(Array.from(refused.asked[0].children[1].children, (button) => button.textContent), ["OK"]);
});

test("no script of Google's is loaded, and no hit holds the real address", () => {
  const page = visit({ path: "/devices/BOARD-ID/history?token=SECRET&gtm_latency=1" });
  page.window.addoneMeasure.push(["screen", "/devices/[deviceId]/history"]);
  page.press("Check in");
  assert.deepEqual([page.loaded, page.sent().length], [[], 2]);
  for (const hit of page.sent()) {
    assert.equal(hit.dl, "https://app.justadd.one/devices/[deviceId]/history");
    assert.equal(hit.dt, "/devices/[deviceId]/history");
    assert.equal(hit.dr, "https://www.reddit.com");
  }
  page.window.addoneMeasure.push(["screen", "/friends"]);
  assert.equal(events(page, "page_view").at(-1).dr, "https://app.justadd.one");
  assert.doesNotMatch(page.hits.map(({ address }) => decodeURIComponent(address.href)).join(), /BOARD-ID|SECRET|esp32/);
  for (const { address, options } of page.hits) {
    assert.equal(address.origin + address.pathname, "https://www.google-analytics.com/g/collect");
    assert.deepEqual([options.credentials, options.referrerPolicy, options.body], ["omit", "no-referrer", undefined]);
  }
  assert.doesNotMatch(readFileSync(new URL("../web/measure/measure.js", import.meta.url), "utf8"), /googletagmanager|gtag\(|document\.(URL|title)/);
});

test("a visit keeps its ID, ends after half an hour, and goes on where Google's own script began it", () => {
  const page = visit();
  page.press("Check in");
  page.press("Check in");
  const [first, second] = page.sent();
  assert.deepEqual([first._fv, first._ss, second._fv, second._ss], ["1", "1", undefined, undefined]);
  assert.deepEqual([second.cid, second.sid, second.sct], [first.cid, first.sid, "1"]);
  assert.deepEqual([first.npa, first.gcs], ["1", "G101"]);
  page.state.now = 31 * 60_000;
  page.press("Check in");
  const third = page.sent().at(-1);
  assert.deepEqual([third.cid, third._ss, third.sct, third._fv], [first.cid, "1", "2", undefined]);
  const later = visit();
  later.cookies.set("_ga", "GA1.1.123.456");
  later.cookies.set("_ga_TEST123456", "GS2.1.s1799999000$o3$g1$t1799999900$j60$l0$h0");
  later.press("Check in");
  const [hit] = later.sent();
  assert.deepEqual([hit.cid, hit.sid, hit.sct, hit.seg, hit._ss, hit._fv], ["123.456", "1799999000", "3", "1", undefined, undefined]);
});

test("the time a page was in view is counted when someone leaves it", () => {
  const page = visit();
  page.window.addoneMeasure.push(["screen", "/home"]);
  page.state.now = 12_000;
  page.document.visibilityState = "hidden";
  page.comeBack();
  const last = page.sent().at(-1);
  assert.deepEqual([last.en, last._et, last.seg], ["user_engagement", "12000", "1"]);
  page.state.now = 60_000;
  page.comeBack();
  assert.equal(page.sent().length, 2);
});

test("a fault in the counting never reaches the page", () => {
  const page = visit();
  page.state.blocked = true;
  assert.doesNotThrow(() => page.window.addoneMeasure.push(["event", "setup_done", {}]));
});

test("a press in the app never sends a name, a habit or why someone is reported", () => {
  const page = visit();
  page.window.addoneMeasure.push(["screen", "/home"]);
  for (const label of ["Check in", "Unfollow Dana Fox", "Dana Fox, @dana, Evening Run", "Evening Run", "Add a board \u{F0142}"]) page.press(label);
  assert.deepEqual(Array.from(events(page, "press"), (entry) => entry["ep.label"]), ["Check in", "Unfollow …", "(other)", "(other)", "Add a board"]);
  page.window.addoneMeasure.push(["screen", "/community/report"]);
  page.press("Spam");
  assert.equal(events(page, "press").at(-1)["ep.label"], "(other)");
});

test("addresses go out as the page's pattern, with only the campaign words", () => {
  const page = visit({ area: "site", path: "/?utm_source=reddit&utm_campaign=dana%40a.co&token=SECRET" });
  const text = JSON.stringify(page.sent());
  assert.match(text, /utm_source=reddit/);
  assert.doesNotMatch(text, /SECRET|q=secret|dana|esp32/);
  assert.match(text, /"dr":"https:\/\/www\.reddit\.com"/);
});

test("the privacy page and the terms in the app say what is counted", () => {
  const source = readFileSync(new URL("../app/privacy.tsx", import.meta.url), "utf8").replace(/\s+/g, " ");
  assert.match(source, /count visits and button presses with Google Analytics/);
  assert.doesNotMatch(source, /has no analytics/);
  const terms = readFileSync(new URL("../app/terms.tsx", import.meta.url), "utf8").replace(/\s+/g, " ");
  assert.match(terms, /use Google Analytics to count visits and button presses/);
});

test("a No stops counting even when the browser refuses to save it", () => {
  const page = visit();
  page.window.addoneMeasure.push(["screen", "/home"]);
  page.window.addoneMeasure.push(["ask"]);
  page.state.refuseCookies = true;
  assert.throws(() => page.answer("No"), /SecurityError/);
  const before = page.sent().length;
  page.press("Check in");
  page.window.addoneMeasure.push(["screen", "/friends"]);
  assert.equal(page.sent().length, before);
  assert.equal(page.asked.length, 0);
});

test("after a No in another tab, a new screen tells Google nothing at all", () => {
  const page = visit();
  page.window.addoneMeasure.push(["screen", "/home"]);
  const before = page.sent().length;
  page.cookies.set("addone_measure", "no");
  page.window.addoneMeasure.push(["screen", "/friends"]);
  assert.equal(page.sent().length, before);
});

test("a No is saved even when Google's cookies can't be deleted", () => {
  const page = visit();
  page.window.addoneMeasure.push(["ask"]);
  page.cookies.set("_ga", "GA1.1.1.1");
  page.state.refuseDeleting = true;
  page.answer("No");
  assert.equal(page.cookies.get("addone_measure"), "no");
});

test("a button that shows a name never sends it, even when the name is one of our words", () => {
  const page = visit();
  page.press("History");
  page.press("History", { measurePrivate: "" });
  assert.deepEqual(events(page, "press").map((hit) => hit["ep.label"]), ["History", "(other)"]);
  const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  for (const [file, count] of [["components/community/people-cards.tsx", 2], ["components/board/small-boards.tsx", 1], ["components/community/community-ui.tsx", 2], ["components/setup/setup-flow.tsx", 1], ["components/settings/device-settings-scaffold.tsx", 2]])
    assert.equal(read(file).split("HOLDS_A_NAME").length - 2, count, file);
  assert.match(read("lib/measure.web.ts"), /HOLDS_A_NAME = \{ dataSet: \{ measurePrivate: "" \} \}/);
});

test("only the time while counting is on counts as time in view", () => {
  const page = visit({ cookie: "" });
  page.press("Check in");
  page.state.now = 20_000;
  page.answer("Yes");
  assert.deepEqual([page.sent()[0]._et, page.sent()[0].seg], [undefined, "0"], "before the first answer");
  page.window.addoneMeasure.push(["ask"]);
  page.answer("No");
  page.state.now = 60_000;
  page.window.addoneMeasure.push(["ask"]);
  page.answer("Yes");
  page.state.now = 62_000;
  page.press("Check in");
  const last = page.sent().at(-1);
  assert.deepEqual([last._et, last.seg], ["2000", "0"], "between a No and a Yes");
});
