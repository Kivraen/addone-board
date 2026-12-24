#!/usr/bin/env node
// Serves the built web app, with its setup page at /setup/, from this computer.
// For trying them without publishing them; not a production server. README.md has the steps.
//
//   node web/app/serve.mjs [port]

import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { webAppCsp } from "./config.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.join(HERE, "dist");
export const TYPES = {
  ".bin": "application/octet-stream",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".webp": "image/webp",
  ".webmanifest": "application/manifest+json",
};

/** The file a path leads to. Screens of the app are not files: they all start from index.html. */
export function resolveFile(pathname, root = APP) {
  const file = path.normalize(path.join(root, pathname));
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  if (existsSync(file) && statSync(file).isFile()) return file;
  if (pathname === "/setup/") return path.join(root, "setup/index.html");
  return path.extname(file) || pathname.startsWith("/setup/") ? null : path.join(root, "index.html");
}

function serve(port) {
  if (!existsSync(path.join(APP, "index.html"))) {
    console.error("Build it first: node web/app/build.mjs");
    process.exit(1);
  }
  const { basePath, measure, origin, reports } = JSON.parse(readFileSync(path.join(APP, "build.json"), "utf8"));
  if (basePath) {
    console.error("Build the app without ADDONE_WEB_BASE_PATH for this server.");
    process.exit(1);
  }
  const shared = { "Cache-Control": "no-cache", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
  const headers = {
    ...shared,
    "Content-Security-Policy": webAppCsp(origin, { frameAncestors: true, measure, reports }),
    "Permissions-Policy": "serial=(self)",
  };

  createServer((request, response) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    } catch {
      response.writeHead(400, shared).end("Bad request");
      return;
    }
    if (pathname === "/setup") {
      response.writeHead(302, { ...shared, Location: "/setup/" }).end();
      return;
    }
    const file = resolveFile(pathname);
    if (!file) {
      response.writeHead(404, shared).end("Not found");
      return;
    }
    response.writeHead(200, { ...headers, "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(response);
  }).listen(port, () => {
    console.log(`On this computer: http://localhost:${port}/  (setup page: http://localhost:${port}/setup/)`);
    for (const address of Object.values(networkInterfaces()).flat()) {
      if (address && address.family === "IPv4" && !address.internal) {
        console.log(`On a phone on the same Wi-Fi: http://${address.address}:${port}/`);
      }
    }
    console.log(`Cloud: ${origin}`);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  serve(Number(process.argv[2] ?? 8090));
}
