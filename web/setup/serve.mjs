#!/usr/bin/env node
// Serves web/setup/dist on http://localhost only, with the headers the hosted
// page should carry (design 3.5). For local checks; not a production server.
//
//   node web/setup/build.mjs && node web/setup/serve.mjs [port]
//   open http://127.0.0.1:5174/?fake=board

import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { setupCsp, validateSetupConfig } from "./config.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "dist");
const PORT = Number(process.argv[2] ?? process.env.PORT ?? 5174);
const TYPES = {
  ".bin": "application/octet-stream",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webp": "image/webp",
};
if (!existsSync(ROOT)) {
  console.error("Build the page first: node web/setup/build.mjs");
  process.exit(1);
}

// The Supabase origin the build was made for (dist/config.json).
function builtOrigin() {
  try {
    return validateSetupConfig(JSON.parse(readFileSync(path.join(ROOT, "config.json"), "utf8")), { allowProduction: true }).origin;
  } catch {
    return null;
  }
}

const HEADERS = {
  "Content-Security-Policy": setupCsp(builtOrigin(), { frameAncestors: true }),
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "serial=(self)",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  let decoded;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    response.writeHead(400, HEADERS).end("Bad request");
    return;
  }
  let file = path.normalize(path.join(ROOT, decoded));
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
    response.writeHead(403).end();
    return;
  }
  if (existsSync(file) && statSync(file).isDirectory()) file = path.join(file, "index.html");
  if (!existsSync(file)) {
    response.writeHead(404, HEADERS).end("Not found");
    return;
  }
  response.writeHead(200, { ...HEADERS, "Cache-Control": "no-cache", "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" });
  createReadStream(file).pipe(response);
}).on("error", (error) => {
  if (error.code !== "EADDRINUSE") throw error;
  console.error(`Port ${PORT} is taken. Perhaps this page still runs in another window: press Ctrl+C there, or choose another port: node web/setup/serve.mjs 5175`);
  process.exit(1);
}).listen(PORT, "127.0.0.1", () => {
  console.log(`setup page on http://127.0.0.1:${PORT}/  (practice board: http://127.0.0.1:${PORT}/?fake=board)`);
});
