#!/usr/bin/env node
// Checks that links between the Markdown files lead somewhere: the file exists, and
// so does the heading behind a "#". It asks no website, so it never fails because
// somebody else's page is down. It knows the usual ways to write a link, not every one.
//
//   node tools/check-links.mjs

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Code blocks and code in a line can hold brackets that are no links.
const withoutCode = (text) => text.replace(/<!--[\s\S]*?-->/g, (note) => note.replace(/[^\n]/g, "")).replace(/^([ \t]*)(```|~~~)[\s\S]*?^[ \t]*\2.*$/gm, (block) => block.replace(/[^\n]/g, "")).replace(/`[^`\n]*`/g, "``");

// How GitHub names a heading: small letters, no punctuation, spaces become dashes.
function anchorsOf(text) {
  const seen = new Map();
  const anchors = new Set([...text.matchAll(/<[^>]+\s(?:id|name)="([^"]+)"/g)].map((match) => match[1]));
  const lines = text.replace(/^([ \t]*)(```|~~~)[\s\S]*?^[ \t]*\2.*$/gm, "").split("\n");
  for (const line of lines) {
    const title = /^#{1,6}\s+(.+?)\s*#*$/.exec(line)?.[1] ?? /<h[1-6][^>]*>(.*?)<\/h[1-6]>/.exec(line)?.[1];
    if (!title) continue;
    const plain = title.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/<[^>]+>/g, "");
    const slug = plain.toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "").replace(/\s/g, "-");
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    anchors.add(count === 0 ? slug : `${slug}-${count}`);
  }
  return anchors;
}

// A downloaded ZIP has no git: then every Markdown file that is not an installed package.
function markdownFiles() {
  try {
    return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "*.md"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\0");
  } catch {
    return readdirSync(ROOT, { recursive: true }).filter((file) => file.endsWith(".md") && !/(^|[\\/])(node_modules|\.pio)[\\/]/.test(file));
  }
}

const files = markdownFiles()
  .filter((file) => file && !file.includes("/vendor/") && existsSync(path.join(ROOT, file)));
const read = (file) => readFileSync(path.join(ROOT, file), "utf8");
const problems = [];
let checked = 0;

for (const file of files) {
  withoutCode(read(file)).split("\n").forEach((line, index) => {
    const targets = [
      ...line.matchAll(/\]\(<([^>]+)>[^)]*\)/g),
      ...line.matchAll(/\]\(([^)\s<]+)(?:\s+["'(][^)]*)?\)/g),
      ...line.matchAll(/\b(?:href|src)=["']([^"']+)["']/g),
      ...line.matchAll(/^\s{0,3}\[[^\]]+\]:\s+<?([^\s>]+)/g),
    ].map((match) => match[1]);
    for (const target of targets) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue; // another website
      const where = `${file}:${index + 1}`;
      try {
        decodeURIComponent(target);
      } catch {
        problems.push(`${where}  not a valid address: ${target}`);
        continue;
      }
      const [name, anchor] = target.split("#");
      const full = name ? path.resolve(ROOT, name.startsWith("/") ? "." : path.dirname(file), decodeURIComponent(name.split("?")[0]).replace(/^\/+/, "")) : path.join(ROOT, file);
      if (full !== ROOT && !full.startsWith(ROOT + path.sep)) continue; // GitHub's own pages, such as ../../discussions
      checked += 1;
      if (!existsSync(full)) problems.push(`${where}  no such file: ${target}`);
      else if (anchor && full.endsWith(".md") && statSync(full).isFile() && !anchorsOf(readFileSync(full, "utf8")).has(decodeURIComponent(anchor))) {
        problems.push(`${where}  no such heading: ${target}`);
      }
    }
  });
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  console.error(`\n${problems.length} of ${checked} links lead nowhere.`);
  process.exit(1);
}
console.log(`${checked} links in ${files.length} files are fine.`);
