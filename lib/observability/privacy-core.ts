// What may leave the app in an error report. Pure: tested in tests/problem-report.test.mjs.
// An error report holds the message, where it happened and the app version. Never an
// email address, a token, a board or account id, a name or the words of a habit.

type Rule = [RegExp, string | ((match: string, ...groups: string[]) => string)];

// A quote that is never closed (cut off, or badly written) counts to the end, and an
// apostrophe before a letter belongs to the word. No lookbehind: older Safari can't read it.
const RULES: Rule[] = [
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, "[token]"],
  [/\b(bearer|token|apikey|password|secret)(["']?\s*[:=]?\s*)["']?[^\s"',;)]{6,}/gi, "$1$2[secret]"],
  [/\b(password|secret|token)(["']?\s+is\s+)(?!(?:not|required|expired|invalid|missing|wrong|incorrect|empty|too|already)\b)\S+/gi, "$1$2[secret]"],
  [/[^\s"'<>(),;:=]+@[^\s"'<>(),;:=]+\.[a-z]{2,}/gi, "[email]"],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[id]"],
  [/\bA[OK]_[A-Z0-9_]+/gi, "[board]"],
  // Postgres and JSON errors quote the value they refused, which may be a name.
  [/\)\s*=\s*\([\s\S]*\)|\)\s*=\s*\([\s\S]*/g, ")=(…)"],
  [/(row contains )\([\s\S]*/gi, "$1(…)"],
  [/"(?:\\[\s\S]|[^"])*(?:"|$)/g, '"…"'],
  [/“(?:[^”]|”(?=[\p{L}\p{N}_]))*(?:”|$)/gu, "“…”"],
  [/‘(?:[^’]|’(?=[\p{L}\p{N}_]))*(?:’|$)/gu, "‘…’"],
  [
    /(^|[^\p{L}\p{N}_])'((?:[^']|'(?=[\p{L}\p{N}_]))*)(?:'|$)/gu,
    // "Cannot read property 'days' of undefined" names code, which is what we need to find it.
    (match, before, inside, offset, whole) =>
      /(?:property|reading|evaluating) $/.test(`${String(whole).slice(0, Number(offset))}${before}`) && /^[\w$.]{1,60}$/.test(inside) ? match : `${before}'…'`,
  ],
  [/(https?:\/\/[^\s?#]+)[?#]\S*/gi, "$1"],
  [/\/(u|friends|people|profile)\/@?[^\s/?#"'<>()[\]]+/gi, "/$1/[handle]"],
  [/\b[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}\b/gi, "[device]"],
  // A phone number, however it is spaced. Dates stay.
  [
    /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})?|\+?\(?\d[\d ().\u00a0-]{5,}\d/g,
    (match) => (/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2})?$/.test(match) || match.replace(/\D/g, "").length < (match.startsWith("+") ? 7 : 9) ? match : "[number]"),
  ],
  [/\b\d{6,}\b/g, "[number]"],
];

export function redactText(text: string, limit = 500) {
  let clean = text.slice(0, limit * 4);
  for (const [pattern, replacement] of RULES) clean = clean.replace(pattern, replacement as string);
  return clean.slice(0, limit);
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) return String((error as { message: unknown }).message);
  return String(error);
}

const EXPECTED = [
  // No connection, or the person moved on.
  /network request failed|failed to fetch|fetch failed|networkerror|load failed|timed? ?out|offline|abort|cancell?ed/i,
  // The server's own limits and an ended session. The app has words for these.
  /rate_limited|too many|try again tomorrow|authentication required|jwt expired|not authenticated|invalid refresh token/i,
  /already taken|join_required|a new habit was started/i,
];

// Faults of the server that only sound like a lost connection.
const SERVER_FAULT = /canceling statement|statement timeout|lock timeout|transaction is aborted|connection pool/i;

/** Part of normal use, so nobody has to look at it. */
export function isExpectedFailure(error: unknown) {
  const text = `${error instanceof Error ? error.name : ""} ${messageOf(error)}`;
  return !SERVER_FAULT.test(text) && EXPECTED.some((pattern) => pattern.test(text));
}

// Taps, page addresses and console lines can hold names, so only these steps are kept.
const KEPT_BREADCRUMBS = new Set(["fetch", "xhr", "http", "app.lifecycle", "device.event"]);

interface Breadcrumb {
  category?: string;
  data?: Record<string, unknown>;
  message?: string;
}

export function scrubBreadcrumb<T extends Breadcrumb>(breadcrumb: T): T | null {
  if (!breadcrumb.category || !KEPT_BREADCRUMBS.has(breadcrumb.category)) return null;
  const data: Record<string, unknown> = {};
  for (const key of ["method", "status_code", "url", "state"]) {
    const value = breadcrumb.data?.[key];
    if (value !== undefined) data[key] = typeof value === "string" ? redactText(value) : value;
  }
  return { ...breadcrumb, data, message: undefined };
}

interface ErrorEvent {
  breadcrumbs?: Breadcrumb[];
  contexts?: Record<string, Record<string, unknown> | undefined>;
  exception?: { values?: { value?: string }[] };
  extra?: Record<string, unknown>;
  message?: string;
  request?: { headers?: Record<string, string>; [key: string]: unknown };
  server_name?: string;
  user?: { id?: string | number };
}

/** Of an object added to a report only what the error says is kept: its other fields can be a person's own words. */
function scrubExtra(value: unknown): unknown {
  if (typeof value === "string") return redactText(value, 2000);
  if (typeof value !== "object" || value === null) return value;
  const kept: Record<string, unknown> = {};
  for (const key of ["code", "message", "status"]) {
    const entry = (value as Record<string, unknown>)[key];
    if (typeof entry === "string") kept[key] = redactText(entry);
    else if (typeof entry === "number") kept[key] = entry;
  }
  return kept;
}

/** The last step before an error report is sent. */
export function scrubEvent<T extends ErrorEvent>(event: T): T {
  const agent = event.request?.headers?.["User-Agent"];
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(event.extra ?? {})) extra[key] = scrubExtra(value);
  return {
    ...event,
    breadcrumbs: event.breadcrumbs?.map((entry) => scrubBreadcrumb(entry)).filter((entry) => entry !== null),
    // The name a person gave their phone often holds their own.
    contexts: event.contexts?.device ? { ...event.contexts, device: { ...event.contexts.device, name: undefined } } : event.contexts,
    exception: event.exception && {
      ...event.exception,
      values: event.exception.values?.map((entry) => ({ ...entry, value: entry.value === undefined ? undefined : redactText(entry.value) })),
    },
    extra,
    message: event.message === undefined ? undefined : redactText(event.message),
    // The page address can hold a person's handle or a board's id.
    request: agent ? { headers: { "User-Agent": agent } } : undefined,
    server_name: undefined,
    user: event.user?.id === undefined ? undefined : { id: event.user.id },
  };
}
