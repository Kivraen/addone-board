// The setup page's one config file: which Supabase project it signs in to.
//
//   web/setup/setup-config.json   {supabaseUrl, supabaseAnonKey}  (dev default)
//   ADDONE_SETUP_CONFIG=<file>    use another file at build time
//   ADDONE_SETUP_CONFIG=none      no sign-in: every board is set up without an account
//
// Only a public (anon) key is accepted, never a service-role key. The
// production project is refused unless ADDONE_SETUP_ALLOW_PRODUCTION=1 is set
// for that build (AGENTS.md: production changes need the owner's go-ahead).
// The build copies the values to dist/config.json and adds the project's
// origin to the page's CSP connect-src; serve.mjs reads it back for its headers.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { allowMeasuring } from "../measure/build.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_CONFIG_FILE = path.join(HERE, "setup-config.json");
export const PRODUCTION_PROJECT_REF = "ndaxtojifxnvigelapon";

const BASE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self'",
  "CONNECT",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
];

function jwtPayload(token) {
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 3) return null;
  try {
    return JSON.parse(Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
  } catch {
    return null;
  }
}

// Returns {supabaseUrl, supabaseAnonKey, origin}; throws with a plain reason.
export function validateSetupConfig(raw, { allowProduction = false } = {}) {
  if (typeof raw !== "object" || raw === null) throw new Error("The setup config must be a JSON object.");
  const { supabaseAnonKey, supabaseUrl } = raw;
  let url;
  try {
    url = new URL(supabaseUrl);
  } catch {
    throw new Error("supabaseUrl is not a URL.");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error("supabaseUrl must be a bare https:// origin.");
  }
  // A new public key (sb_publishable_...) names no role and no project, so its start is all there is to check.
  const payload = /^sb_publishable_[A-Za-z0-9_-]+$/.test(supabaseAnonKey ?? "") ? { role: "anon" } : jwtPayload(supabaseAnonKey);
  if (!payload) throw new Error("supabaseAnonKey is not a Supabase key.");
  if (payload.role !== "anon") throw new Error(`supabaseAnonKey must be the public anon key (this one is "${payload.role}").`);
  const hostRef = url.hostname.endsWith(".supabase.co") ? url.hostname.split(".")[0] : null;
  if (hostRef && payload.ref && payload.ref !== hostRef) throw new Error("supabaseAnonKey belongs to another project than supabaseUrl.");
  if ((hostRef ?? payload.ref) === PRODUCTION_PROJECT_REF && !allowProduction) {
    throw new Error("This config points at the production project. Set ADDONE_SETUP_ALLOW_PRODUCTION=1 for that build.");
  }
  return { origin: url.origin, supabaseAnonKey, supabaseUrl: url.origin };
}

// null: a page with no sign-in.
export function readSetupConfig(file = process.env.ADDONE_SETUP_CONFIG || DEFAULT_CONFIG_FILE) {
  if (file === "none") return null;
  return validateSetupConfig(JSON.parse(readFileSync(file, "utf8")), { allowProduction: process.env.ADDONE_SETUP_ALLOW_PRODUCTION === "1" });
}

// The page's CSP. `origin` is the Supabase project, or null for none. `measure`: this build counts visits (web/measure).
export function setupCsp(origin, { frameAncestors = false, measure = false } = {}) {
  const connect = origin ? `connect-src 'self' ${origin}` : "connect-src 'self'";
  const parts = BASE_CSP.map((part) => (part === "CONNECT" ? connect : part));
  if (frameAncestors) parts.push("frame-ancestors 'none'");
  return measure ? allowMeasuring(parts.join("; ")) : parts.join("; ");
}
