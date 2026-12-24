#!/usr/bin/env node
// Builds the web app (the Expo app, for browsers) into web/app/dist/.
//
//   node web/app/build.mjs
//
// Settings: ADDONE_SETUP_CONFIG and ADDONE_SETUP_ALLOW_PRODUCTION as for the setup
// page (web/setup/config.mjs), ADDONE_WEB_BASE_PATH (for example
// "/app") to serve it from a path. ADDONE_APPLE_TEAM_ID adds the file that lets
// https://app.justadd.one/invite open the installed iPhone app.
// ADDONE_WEB_SENTRY_DSN sends error reports to that Sentry project; without it the build sends none.
// ADDONE_GA_ID counts visits and button presses in that Google Analytics stream (web/measure); without it the build counts nothing.
// The output is static. Every unknown path under the base path must serve
// index.html, because the app reads its route from the address.

import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants } from "node:zlib";

import { labelsIn, measureScript, readMeasureId, sourcesUnder } from "../measure/build.mjs";
import { buildPage } from "../setup/build.mjs";
import { DEFAULT_BASE_PATH, readErrorReports, readWebAppConfig, validateBasePath, webAppCsp } from "./config.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../..");
const ICONS = [
  ["assets/branding/app-icon.png", "icons/app-icon.png"],
  ["assets/branding/app-icon-rounded.png", "icons/app-icon-rounded.png"],
];

const START_MARK = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 804 594" fill="white">' +
    [[0, 207], [208, 412], [415, 205], [622, 0]].map(([x, y]) => `<rect x="${x}" y="${y}" width="182" height="182" rx="27"/>`).join("") +
    "</svg>",
)}`;

export function webManifest(basePath) {
  return {
    background_color: "#090A0B",
    description: "Your AddOne habit board, on any phone or computer.",
    display: "standalone",
    icons: [
      { purpose: "any", sizes: "1024x1024", src: `${basePath}/icons/app-icon-rounded.png`, type: "image/png" },
      { purpose: "maskable", sizes: "1024x1024", src: `${basePath}/icons/app-icon.png`, type: "image/png" },
    ],
    id: `${basePath}/`,
    name: "AddOne",
    scope: `${basePath}/`,
    short_name: "AddOne",
    start_url: `${basePath}/`,
    theme_color: "#090A0B",
  };
}

// Apple reads this from /.well-known/apple-app-site-association.
export function appleAppSiteAssociation(teamId) {
  if (!/^[A-Z0-9]{10}$/.test(teamId)) throw new Error("ADDONE_APPLE_TEAM_ID must be Apple's ten-character team ID.");
  return { applinks: { details: [{ appIDs: [`${teamId}.studio.addone`], components: [{ "/": "/invite" }] }] } };
}

// Adds what Expo's generated page lacks. Throws when Expo's page changes shape.
export function finishIndexHtml(html, { basePath, csp, measure = null }) {
  const viewport = /<meta name="viewport"[^>]*>/;
  if (!viewport.test(html) || !html.includes("</head>")) throw new Error("Expo's index.html has changed; check web/app/build.mjs.");
  if (/<script(?![^>]*\bsrc=)[^>]*>/.test(html)) throw new Error("Expo's index.html has an inline script, which the CSP blocks.");
  const head = [
    `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    '<meta name="theme-color" content="#090A0B">',
    '<meta name="color-scheme" content="dark">',
    '<meta name="referrer" content="no-referrer">',
    '<meta name="robots" content="noindex">',
    '<meta name="apple-mobile-web-app-title" content="AddOne">',
    '<meta name="mobile-web-app-capable" content="yes">',
    '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">',
    // Before the app's own script, so that it sees the first screen.
    ...(measure ? [`<script src="${basePath}/${measure}" defer></script>`] : []),
    `<link rel="manifest" href="${basePath}/manifest.webmanifest">`,
    `<link rel="apple-touch-icon" href="${basePath}/icons/app-icon.png">`,
    // The mark in place while the app downloads. The app draws the same one over it (components/app/boot-screen.tsx).
    `<style>#root:empty{background:url("${START_MARK}") center/120px auto no-repeat}</style>`,
    "<style>html,body{background:#090A0B}:focus-visible{outline:2px solid #F9F9F9;outline-offset:2px}input:focus-visible,textarea:focus-visible{outline:none}" +
      // An iPhone zooms the page in when a field's text is under 16 px, and part of the screen ends up outside.
      "@media (pointer:coarse){input:not([autocomplete=one-time-code]),textarea{font-size:16px!important}}</style>",
  ].join("\n    ");
  return html.replace(viewport, head);
}

const COMPRESSED = /\.(css|html|ico|js|json|svg|ttf|wasm|webmanifest)$/;
// Below this the header costs as much as it saves.
const WORTH_COMPRESSING = 1024;

/**
 * Puts a Brotli copy (`name.br`) beside every text, font and WebAssembly file, for the server to send as it is
 * (`precompressed` in deploy/web-app/Caddyfile). About a quarter smaller than what the server can do while someone waits.
 * Runs last: a file changed after this would still be served from its old copy.
 */
export function compressFiles(dir) {
  const written = [];
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    // The firmware files are small, checked by their hash, and fetched once.
    if (!entry.isFile() || !COMPRESSED.test(entry.name) || file.includes(`${path.sep}firmware${path.sep}`)) continue;
    const source = readFileSync(file);
    if (source.length < WORTH_COMPRESSING) continue;
    const params = { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_LGWIN]: 22, [constants.BROTLI_PARAM_SIZE_HINT]: source.length };
    writeFileSync(`${file}.br`, brotliCompressSync(source, { params }));
    written.push(path.relative(dir, `${file}.br`));
  }
  return written;
}

export function buildWebApp(outDir = path.join(HERE, "dist"), { basePath = process.env.ADDONE_WEB_BASE_PATH ?? DEFAULT_BASE_PATH, config = readWebAppConfig(), firmwareDir = process.env.ADDONE_WEB_FIRMWARE_DIR } = {}) {
  validateBasePath(basePath);
  const errorReports = readErrorReports();
  const measureId = readMeasureId();
  rmSync(outDir, { force: true, recursive: true });
  const env = {
    ...process.env,
    ADDONE_WEB_BASE_PATH: basePath,
    // A build never picks up a developer's .env files.
    EXPO_NO_DOTENV: "1",
    EXPO_NO_TELEMETRY: "1",
    EXPO_PUBLIC_WEB_MEASURE: measureId ? "1" : "",
    EXPO_PUBLIC_SENTRY_DSN: errorReports.dsn,
    EXPO_PUBLIC_SUPABASE_ANON_KEY: config.supabaseAnonKey,
    EXPO_PUBLIC_SUPABASE_URL: config.supabaseUrl,
    EXPO_PUBLIC_WEB_SETUP_URL: `${basePath}/setup/`,
  };
  // --clear: Metro caches files with the settings above already written into them.
  const args = ["expo", "export", "--platform", "web", "--clear", "--output-dir", outDir];
  const result = spawnSync("npx", args, { cwd: REPO_ROOT, env, stdio: ["ignore", "ignore", "inherit"] });
  if (result.status !== 0) throw new Error("expo export failed.");

  const indexFile = path.join(outDir, "index.html");
  const csp = webAppCsp(config.origin, { measure: Boolean(measureId), reports: errorReports.origin });
  const words = () => labelsIn(sourcesUnder(["app", "components", "hooks", "lib"].map((folder) => path.join(REPO_ROOT, folder))));
  const measure = measureId && measureScript({ area: "app", id: measureId, words: words() });
  if (measure) writeFileSync(path.join(outDir, measure.name), measure.code, "utf8");
  writeFileSync(indexFile, finishIndexHtml(readFileSync(indexFile, "utf8"), { basePath, csp, measure: measure?.name }), "utf8");
  writeFileSync(path.join(outDir, "manifest.webmanifest"), `${JSON.stringify(webManifest(basePath), null, 2)}\n`, "utf8");
  // publish.sh reads this to send the same policy as a header.
  writeFileSync(path.join(outDir, "build.json"), `${JSON.stringify({ basePath, measure: Boolean(measureId), origin: config.origin, reports: errorReports.origin }, null, 2)}\n`, "utf8");
  mkdirSync(path.join(outDir, "icons"), { recursive: true });
  for (const [from, to] of ICONS) copyFileSync(path.join(REPO_ROOT, from), path.join(outDir, to));
  mkdirSync(path.join(outDir, "vendor"), { recursive: true });
  copyFileSync(
    path.join(REPO_ROOT, "node_modules/@lottiefiles/dotlottie-web/dist/dotlottie-player.wasm"),
    path.join(outDir, "vendor/dotlottie-player.wasm"),
  );
  // The setup page on the app's own address, so that it can use the app's sign-in.
  buildPage(path.join(outDir, "setup"), { appSignIn: true, config, measureId });
  if (firmwareDir) {
    if (!existsSync(path.join(firmwareDir, "latest.json"))) throw new Error(`${firmwareDir} has no latest.json.`);
    cpSync(firmwareDir, path.join(outDir, "setup/firmware"), { recursive: true });
  }
  const teamId = process.env.ADDONE_APPLE_TEAM_ID;
  if (teamId) writeFileSync(path.join(outDir, "apple-app-site-association"), JSON.stringify(appleAppSiteAssociation(teamId)), "utf8");
  rmSync(path.join(outDir, "metadata.json"), { force: true });
  compressFiles(outDir);
  return { basePath, origin: config.origin };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { basePath, origin } = buildWebApp();
  console.log(`web app built for ${basePath}/, cloud ${origin} -> ${path.relative(process.cwd(), path.join(HERE, "dist"))}`);
}
