// The web app's build settings. It signs in to the same Supabase project as the
// setup page, and uses the same config file and the same checks (web/setup/config.mjs):
// the dev project by default, production only with ADDONE_SETUP_ALLOW_PRODUCTION=1.

export { readSetupConfig as readWebAppConfig } from "../setup/config.mjs";

// Empty: the app has its own address, https://app.justadd.one.
export const DEFAULT_BASE_PATH = "";

export function validateBasePath(value) {
  if (!/^(\/[a-z0-9-]+)*$/.test(value)) throw new Error('The base path must be empty or look like "/app", with no slash at the end.');
  return value;
}

// React Native for Web writes its styles into <style> tags, so inline styles are
// allowed. Scripts are not: the page has one external bundle, and the Lottie player
// needs WebAssembly. Photos come from the project's storage and from the person's
// own files (blob:). Live updates use a WebSocket to the same project.
export function webAppCsp(origin, { frameAncestors = false } = {}) {
  const socket = origin.replace(/^http/, "ws");
  const parts = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    `img-src 'self' data: blob: ${origin}`,
    `connect-src 'self' data: blob: ${origin} ${socket}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ];
  if (frameAncestors) parts.push("frame-ancestors 'none'");
  return parts.join("; ");
}
