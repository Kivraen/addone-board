// Google Analytics for the website, the web app and the setup page: makes the one script the page loads
// (measure.js) and says which hosts the page's content security policy has to allow for it.
//
// ADDONE_GA_ID=G-XXXXXXXXXX turns it on for a build. It comes from the environment, never from a file, so
// that a copy of this repository does not count its visitors for us. Without it no page has any analytics.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export function readMeasureId(id = process.env.ADDONE_GA_ID) {
  if (!id?.trim()) return null;
  if (!/^G-[A-Z0-9]{6,14}$/.test(id.trim())) throw new Error("ADDONE_GA_ID must look like G-XXXXXXXXXX.");
  return id.trim();
}

// Google's list for Analytics without its advertising features, without the wildcard for all of google.com.
export const MEASURE_HOSTS = {
  connect: "https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com",
  img: "https://www.googletagmanager.com https://*.google-analytics.com",
  script: "https://www.googletagmanager.com",
};

/** Adds the hosts to a policy that has script-src, img-src and connect-src. */
export function allowMeasuring(policy) {
  let next = policy;
  for (const [kind, hosts] of Object.entries(MEASURE_HOSTS)) {
    const directive = new RegExp(`(^|; )(${kind}-src [^;]*)`);
    if (!directive.test(next)) throw new Error(`The policy has no ${kind}-src to add Google Analytics to.`);
    next = next.replace(directive, `$1$2 ${hosts}`);
  }
  return next;
}

// Where the words of a button stand in the code: label="…", title={busy ? "…" : "…"}, confirm: "…", button("…").
const LABEL = /(?:\b(?:label|title|accessibilityLabel|confirm|cancel|text)(?:=\{|=|:\s*)|\bbutton\(\s*|\blink\(\s*)/g;
const STRING = /"((?:[^"\\\n]|\\.)*)"|`([^`$]{4,})\$\{/g;

/** The words buttons may have, and how those that go on with a name begin. */
export function labelsIn(sources, { wordLists = [] } = {}) {
  const labels = new Set();
  const heads = new Set();
  // A file that holds only the page's own words: every short text in it may be a button.
  for (const list of wordLists) for (const [, text] of list.matchAll(/"([A-Z][^"\\\n]{1,60})"/g)) labels.add(text);
  for (const source of sources) {
    for (const match of source.matchAll(LABEL)) {
      const from = match.index + match[0].length;
      const line = source.slice(from, source.indexOf("\n", from));
      const expression = match[0].endsWith("{") ? line.slice(0, line.indexOf("}") + 1 || undefined) : /^["`]/.test(line) || /\?/.test(line) ? line : "";
      // A plain label="…" is one string; an expression may choose between several.
      const only = match[0].endsWith("=") ? 1 : Infinity;
      let taken = 0;
      for (const [, text, head] of expression.matchAll(STRING)) {
        if (taken++ >= only) break;
        const plain = (text ?? head).replace(/\s+/g, " ");
        if (text !== undefined ? /^[A-Z]/.test(plain) && !/^[A-Z_]*_[A-Z_]*$/.test(plain) && plain.length <= 80 : /^[A-Z][\w ’-]+ $/.test(plain)) (text !== undefined ? labels : heads).add(plain.trim() + (text === undefined ? " " : ""));
      }
    }
  }
  return { heads: [...heads].sort((a, b) => b.length - a.length || (a < b ? -1 : 1)), labels: [...labels].sort() };
}

export function sourcesUnder(folders, pattern = /\.tsx?$/) {
  const files = [];
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (pattern.test(entry.name)) files.push(readFileSync(file, "utf8"));
    }
  };
  folders.forEach(walk);
  return files;
}

/** area: "site", "app" or "setup". `words` from labelsIn, or null where every word on the page is ours. */
export function measureScript({ area, id, words = null }) {
  const config = { area, heads: words?.heads ?? null, home: "justadd.one", id, labels: words?.labels ?? null };
  const code = readFileSync(path.join(HERE, "measure.js"), "utf8").replace("/*CONFIG*/ null", () => JSON.stringify(config));
  return { code, name: `measure-${createHash("sha256").update(code).digest("hex").slice(0, 10)}.js` };
}
