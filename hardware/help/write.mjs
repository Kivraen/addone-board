#!/usr/bin/env node
// Puts the help from faults.mjs and the pictures from lights.mjs where people read them: node hardware/help/write.mjs
//   hardware/FIX.md, all of it
//   hardware/README.md, "If something is wrong", between the two comment lines: the first test and the list of signs
//   hardware/images/lights/*.svg
//   the page /fix/ and the list in the agents' guide, where web/site is part of the checkout
// tests/board-help.test.mjs fails when they are out of date.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ASK, GROUPS, LINKS, PROOF, RULES, STOP, TEST, WORDS, symptoms } from "./faults.mjs";
import { PICTURES, draw } from "./lights.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const slug = (title) => title.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-");
const titleOf = (id) => (id === "test" ? TEST.title : symptoms.find((symptom) => symptom.id === id)?.title);

/** Where a [link](place) leads, in FIX.md, in README.md or on the website. */
function target(place, where) {
  if (place.startsWith("see:")) {
    const title = titleOf(place.slice(4));
    if (!title) throw new Error(`No symptom ${place}`);
    return where === "site" ? `#${place.slice(4)}` : `${where === "readme" ? "FIX.md" : ""}#${slug(title)}`;
  }
  if (/^https?:/.test(place)) return place;
  const link = LINKS[place];
  if (!link) throw new Error(`No place ${place}`);
  if (typeof link === "string") return link;
  return where === "site" ? link[1] : where === "fix" && link[0].startsWith("#") ? `README.md${link[0]}` : link[0];
}
const LINK = /\[([^\]]+)\]\(([^)]+)\)/g;

// ---- FIX.md and the guide, in Markdown -------------------------------------------------------------------
const md = (text, where = "fix") => text.replace(LINK, (_, words, place) => `[${words}](${target(place, where)})`);
const mdPicture = (name, width = 233) => `<img src="images/lights/${name}.svg" width="${width}" alt="${PICTURES[name][1]}">`;
const mdPictures = (pictures) => {
  const rows = [];
  for (let i = 0; i < pictures.length; i += 3) rows.push(pictures.slice(i, i + 3));
  return rows.map((row) => `| ${row.map(([, words]) => words).join(" | ")} |\n|${"---|".repeat(row.length)}\n| ${row.map(([name]) => mdPicture(name)).join(" | ")} |`).join("\n\n");
};
const proof = (cause) => (cause.proof === "source" ? `*(from [this page](${cause.source}))*` : `*(${PROOF[cause.proof]})*`);
const mdCause = (cause, i) => `${i + 1}. **${cause.cause}** ${md(cause.check)}${cause.fix ? ` **What to do:** ${md(cause.fix)}` : ""} ${proof(cause)}`;
const mdSymptom = (symptom) => [`### ${symptom.title}`, symptom.say && md(symptom.say), symptom.pictures && mdPictures(symptom.pictures), symptom.causes.map(mdCause).join("\n")].filter(Boolean).join("\n\n");

const counts = Map.groupBy(symptoms.flatMap((symptom) => symptom.causes), (cause) => cause.proof);
const many = (kind) => counts.get(kind)?.length ?? 0;
const total = symptoms.reduce((sum, symptom) => sum + symptom.causes.length, 0);
const points = (list, where) => list.map((point) => `- ${md(point, where)}`).join("\n");
const signs = (where) => GROUPS.map((group) => `- **${group.title}:** ${group.symptoms.map((symptom) => `[${symptom.title}](${target(`see:${symptom.id}`, where)})`).join(" · ")}`).join("\n");

export const fixText = () => `${[
  "# Fix your board",
  "<!-- Written by help/write.mjs from help/faults.mjs. Change the words there. -->",
  "Pick what you see, and find the likely cause, a safe way to check it and the fix. The same is on [the website](https://justadd.one/fix/), which is easier on a phone. The wires have the numbers from [the wiring table](README.md#connect-the-wires).",
  `**${STOP.title}.** ${md(STOP.text)}`,
  `## ${RULES.title}`,
  points(RULES.points),
  `## ${WORDS.title}`,
  points(WORDS.points),
  `## ${TEST.title}`,
  md(TEST.text),
  mdPicture(TEST.picture, 466),
  points(TEST.points),
  "## What do you see?",
  signs("fix"),
  `The most likely cause comes first. **Most of these faults have not happened to a real board yet**, so every line ends with how we know it. Of the ${total} causes, ${many("seen")} were seen on a real board and ${many("simulated")} were tried with the real software on a simulated board. The rest was read in the software, comes from somebody else's page, or was worked out from the wiring. The pictures are drawn from the software, much brighter than a new board.`,
  ...GROUPS.flatMap((group) => [`## ${group.title}`, ...group.symptoms.map(mdSymptom)]),
  `## ${ASK.title}`,
  md(ASK.text),
  ASK.points.map((point, i) => `${i + 1}. ${md(point)}`).join("\n"),
  ASK.after,
].join("\n\n")}\n`;

export const guideText = () => [
  `**${STOP.title}.** ${md(STOP.text, "readme")}`,
  `**${TEST.title}.** ${md(TEST.text, "readme")}`,
  mdPicture(TEST.picture, 466),
  points(TEST.points, "readme"),
  "**What do you see?** Each one leads to its likely causes, a safe check and the fix, in [FIX.md](FIX.md). The same is on [the website](https://justadd.one/fix/), which is easier on a phone.",
  signs("readme"),
].join("\n\n");

// ---- The website, in HTML, with American spelling ------------------------------------------------
const american = (text) => text.replace(/(c)olour/gi, (_, c) => `${c}olor`).replace(/\b(c)entre\b/gi, (_, c) => `${c}enter`);
const escape = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const quotes = (text) => text.replace(/(^|[\s(])"/g, "$1“").replaceAll('"', "”").replaceAll("'", "’");
const plain = (text) => quotes(american(escape(text)));
const html = (text) => {
  // Code waits outside, so its quotes stay as they are and bold can reach over it.
  const code = [];
  return plain(text.replace(/`([^`]+)`/g, (_, inside) => `{${code.push(inside) - 1}}`))
    .replace(LINK, (_, words, place) => `<a href="${target(place, "site")}">${words}</a>`)
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/(?<!\{)\{(\d+)\}/g, (_, i) => `<code>${escape(code[i])}</code>`);
};
const picture = (name, lazy = true) => `<img src="/assets/lights/${name}.svg" width="466" height="206" alt="${american(PICTURES[name][1])}"${lazy ? ' loading="lazy"' : ""}>`;
const pictures = (list) => `<div class="fix-pics">${list.map(([name, words]) => `<figure>${picture(name)}<figcaption>${plain(words)}</figcaption></figure>`).join("")}</div>`;
const cause = (one) => `<details><summary>${html(one.cause)}</summary><div><p>${html(one.check)}</p>${one.fix ? `<p><b>What to do:</b> ${html(one.fix)}</p>` : ""}</div></details>`;
const symptom = (one) => `<section class="fix-one" id="${one.id}"><h3>${plain(one.title)}</h3>${one.say ? `<p>${html(one.say)}</p>` : ""}${one.pictures ? pictures(one.pictures) : ""}
${one.causes.map(cause).join("\n")}
<p class="fix-back"><a href="#see">All signs</a></p></section>`;
const card = (one) => `<li><a href="#${one.id}"${one.card ? ' class="fix-card"' : ""}>${one.card ? picture(one.card).replace(/ alt="[^"]*"/, ' alt=""') : ""}<span>${plain(one.title)}</span></a></li>`;

export const page = () => `<!-- title: Fix your board -->
<!-- Written by hardware/help/write.mjs from hardware/help/faults.mjs. Change the words there. -->
<p class="lead">Pick what you see, and find the likely cause, a safe way to check it and the fix.</p>
<p class="fix-jump"><a href="#see">Go to the signs</a></p>
<div class="fix-stop"><h2>${plain(STOP.title)}</h2><p>${html(STOP.text)}</p></div>
<h2>${plain(RULES.title)}</h2>
<ul>${RULES.points.map((point) => `<li>${html(point)}</li>`).join("\n")}</ul>
<details class="fix-words"><summary>${plain(WORDS.title)}</summary><div>${WORDS.points.map((point) => `<p>${html(point)}</p>`).join("")}</div></details>
<h2 id="test">${plain(TEST.title)}</h2>
<p>${html(TEST.text)}</p>
<div class="fix-test">${picture(TEST.picture, false)}</div>
<ul>${TEST.points.map((point) => `<li>${html(point)}</li>`).join("\n")}</ul>
<h2 id="see">What do you see?</h2>
${GROUPS.map((group) => `<h3 class="fix-group">${plain(group.title)}</h3>\n<ul class="fix-cards">${group.symptoms.map(card).join("\n")}</ul>`).join("\n")}
<p class="fix-note">The pictures are drawn from the board’s software, much brighter than a new board. Most of these faults haven’t happened to a real board yet: we worked them out from the wiring and the software, and tried some on a simulated board. {{if:github}}<a href="{{github}}/blob/main/hardware/FIX.md">The same list on GitHub</a> says for each one how we know it.{{end}}</p>
${GROUPS.map((group) => `<h2>${plain(group.title)}</h2>\n${group.symptoms.map(symptom).join("\n")}`).join("\n")}
<h2>${plain(ASK.title)}</h2>
{{if:github}}<p>${html(ASK.text)}</p>
<ol>${ASK.points.map((point) => `<li>${html(point)}</li>`).join("\n")}</ol>
<p>${html(ASK.after)}</p>{{end}}{{if:early}}<p>Email <a href="mailto:support@justadd.one">support@justadd.one</a>.</p>{{end}}
`;

export const agentsList = () => `<ul>
${GROUPS.map((group) => `<li><b>${plain(group.title)}:</b> ${group.symptoms.map((one) => `<a href="/fix/#${one.id}">${plain(one.title)}</a>`).join(" · ")}</li>`).join("\n")}
</ul>`;

/** The text with everything between the two comment lines replaced. */
export function between(text, inside) {
  const [from, to] = ["<!-- help: written by hardware/help/write.mjs -->", "<!-- /help -->"], start = text.indexOf(from), end = text.indexOf(to);
  if (start < 0 || end < start) throw new Error(`The lines ${from} and ${to} are missing`);
  return `${text.slice(0, start + from.length)}\n${inside}\n${text.slice(end)}`;
}

/** Every file this writes, and what belongs in it. */
export function outputs() {
  const read = (file) => readFileSync(path.join(ROOT, file), "utf8");
  const files = { "hardware/FIX.md": fixText(), "hardware/README.md": between(read("hardware/README.md"), `\n${guideText()}\n`) };
  for (const name of Object.keys(PICTURES)) files[`hardware/images/lights/${name}.svg`] = draw(name);
  if (existsSync(path.join(ROOT, "web/site/pages/agents.html"))) {
    files["web/site/pages/fix.html"] = page();
    files["web/site/pages/agents.html"] = between(read("web/site/pages/agents.html"), agentsList());
  }
  return files;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const lights = path.join(ROOT, "hardware/images/lights");
  mkdirSync(lights, { recursive: true });
  for (const name of readdirSync(lights)) if (!(name.replace(".svg", "") in PICTURES)) rmSync(path.join(lights, name));
  for (const [file, text] of Object.entries(outputs())) writeFileSync(path.join(ROOT, file), text);
}
