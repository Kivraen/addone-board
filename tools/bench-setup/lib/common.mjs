// Shared helpers for the bench kit: flags, the PASS/FAIL report, the result
// file, and operator prompts. Node built-ins only.
//
// Secrets rule: nothing here ever receives a Wi-Fi password, claim token,
// key, nonce, code, pair_id or a sealed body. Result files hold statuses,
// error names, timings and public board facts (uid, firmware version) only.

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const KIT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_ROOT = path.resolve(KIT_DIR, "..", "..");
export const RESULTS_DIR = path.join(KIT_DIR, "results");

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --name value, --name=value, --flag. Positional words go to `_`.
export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      out._.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    if (eq > 0) {
      out[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
      out[arg.slice(2)] = argv[i + 1];
      i += 1;
    } else {
      out[arg.slice(2)] = true;
    }
  }
  return out;
}

export function intArg(args, name, fallback) {
  if (args[name] === undefined || args[name] === true) return fallback;
  const value = Number.parseInt(String(args[name]), 10);
  if (!Number.isFinite(value)) throw new Error(`--${name} must be a number`);
  return value;
}

// The PASS/FAIL lines and the result file of one run.
export class Report {
  constructor(tool, check, context = {}) {
    this.data = {
      tool,
      check,
      started_at: new Date().toISOString(),
      node: process.version,
      ...context,
      board: {},
      steps: [],
      timings_ms: {},
      notes: [],
    };
    this.failed = 0;
    this.passed = 0;
    this.manual = 0;
  }

  board(facts) {
    Object.assign(this.data.board, facts);
  }

  // `detail` must be built from statuses, error names and timings only.
  check(name, pass, detail = "", extra = {}) {
    if (pass) this.passed += 1;
    else this.failed += 1;
    console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
    this.data.steps.push({ name, result: pass ? "pass" : "fail", detail, ...extra });
    return pass;
  }

  // An answer the operator gave (what they saw on the LEDs, and so on).
  manualAnswer(name, answer, extra = {}) {
    this.manual += 1;
    console.log(`NOTE  ${name}: ${answer}`);
    this.data.steps.push({ name, result: "manual", answer, ...extra });
  }

  info(text) {
    console.log(`      ${text}`);
  }

  note(text) {
    this.data.notes.push(text);
    console.log(`      ${text}`);
  }

  timing(name, ms) {
    this.data.timings_ms[name] = Math.round(ms);
  }

  // Writes results/<check>-<time>.json and returns its path.
  save() {
    this.data.finished_at = new Date().toISOString();
    this.data.summary = { passed: this.passed, failed: this.failed, manual: this.manual };
    mkdirSync(RESULTS_DIR, { recursive: true });
    const stamp = this.data.started_at.replace(/[:.]/g, "-");
    const file = path.join(RESULTS_DIR, `${this.data.tool}-${this.data.check}-${stamp}.json`);
    writeFileSync(file, `${JSON.stringify(this.data, null, 2)}\n`, "utf8");
    console.log(`\n${this.passed} passed, ${this.failed} failed, ${this.manual} noted. Result file: ${path.relative(process.cwd(), file)}`);
    return file;
  }
}

// One reader for stdin, so typed and piped answers both work and a hidden
// prompt (password) does not echo on a terminal.
class Operator {
  constructor() {
    this.lines = [];
    this.waiters = [];
    this.partial = "";
    this.hidden = false;
    this.hiddenBuffer = "";
    this.started = false;
    this.ended = false;
  }

  start() {
    if (this.started) return;
    this.started = true;
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => this.onData(chunk));
    process.stdin.on("end", () => {
      this.ended = true;
      if (this.partial) this.push(this.partial);
      this.partial = "";
      while (this.waiters.length) this.waiters.shift()(null);
    });
  }

  onData(chunk) {
    if (this.hidden) {
      for (const ch of chunk) {
        if (ch === "\u0003") {
          process.stdout.write("\n");
          process.exit(130);
        }
        if (ch === "\r" || ch === "\n") {
          const value = this.hiddenBuffer;
          this.hiddenBuffer = "";
          this.hidden = false;
          if (process.stdin.isTTY) process.stdin.setRawMode(false);
          process.stdout.write("\n");
          this.push(value);
          return;
        }
        if (ch === "\u007f" || ch === "\b") this.hiddenBuffer = this.hiddenBuffer.slice(0, -1);
        else this.hiddenBuffer += ch;
      }
      return;
    }
    const text = this.partial + chunk;
    const parts = text.split(/\r?\n/);
    this.partial = parts.pop();
    for (const line of parts) this.push(line);
  }

  push(line) {
    if (this.waiters.length) this.waiters.shift()(line);
    else this.lines.push(line);
  }

  nextLine() {
    this.start();
    process.stdin.resume();
    if (this.lines.length) return Promise.resolve(this.lines.shift());
    if (this.ended) return Promise.resolve(null);
    return new Promise((resolve) => this.waiters.push(resolve)).then((line) => {
      process.stdin.pause();
      return line;
    });
  }

  async ask(question) {
    process.stdout.write(`\n>>> ${question} `);
    const line = await this.nextLine();
    if (line === null) throw new Error("no more answers on stdin");
    if (!process.stdin.isTTY) process.stdout.write(`${line}\n`);
    return line.trim();
  }

  async askHidden(question) {
    process.stdout.write(`\n>>> ${question} (typing is hidden) `);
    this.start();
    if (process.stdin.isTTY && !this.lines.length) {
      this.hidden = true;
      process.stdin.setRawMode(true);
    }
    const line = await this.nextLine();
    if (line === null) throw new Error("no more answers on stdin");
    if (!process.stdin.isTTY) process.stdout.write("(read from stdin)\n");
    return line;
  }

  async yesNo(question) {
    for (;;) {
      const answer = (await this.ask(`${question} [y/n]`)).toLowerCase();
      if (answer === "y" || answer === "yes") return true;
      if (answer === "n" || answer === "no") return false;
    }
  }

  async enter(instruction) {
    await this.ask(`${instruction}\n    Press Enter when done.`);
  }
}

export const operator = new Operator();

export function stats(values) {
  if (!values.length) return { count: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    count: sorted.length,
    min: Math.round(sorted[0]),
    median: Math.round(sorted[Math.floor(sorted.length / 2)]),
    max: Math.round(sorted[sorted.length - 1]),
    mean: Math.round(sum / sorted.length),
  };
}
