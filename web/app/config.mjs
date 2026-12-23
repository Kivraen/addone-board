// The web app's build settings. It signs in to the same Supabase project as the
// setup page, and uses the same config file and the same checks (web/setup/config.mjs):
// the dev project by default, production only with ADDONE_SETUP_ALLOW_PRODUCTION=1.

import { allowMeasuring } from "../measure/build.mjs";

export { readSetupConfig as readWebAppConfig } from "../setup/config.mjs";

// Empty: the app has its own address, https://app.justadd.one.
export const DEFAULT_BASE_PATH = "";

export function validateBasePath(value) {
  if (!/^(\/[a-z0-9-]+)*$/.test(value)) throw new Error('The base path must be empty or look like "/app", with no slash at the end.');
  return value;
}

// Where this build sends error reports: the public address (DSN) of a Sentry project, or
// nothing. It comes from the environment, never from a file, so that someone else's build
// does not send its errors to us.
export function readErrorReports(dsn = process.env.ADDONE_WEB_SENTRY_DSN) {
  if (!dsn?.trim()) return { dsn: "", origin: null };
  const match = /^https:\/\/[a-z0-9]+@([a-z0-9.-]+\.sentry\.io)\/\d+$/.exec(dsn.trim());
  if (!match) throw new Error("ADDONE_WEB_SENTRY_DSN must look like https://<public key>@<name>.sentry.io/<number>, without a secret.");
  return { dsn: dsn.trim(), origin: `https://${match[1]}` };
}

// React Native for Web writes its styles into <style> tags, so inline styles are
// allowed. Scripts are not: the page has one external bundle, and the Lottie player
// needs WebAssembly. Photos come from the project's storage and from the person's
// own files (blob:). Live updates use a WebSocket to the same project.
// `reports` is where error reports go, or null for none. `measure`: this build counts visits (web/measure).
export function webAppCsp(origin, { frameAncestors = false, measure = false, reports = null } = {}) {
  const socket = origin.replace(/^http/, "ws");
  const parts = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    `img-src 'self' data: blob: ${origin}`,
    `connect-src 'self' data: blob: ${origin} ${socket}${reports ? ` ${reports}` : ""}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ];
  if (frameAncestors) parts.push("frame-ancestors 'none'");
  return measure ? allowMeasuring(parts.join("; ")) : parts.join("; ");
}
