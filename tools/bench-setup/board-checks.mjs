#!/usr/bin/env node
// Runs most of Part C of CHECKLIST.md on a board with no account, over its USB
// cable and its own Wi-Fi. The test build (platformio env
// addone-esp32dev-bench) presses its button and reports its lights by itself;
// on the released firmware the script asks a person to press instead.
//
//   node tools/bench-setup/board-checks.mjs --port /dev/cu.usbserial-1 --new newer.bin --crash crash.bin
//
//   --port     the serial port, or a socket (the simulator, firmware/test/sim)
//   --host     where the board's page answers (192.168.4.1, or 127.0.0.1:8041)
//   --dns      where the board answers name lookups (default: --host, port 53)
//   --new      a working firmware file with a higher version
//   --crash    a firmware file that crashes at start, higher than the running one
//   --only     some of: setup,press,day,hotspot,date,files,home,crash,update,fresh
//   --wifi     the name of a 2.4 GHz Wi-Fi to join for `home` (2.1.0 test build);
//              the password is asked for, or taken from WIFI_PASSWORD
//   --home     where the board answers there, if not at its address (127.0.0.1:8050)
//
// It CHANGES the board: a new habit, wrong dates, new firmware. Never run it
// on a board somebody uses.

import { randomUUID } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { lstatSync, readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { crc32 } from "node:zlib";

import { operator, parseArgs, Report, sleep } from "./lib/common.mjs";
import { SerialPort } from "./lib/serial-port.mjs";

const args = parseArgs(process.argv.slice(2));
const STAGES = ["setup", "press", "day", "hotspot", "date", "files", "home", "crash", "update", "fresh"];
const only = typeof args.only === "string" ? args.only.split(",") : STAGES;
if (typeof args.port !== "string" || only.some((name) => !STAGES.includes(name))) {
  console.error(readFileSync(new URL(import.meta.url), "utf8").split("\n\nimport")[0]);
  process.exit(2);
}
const [host, port = "80"] = String(args.host ?? "192.168.4.1").split(":");
const nameServer = String(args.dns ?? `${host}:53`);
const report = new Report("board", only.length === STAGES.length ? "all" : only.join("-"));

// --- The cable --------------------------------------------------------------

// The same interface as SerialPort, over the simulator's socket.
class SocketPort {
  constructor(path) {
    this.listeners = new Set();
    this.socket = net.connect(path);
    let partial = "";
    this.socket.setEncoding("latin1").on("data", (text) => {
      const lines = (partial + text).split("\n");
      partial = lines.pop();
      for (const line of lines) for (const listener of this.listeners) listener(line.replace(/\r/g, ""));
    });
  }
  onLine(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  write(text) {
    this.socket.write(text);
  }
  close() {
    this.socket.destroy();
  }
}

const cable = lstatSync(args.port).isSocket() ? new SocketPort(args.port) : new SerialPort(args.port);
const log = [];
cable.onLine((line) => {
  if (line === null) return;
  log.push(line);
  if (args.log && line) console.log(`      | ${new Date().toISOString().slice(14, 23)} ${line.slice(0, 300)}`);
});

// The first line after `from` that matches, or null.
async function lineAfter(from, match, timeoutMs) {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(50)) {
    const found = log.slice(from).find((line) => (match instanceof RegExp ? match.test(line) : line.includes(match)));
    if (found) return found;
  }
  return null;
}

let commands = 0;
async function command(cmd, fields = {}, timeoutMs = 20_000) {
  const id = `check-${(commands += 1)}`;
  const from = log.length;
  const covered = JSON.stringify({ cmd, id, ...fields }).slice(0, -1);
  const crc = crc32(covered).toString(16).padStart(8, "0");
  cable.write(`${covered},"tx":{"len":${Buffer.byteLength(covered)},"crc32":"${crc}"}}\n`);
  const line = await lineAfter(from, `"id":"${id}"`, timeoutMs);
  // The ports hand over bytes as latin1.
  return line ? JSON.parse(Buffer.from(line.slice(line.indexOf("{")), "latin1").toString()) : null;
}

async function waitForBoard(timeoutMs = 90_000) {
  for (const end = Date.now() + timeoutMs; Date.now() < end; ) {
    const answer = await command("setup_info", {}, 3000);
    if (answer?.ok) return answer.result;
  }
  throw new Error("The board does not answer over the cable.");
}

async function bench(what, ms, more = {}) {
  const from = log.length;
  cable.write(`${JSON.stringify({ bench: what, ...(ms ? { ms } : {}), ...more })}\n`);
  const line = await lineAfter(from, "BENCH {", 5000);
  return line ? JSON.parse(line.slice(line.indexOf("{"))) : null;
}

let testBuild = false;
async function press(ms = 150) {
  if (testBuild) {
    await bench("press", ms);
    await sleep(ms + 400);
  } else {
    await operator.ask(ms > 1000 ? `Hold the button for ${Math.ceil(ms / 1000)} seconds, then press Enter here. ` : "Press the button once, then press Enter here. ");
  }
}

// The lights, once they have stopped changing: 168 "rrggbb".
async function lights() {
  let last = "";
  for (let i = 0; i < 40; i += 1) {
    const now = (await bench("lights"))?.rgb ?? "";
    if (now && now === last) return now.match(/.{6}/g);
    last = now;
    await sleep(300);
  }
  return last.match(/.{6}/g) ?? [];
}
// The five digits (3x5 font, one row down, one column in), or null. The panel
// runs down one column and up the next.
const FONT = ["111101101101111", "010110010010111", "111001111100111", "111001111001111", "101101111001001", "111100111001111", "111100111101111", "111001001001001", "111101111101111", "111101111001111"];
function codeOnLights(cells) {
  const isLit = (row, col) => cells[col * 8 + (col % 2 ? 7 - row : row)] !== "000000";
  let code = "";
  for (let digit = 0; digit < 5; digit += 1) {
    let shape = "";
    for (let i = 0; i < 15; i += 1) shape += isLit(1 + Math.floor(i / 3), 1 + digit * 4 + (i % 3)) ? "1" : "0";
    if (!FONT.includes(shape)) return null;
    code += FONT.indexOf(shape);
  }
  return code;
}
const lit = (cells) => cells.filter((cell) => cell !== "000000").length;
const same = (a, b) => a.length === b.length && a.every((cell, i) => cell === b[i]);

// --- The board's own Wi-Fi page ----------------------------------------------

function call(method, path, { at = { host, port }, body, headers = {}, stopAfter, timeoutMs = 60_000 } = {}) {
  return new Promise((resolve) => {
    const request = http.request(
      { agent: false, headers: { Host: "192.168.4.1", ...(body ? { "Content-Length": body.length } : {}), ...headers }, host: at.host, method, path, port: at.port, timeout: timeoutMs },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk)).on("error", () => {});
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString();
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // a page
          }
          resolve({ json, location: response.headers.location, status: response.statusCode, text });
        });
      },
    );
    request.on("timeout", () => request.destroy()).on("error", (error) => resolve({ json: null, status: 0, text: String(error.code ?? error.message) }));
    if (stopAfter) request.write(body.subarray(0, stopAfter), () => setTimeout(() => request.destroy(), 500));
    else request.end(body);
  });
}
// Asks the board itself for a name, as a phone on its Wi-Fi does.
async function lookUp(name) {
  const resolver = new Resolver({ timeout: 3000, tries: 2 });
  resolver.setServers([nameServer]);
  return resolver.resolve4(name).then((found) => found.join(), (error) => String(error.code));
}
const JSON_TYPE = { "Content-Type": "application/json" };
const FILE_TYPE = { "Content-Type": "application/octet-stream" };
const sendFile = (file, options = {}) => call("POST", "/api/v1/local/update", { body: file, headers: FILE_TYPE, ...options });
const save = (fields) => call("POST", "/api/v1/local/setup", { body: Buffer.from(JSON.stringify(settings(fields))), headers: JSON_TYPE });

const now = () => Math.floor(Date.now() / 1000);
const outcome = (answer) => (answer ? (answer.error ?? "accepted") : "no answer");
const settings = (fields = {}) => ({ day_reset: "00:00", habit_name: "Bench", recipe: "simple", schema_version: 1, timezone: "UTC", utc: now(), ...fields });
const dateOf = (utc) => new Date(utc * 1000).toISOString().slice(0, 10);

let hotspotOpen = false;
async function openHotspot() {
  if (hotspotOpen && (await call("GET", "/api/v1/local/info", { timeoutMs: 4000 })).status === 200) return true;
  await press(5600);
  if (host === "192.168.4.1") await operator.ask("Join the board's Wi-Fi (it starts with AddOne) on this computer, then press Enter here. ");
  for (const end = Date.now() + 40_000; Date.now() < end; await sleep(500)) {
    if ((await call("GET", "/api/v1/local/info", { timeoutMs: 3000 })).status === 200) return (hotspotOpen = true);
  }
  return false;
}
async function closeHotspot() {
  if (!hotspotOpen) return;
  await press(5600);
  hotspotOpen = false;
  await sleep(1500);
}

// --- The checks ---------------------------------------------------------------

let day = now();  // what the board was last told

async function setUp(fields = {}) {
  day = fields.utc ?? now();
  return command("setup_local", settings(fields));
}

const checks = {
  async setup() {
    const startedAt = Date.now();
    const answer = await setUp({ confirm_date: true });
    report.timing("setup_local", Date.now() - startedAt);
    report.check("C1 the habit is saved over the cable", answer?.ok === true, answer?.error ?? `today ${answer?.result?.today}`);
    const info = await waitForBoard();
    report.check("C1 the board runs with no account", info.standalone === true && info.time_set === true && info.local?.habit_name === "Bench");
    report.check("C1 it is not on any Wi-Fi", info.wifi_connected === false);
  },
  async press() {
    const before = testBuild ? await lights() : [];
    await press();
    if (!testBuild) return report.manualAnswer("C1 today lights", await operator.ask("Did today's light come on? "));
    const on = await lights();
    await press();
    const off = await lights();
    report.check("C1 a press lights today", lit(on) === lit(before) + 1, `${lit(before)} lit, then ${lit(on)}`);
    report.check("C1 a second press puts it out", same(off, before));
  },
  async day() {
    // 20 seconds before midnight, then watch the board turn the page.
    const midnight = Date.UTC(2027, 2, 1) / 1000;
    const answer = await setUp({ confirm_date: true, utc: midnight - 20 });
    report.check("C3 the evening of a day", answer?.result?.today === "2027-02-28", answer?.result?.today);
    await press();
    const evening = testBuild ? await lights() : [];
    await sleep(25_000);
    const next = await setUp({ utc: midnight + 10 });
    report.check("C3 a new day starts at midnight and keeps the last one", next?.ok === true && next.result.today === "2027-03-01", next?.error ?? next?.result.today);
    await press();
    if (testBuild) report.check("C3 a press lights the new day beside it", lit(await lights()) === lit(evening) + 1);
    const india = await setUp({ timezone: "Asia/Kolkata", utc: Date.UTC(2027, 2, 1, 19) / 1000 });
    report.check("C3 a zone older firmware did not know", india?.result?.today === "2027-03-02", india?.result?.today);
    await setUp({ confirm_date: true });
  },
  async hotspot() {
    const kept = testBuild ? await lights() : [];
    report.check("C5 holding the button opens the board's Wi-Fi page", await openHotspot());
    const page = await call("GET", "/");
    report.check("C8 the page loads whole", page.status === 200 && page.text.startsWith("<!doctype html>") && page.text.trimEnd().endsWith("</html>"), `${page.text.length} bytes`);
    const info = await call("GET", "/api/v1/local/info");
    report.check("C8 it knows the board's habit", info.json?.habit_name === "Bench" && info.json?.standalone === true);
    report.check("C8 another web site is refused", (await call("GET", "/api/v1/local/info", { headers: { Host: "evil.example" } })).status === 403);
    report.check("C8 a form from another site is refused", (await call("POST", "/api/v1/local/setup", { body: Buffer.from("{}"), headers: { "Content-Type": "text/plain" } })).status === 415);
    for (const [asked, name] of [["/hotspot-detect.html", "captive.apple.com"], ["/generate_204", "connectivitycheck.gstatic.com"]]) {
      const sent = await call("GET", asked, { headers: { Host: name } });
      report.check(`C8 a phone that asks ${name} is sent to the page`, sent.status === 302 && sent.location === "http://192.168.4.1/", `${sent.status} ${sent.location ?? ""}`);
    }
    const found = await lookUp("captive.apple.com");
    report.check("C8 on the board's Wi-Fi every name is the board", found === "192.168.4.1", found);
    await closeHotspot();
    report.check("C5 holding again closes it", (await call("GET", "/api/v1/local/info", { timeoutMs: 3000 })).status !== 200);
    if (testBuild) report.check("C5 the days are as before", same(await lights(), kept));
    await openHotspot();
    const saved = await save({ habit_name: "Lesen – 読む", recipe: "weekly_goal", weekly_target: 4 });
    hotspotOpen = false;
    report.check("C8 the page changes the habit", saved.status === 200, `${saved.status} ${saved.json?.error ?? ""}`);
    await sleep(2000);
    const after = await waitForBoard();
    report.check("C8 the new habit is on the board", after.local?.habit_name === "Lesen – 読む" && after.local?.weekly_target === 4);
    await setUp();
  },
  async date() {
    await press();
    const before = testBuild ? await lights() : [];
    const back = await setUp({ utc: now() - 40 * 86400 });
    report.check("a date weeks back is asked about", ["date_check", "time_invalid"].includes(back?.error), outcome(back));
    const ahead = await setUp({ utc: now() + 400 * 86400 });
    report.check("a date far ahead is asked about", ahead?.error === "date_check", outcome(ahead));
    const old = await setUp({ confirm_date: true, utc: Date.UTC(2020, 5, 1) / 1000 });
    report.check("a date before this firmware is refused", old?.error === "time_invalid", outcome(old));
    if (testBuild) report.check("the days stay", same(await lights(), before));
    const forced = await setUp({ confirm_date: true, utc: now() + 400 * 86400 });
    const undone = await setUp();
    report.check("a wrong date said to be right can be undone", forced?.ok === true && undone?.ok === true, undone?.error ?? "");
    if (testBuild) report.check("and the days are back", same(await lights(), before));
    if (testBuild) {
      for (const days of [10, 2000]) {
        await bench("clock_back", 0, { days });
        await sleep(1500);
        report.check(`C16 a clock ${days} days behind: the board asks for the time`, (await command("setup_info"))?.result?.time_set === false && !same(await lights(), before));
        await press();
        await setUp();
        await sleep(1500);
        report.check("C16 after the next save the days are as before, and the press did not count", same(await lights(), before));
      }
    }
    await press();
  },
  async files() {
    const good = args.new ? readFileSync(args.new) : null;
    const before = (await waitForBoard()).firmware_version;
    await openHotspot();
    const refused = async (name, file, error) => {
      const answer = await sendFile(file);
      report.check(`C10 ${name} is refused`, answer.status >= 400 && answer.json?.error === error, `${answer.status} ${answer.json?.error}`);
    };
    await refused("a file that is no firmware", Buffer.alloc(200_000, 0x41), "not_firmware");
    if (good) {
      const cut = good.subarray(0, Math.floor(good.length / 2));
      await refused("half a firmware file", cut, "damaged");
      const broken = Buffer.from(good);
      broken[Math.floor(good.length / 2)] ^= 1;
      await refused("a file with one bit changed", broken, "damaged");
      const mark = Buffer.from(good);
      const at = mark.indexOf("ADDONE-FIRMWARE|addone-v1|");
      mark.write("ADDONE-FIRMWARE|addone-v9|", at);
      await refused("a file for other hardware", mark, "wrong_board");
      await sendFile(good, { stopAfter: 300_000 });
      await sleep(2000);
      const again = await sendFile(good);
      report.check("C11 a sender that vanished halfway does not block the next", again.status === 200 && /^\d{5}$/.test(again.json?.code ?? ""), `${again.status} ${again.json?.error ?? ""}`);
      if (again.status === 200) {
        // A hold does not drop a file that waits, and a press installs it.
        await sleep(185_000);  // it is dropped after 3 minutes
        await closeHotspot();
      }
    }
    report.check("C10 the board still runs its own version", (await waitForBoard()).firmware_version === before, before);
  },
  // C12, the web app on the home network.
  async home() {
    if (typeof args.wifi !== "string") return report.info("home: skipped, no --wifi");
    if (!testBuild) return report.info("home: skipped, it reads the code from the lights of a test build");
    await setUp();
    const alone = (await command("setup_home"))?.result;
    report.check("C12 without a Wi-Fi there is no address and no key", alone?.network === "" && alone?.address === "" && alone?.key === "", alone?.name);
    const joinWith = (wifi_ssid, wifi_password) => command("setup_provision", {
      claim_token: "addone-home-network",
      hardware_profile_hint: null,
      onboarding_session_id: randomUUID(),
      schema_version: 1,
      wifi_password,
      wifi_ssid,
    });
    const badFrom = log.length;
    await joinWith("BadAddOneTest", "no-such-network");
    report.check("C12 a Wi-Fi that is not there: the board says so", (await lineAfter(badFrom, '"event":"wifi_failed"', 90_000)) !== null);
    report.check("C12 and it goes on with the habit", (await lineAfter(badFrom, "State -> Tracking", 60_000)) !== null);
    report.check("C12 it keeps nothing of that Wi-Fi", (await command("setup_home"))?.result?.network === "");
    // The setup page's list; the simulated board has no radio to look with.
    const scan = await command("setup_scan", {}, 20_000);
    report.check("C12 it lists the networks near it, and goes on with the habit", (scan?.ok || scan?.error === "scan_failed") && (await waitForBoard()).state === "Tracking", scan?.ok ? `${scan.result.networks.length} found` : "no list");
    const password = process.env.WIFI_PASSWORD ?? (await operator.askHidden(`Password of ${args.wifi}:`));
    const from = log.length;
    const joining = await joinWith(args.wifi, password);
    report.check("C12 the board takes the Wi-Fi", joining?.ok === true, joining?.error ?? "");
    const line = await lineAfter(from, "Home network: http://", 90_000);
    const [, name, address] = /http:\/\/(\S+) or http:\/\/(\S+)/.exec(line ?? "") ?? [];
    report.check("C12 it joins and opens its page there", Boolean(address), `${name} ${address}`);
    if (!address) return;
    const [homeHost, homePort = "80"] = String(args.home ?? address).split(":");
    const at = { host: homeHost, port: homePort };
    let key = null;
    const ask = (path, body, headers = {}) =>
      call(body ? "POST" : "GET", path, {
        at,
        ...(body ? { body: Buffer.from(JSON.stringify(body)) } : {}),
        headers: { Host: address, ...(body ? JSON_TYPE : {}), ...(key ? { "X-AddOne-Key": key } : {}), ...headers },
        timeoutMs: 10_000,
      });
    const page = await ask("/");
    report.check("C12 the page loads whole", page.status === 200 && page.text.trimEnd().endsWith("</html>"), `${page.text.length} bytes`);
    report.check("C12 it answers to its name", (await ask("/", null, { Host: name })).status === 200, name);
    report.check("C12 another web site is refused", (await ask("/", null, { Host: "evil.example" })).status === 403);
    report.check("C12 a new browser sees nothing", (await ask("/api/v1/home/board")).status === 401);
    report.check("C12 no firmware file from here", (await ask("/api/v1/local/update", {})).status === 404);
    const before = await lights();
    await ask("/api/v1/home/connect", {});
    const code = codeOnLights(await lights());
    report.check("C12 the lights show a code", code !== null, code ?? "unreadable");
    const wrong = await ask("/api/v1/home/code", { code: code === "00000" ? "11111" : "00000" });
    report.check("C12 a wrong code is refused", wrong.status === 403);
    key = (await ask("/api/v1/home/code", { code })).json?.key ?? null;
    report.check("C12 the right one connects the browser", /^[0-9a-f]{32}$/.test(key ?? ""));
    report.check("C12 the habit is back on the lights", same(await lights(), before));
    const board = (await ask("/api/v1/home/board")).json;
    report.check("C12 the page knows the board", board?.habit_name === "Bench" && /^\d{4}-/.test(board?.today ?? ""), board?.today);
    if (!board?.today) return;
    const done = (state) => (parseInt(state.days.slice(0, 2), 16) & 1) === 1;
    const changed = (await ask("/api/v1/home/day", { date: board.today, done: !done(board) })).json;
    report.check("C12 a day changed in the browser changes the board", done(changed) !== done(board) && !same(await lights(), before));
    await press();
    await sleep(1000);
    report.check("C12 a press shows in the browser", done((await ask("/api/v1/home/board")).json) === done(board) && same(await lights(), before));
    const look = (await ask("/api/v1/home/look", { ambient_auto: false, brightness: 20, palette: "ice" })).json;
    report.check("C12 the look changes", look?.palette === "ice" && look?.brightness === 20);
    await ask("/api/v1/home/look", { ambient_auto: board.ambient_auto, brightness: board.brightness, palette: board.palette });
    const cable = (await command("setup_home"))?.result;
    report.check("C12 the cable gives the address and a key", cable?.name === name && cable?.address === address && /^[0-9a-f]{32}$/.test(cable?.key ?? ""));
    const own = key;
    key = cable?.key;
    report.check("C12 that key opens the board without a code", (await ask("/api/v1/home/board")).json?.browsers === 2);
    key = own;
    const dropFrom = log.length;
    await bench("drop");
    report.check("C12 it loses the Wi-Fi and comes back by itself", (await lineAfter(dropFrom, "Home network: http://", 180_000)) !== null);
    report.check("C12 the browser is still connected", (await ask("/api/v1/home/board")).status === 200);
    await openHotspot();
    const info = (await call("GET", "/api/v1/local/info")).json;
    report.check("C12 the hotspot page shows the address", info?.home?.name === name && info?.home?.address === address);
    const left = await call("POST", "/api/v1/local/forget-wifi", { body: Buffer.from("{}"), headers: JSON_TYPE });
    await closeHotspot();
    report.check("C12 the Wi-Fi is forgotten", left.status === 200 && (await waitForBoard()).wifi_connected === false);
  },
  async crash() {
    if (!args.crash) return report.info("crash: skipped, no --crash file");
    const before = (await waitForBoard()).firmware_version;
    await press();
    const days = testBuild ? await lights() : [];
    await openHotspot();
    const answer = await sendFile(readFileSync(args.crash));
    report.check("C11 the crashing file is taken", answer.status === 200, answer.json?.error ?? answer.json?.version);
    if (answer.status !== 200) return;
    await sleep(1500);
    const from = log.length;
    await press();
    hotspotOpen = false;
    report.check("C11 it started and crashed", (await lineAfter(from, "BENCH this build crashes on purpose.", 60_000)) !== null);
    await lineAfter(from, /State -> Tracking/, 60_000);
    const info = await waitForBoard();
    report.check("C11 the version before it is back by itself", info.firmware_version === before, info.firmware_version);
    report.check("C11 with the habit", info.local?.habit_name === "Bench");
    if (testBuild) report.check("C11 and the days", same(await lights(), days));
  },
  async update() {
    if (!args.new) return report.info("update: skipped, no --new file");
    const file = readFileSync(args.new);
    const version = /ADDONE-FIRMWARE\|[^|]+\|([^|]+)\|/.exec(file.toString("latin1"))?.[1];
    await setUp();
    await press();
    const before = testBuild ? await lights() : [];
    await openHotspot();
    const startedAt = Date.now();
    const answer = await sendFile(file);
    report.timing("upload", Date.now() - startedAt);
    report.check("C9 a newer file is taken and shows a code", answer.status === 200 && answer.json?.version === version, `${answer.json?.code ?? answer.json?.error}, ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
    if (answer.status !== 200) return;
    await sleep(1500);
    const from = log.length;
    await press();
    hotspotOpen = false;
    await sleep(3000);
    const info = await waitForBoard();
    testBuild = (await bench("lights")) !== null;  // the newer file may not have the test commands
    report.check("C9 the board runs the new version", info.firmware_version === version, info.firmware_version);
    report.check("C9 habit and clock are still there", info.local?.habit_name === "Bench" && info.time_set === true, `time set: ${info.time_set}`);
    report.check("C9 the new version is kept", (await lineAfter(from, "New firmware kept: ESP_OK", 60_000)) !== null);
    if (testBuild) report.check("C9 so are the days", same(await lights(), before));
  },
  async fresh() {
    if (!testBuild) return report.info("fresh: skipped, only the test build can hold its own button");
    await setUp();
    const { firmware_version, hardware_uid, rtc_present } = await waitForBoard();
    const from = log.length;
    await bench("boot_hold", 12_000);
    report.check("C14 held 12 s from power-on: the board starts over", (await lineAfter(from, "Boot-time factory reset requested.", 40_000)) !== null);
    await lineAfter(from, "State -> SetupRecovery", 40_000);
    const info = await waitForBoard();
    report.check("C14 the habit is gone, the version and the board's ID stay", info.standalone === false && info.firmware_version === firmware_version && info.hardware_uid === hardware_uid);
    if (rtc_present) report.check("C14 the clock still runs", info.time_set === true);
    hotspotOpen = true;  // a board without a habit opens its Wi-Fi by itself
    report.check("C14 its Wi-Fi page is open without a button", (await openHotspot()) === true);
    const goal = { recipe: "weekly_goal", weekly_target: 3 };
    const saved = await save(goal);
    hotspotOpen = false;
    report.check("C14 a new habit can be saved there", saved.status === 200, `${saved.status} ${saved.json?.error ?? ""}`);
    await sleep(2000);
    await waitForBoard();
    const later = await setUp({ ...goal, utc: now() + 24 * 86400 });
    report.check("C15 saved again 24 days later, with no day marked", later?.ok === true, later?.error ?? later?.result?.today);
    await press();
    report.check("C15 the wait is no missed week: one light", lit(await lights()) === 1, `${lit(await lights())} lit`);
    await press();
    await setUp();
  },
};

try {
  const info = await waitForBoard();
  if (info.ready_for_tracking) throw new Error("This board is in an account. These checks would change it; use another board.");
  testBuild = (await bench("lights")) !== null;
  report.board({ firmware: info.firmware_version, id: info.hardware_uid, test_build: testBuild });
  console.log(`Board ${info.hardware_uid}, firmware ${info.firmware_version}${testBuild ? ", presses its own button" : ""}\n`);
  for (const name of STAGES) if (only.includes(name)) await checks[name]();
} catch (error) {
  report.check("the run finished", false, error.message);
}
report.save();
cable.close();
process.exit(report.failed ? 1 : 0);
