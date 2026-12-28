// Session binding (R2): the setup client tells the cloud which board it is
// setting up, so the cloud can hand a board that has an identity to a new owner.
//
//   read hardware_uid from the board's /info -> (phone back on the internet)
//   bind_device_onboarding_session -> mark_device_onboarding_waiting
//
// This module decides what to do at each step and nothing else. It imports no
// React, Supabase or Expo code, so the decisions are tested with `node --test`.
// The hook in `hooks/use-setup-flow-controller.ts` runs the calls.
//
// Compatibility:
//   - old firmware (no hardware_uid in /info): skip the bind, continue as before.
//   - old backend (no bind RPC): skip the bind, continue as before.
//   - phone still offline, service hiccup or lapsed sign-in after the hotspot:
//     retry quietly; the board waits (`retry / session_not_bound`, every 3 s).
//   - any other bind error: stop with a clear message the user can act on,
//     except in recovery (same owner, no binding needed): log and continue.

export const HARDWARE_UID_PATTERN = /^[A-Z0-9_]{6,40}$/;
export const SESSION_BIND_RETRY_DELAY_MS = 2_000;
// Shorter than the 90 s reconnect timeout, so an offline phone gets the
// specific message rather than the generic "Still waiting".
export const SESSION_BIND_RETRY_WINDOW_MS = 75_000;

export function normalizeHardwareUid(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return HARDWARE_UID_PATTERN.test(trimmed) ? trimmed : null;
}

export function normalizeIdentityScheme(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 40 ? trimmed : null;
}

export type SessionBindPlan =
  | { hardwareUid: string; kind: "bind" }
  | { kind: "skip"; reason: "no_hardware_uid" };

export function planSessionBind(info?: { hardware_uid?: string | null } | null): SessionBindPlan {
  const hardwareUid = normalizeHardwareUid(info?.hardware_uid);
  return hardwareUid ? { hardwareUid, kind: "bind" } : { kind: "skip", reason: "no_hardware_uid" };
}

export interface SessionBindErrorLike {
  code?: string | null;
  message?: string | null;
  status?: number | null;
}

// Retried inside the window: "offline" (the phone has no internet yet),
// "unavailable" (the service answered 5xx/429/408 or a 404 with no PostgREST
// code, e.g. a proxy page), "auth" (the sign-in token lapsed while the phone
// was on the hotspot; the client refreshes it before the next try).
export type SessionBindTransientKind = "offline" | "unavailable" | "auth";

export type SessionBindErrorKind =
  | "missing_rpc"
  | SessionBindTransientKind
  | "bound_to_other_board"
  | "session_inactive"
  | "rejected";

const OFFLINE_MESSAGE_PATTERN =
  /network request failed|network request timed out|timed out|failed to fetch|load failed|fetcherror|aborterror|internet connection appears to be offline|network connection was lost|could not connect to the server|hostname could not be found|network is unreachable/i;
const AUTH_MESSAGE_PATTERN = /authentication required|jwt expired|invalid jwt|jwt.*expired/i;

export function isTransientSessionBindErrorKind(kind: SessionBindErrorKind): kind is SessionBindTransientKind {
  return kind === "offline" || kind === "unavailable" || kind === "auth";
}

export function classifySessionBindError(error: SessionBindErrorLike | null | undefined): SessionBindErrorKind {
  const code = (error?.code ?? "").trim().toUpperCase();
  const message = error?.message ?? "";
  const status = typeof error?.status === "number" ? error.status : null;

  // Only PostgREST's "function not in schema cache" or Postgres's "undefined
  // function" mean an old backend.
  if (code === "PGRST202" || code === "42883") {
    return "missing_rpc";
  }

  if (/already bound to another board/i.test(message)) {
    return "bound_to_other_board";
  }

  if (/no longer active|onboarding session not found/i.test(message)) {
    return "session_inactive";
  }

  if (
    status === 401 ||
    code === "PGRST301" ||
    code === "PGRST303" ||
    code === "42501" ||
    AUTH_MESSAGE_PATTERN.test(message)
  ) {
    return "auth";
  }

  if (status === 0 || OFFLINE_MESSAGE_PATTERN.test(message)) {
    return "offline";
  }

  if (
    status === 408 ||
    status === 429 ||
    (status !== null && status >= 500) ||
    (status === 404 && !code)
  ) {
    return "unavailable";
  }

  return "rejected";
}

export interface SessionBindFailure {
  kind: Exclude<SessionBindErrorKind, "missing_rpc">;
  message: string;
  // Terminal: the session cannot be used again; the user starts setup over.
  // Otherwise the user retries the Wi-Fi step on the same session.
  terminal: boolean;
  title: string;
}

export type SessionBindResult = { ok: true } | { error: SessionBindErrorLike | null; ok: false };

export type SessionBindStep =
  | { action: "continue"; bound: boolean }
  | { action: "retry"; delayMs: number; refreshAuth: boolean }
  | { action: "fail"; failure: SessionBindFailure };

export function sessionBindFailureCopy(kind: SessionBindFailure["kind"]): SessionBindFailure {
  switch (kind) {
    case "offline":
      return {
        kind,
        message: "The phone could not reach AddOne to confirm this board. Check the phone's internet, then try the Wi‑Fi step again.",
        terminal: false,
        title: "Couldn't confirm the board",
      };
    case "unavailable":
      return {
        kind,
        message: "The AddOne service could not be reached to confirm this board. Try the Wi‑Fi step again in a moment.",
        terminal: false,
        title: "Couldn't confirm the board",
      };
    case "auth":
      return {
        kind,
        message: "AddOne could not confirm your sign-in to finish this setup. Try the Wi‑Fi step again.",
        terminal: false,
        title: "Couldn't confirm the board",
      };
    case "bound_to_other_board":
      return {
        kind,
        message: "This setup was started for a different AddOne. Start setup again with the board you want to add.",
        terminal: true,
        title: "Different board",
      };
    case "session_inactive":
      return {
        kind,
        message: "This setup session ended before the board was confirmed. Start setup again.",
        terminal: true,
        title: "Setup expired",
      };
    case "rejected":
      return {
        kind,
        message: "AddOne did not accept this board for setup. Try the Wi‑Fi step again.",
        terminal: false,
        title: "Couldn't confirm the board",
      };
  }
}

export function nextSessionBindStep(result: SessionBindResult, context: { elapsedMs: number }): SessionBindStep {
  if (result.ok) {
    return { action: "continue", bound: true };
  }

  const kind = classifySessionBindError(result.error);
  if (kind === "missing_rpc") {
    return { action: "continue", bound: false };
  }

  if (isTransientSessionBindErrorKind(kind)) {
    if (context.elapsedMs + SESSION_BIND_RETRY_DELAY_MS <= SESSION_BIND_RETRY_WINDOW_MS) {
      return { action: "retry", delayMs: SESSION_BIND_RETRY_DELAY_MS, refreshAuth: kind === "auth" };
    }

    return { action: "fail", failure: sessionBindFailureCopy(kind) };
  }

  return { action: "fail", failure: sessionBindFailureCopy(kind) };
}

// ---------------------------------------------------------------------------
// The loop. The hook supplies the ports; everything else is decided here.
// ---------------------------------------------------------------------------

export interface SessionBindLoopPorts {
  bind: () => Promise<unknown>;
  // A cancelled loop stops at the next await and changes nothing.
  isCancelled: () => boolean;
  // True once the screen has seen the claim (completing or success phase).
  isClaimInProgress: () => boolean;
  log: (event: string, details?: Record<string, unknown>) => void;
  markWaiting: () => Promise<unknown>;
  now: () => number;
  refreshAuth: () => Promise<unknown>;
  refreshSession: () => Promise<{ isExpired?: boolean | null; status?: string | null } | null>;
  sleep: (ms: number) => Promise<unknown>;
}

export type SessionBindLoopOutcome =
  | { kind: "cancelled" }
  | { kind: "bound" }
  | { kind: "unsupported" }
  // The session row already says how it ended; the screen's session effects show it.
  | { kind: "session_settled" }
  // Recovery: the board's own owner needs no binding, so a bind failure never fails it.
  | { failure: SessionBindFailure; kind: "ignored_in_recovery" }
  | { failure: SessionBindFailure; kind: "failed" };

const SETTLED_SESSION_STATUSES = new Set(["claimed", "failed", "expired", "cancelled"]);

function describeError(error: unknown): SessionBindErrorLike {
  if (typeof error !== "object" || error === null) {
    return { message: typeof error === "string" ? error : null };
  }

  const record = error as { code?: unknown; message?: unknown; status?: unknown };
  return {
    code: typeof record.code === "string" ? record.code : null,
    message: typeof record.message === "string" ? record.message : null,
    status: typeof record.status === "number" ? record.status : null,
  };
}

export async function runSessionBindLoop(
  ports: SessionBindLoopPorts,
  options: { flow: "onboarding" | "recovery" },
): Promise<SessionBindLoopOutcome> {
  const startedAtMs = ports.now();
  let authRefreshed = false;

  while (!ports.isCancelled()) {
    let result: SessionBindResult;
    try {
      await ports.bind();
      result = { ok: true };
    } catch (error) {
      result = { error: describeError(error), ok: false };
    }

    if (ports.isCancelled()) {
      return { kind: "cancelled" };
    }

    const step = nextSessionBindStep(result, { elapsedMs: ports.now() - startedAtMs });
    if (step.action === "retry") {
      // Refresh the sign-in at most once per loop: a lasting auth error must
      // not turn into a token refresh every two seconds.
      if (step.refreshAuth && !authRefreshed) {
        authRefreshed = true;
        await ports.refreshAuth().catch(() => undefined);
      }
      await ports.sleep(step.delayMs);
      continue;
    }

    if (step.action === "continue") {
      if (!step.bound) {
        ports.log("session_bind_unsupported");
        return { kind: "unsupported" };
      }

      ports.log("session_bound");
      // Idempotent; the first call may have been made while still offline.
      await ports.markWaiting().catch((error: unknown) => {
        ports.log("mark_waiting_after_bind_failed", { message: describeError(error).message ?? "unknown" });
      });
      return ports.isCancelled() ? { kind: "cancelled" } : { kind: "bound" };
    }

    ports.log("session_bind_failed", {
      detail: result.ok ? null : result.error?.message ?? null,
      kind: step.failure.kind,
    });

    if (options.flow === "recovery") {
      return { failure: step.failure, kind: "ignored_in_recovery" };
    }

    // The board may have finished (or the cloud refused it) meanwhile.
    const refreshed = await ports.refreshSession().catch(() => null);
    if (ports.isCancelled()) {
      return { kind: "cancelled" };
    }

    if (
      (refreshed?.status && SETTLED_SESSION_STATUSES.has(refreshed.status)) ||
      refreshed?.isExpired ||
      ports.isClaimInProgress()
    ) {
      return { kind: "session_settled" };
    }

    return { failure: step.failure, kind: "failed" };
  }

  return { kind: "cancelled" };
}

// Refusals the cloud writes to the session's last_error (see
// device_claim_answer_message in supabase/migrations/20261213103000). The
// server text is shown as is; this adds a plain title.
export type SessionRefusalKind =
  | "owned_by_other_account"
  | "account_registration_limit"
  | "registration_limit"
  | "registration_closed"
  | "firmware_required";

export interface SessionRefusalCopy {
  kind: SessionRefusalKind;
  message: string;
  title: string;
}

const SESSION_REFUSAL_FALLBACK: Record<SessionRefusalKind, Omit<SessionRefusalCopy, "kind">> = {
  account_registration_limit: {
    message: "This account has 5 boards already, or added too many new ones lately. Remove a board in its settings, or wait a few weeks.",
    title: "Board limit reached",
  },
  firmware_required: {
    message: "This board needs current firmware before it can be set up.",
    title: "Firmware update needed",
  },
  owned_by_other_account: {
    message: "This board belongs to another account. The owner can remove it in the app, or you can wipe the board to start fresh.",
    title: "Board belongs to another account",
  },
  // Switched off on the server, for as long as it takes: no "tomorrow".
  registration_closed: {
    message: "New boards cannot be added right now.",
    title: "New boards are paused",
  },
  registration_limit: {
    message: "Too many new boards are being added right now. Try again tomorrow.",
    title: "Too many new boards",
  },
};

export function classifySessionRefusal(lastError?: string | null): SessionRefusalKind | null {
  const text = lastError ?? "";
  if (/belongs to another account|still linked to an earlier setup/i.test(text)) {
    return "owned_by_other_account";
  }

  if (/maximum number of new boards/i.test(text)) {
    return "account_registration_limit";
  }

  if (/new boards cannot be added/i.test(text)) {
    return "registration_closed";
  }

  if (/too many new boards/i.test(text)) {
    return "registration_limit";
  }

  if (/needs current firmware|needs a firmware update/i.test(text)) {
    return "firmware_required";
  }

  return null;
}

export function describeSessionRefusal(lastError?: string | null): SessionRefusalCopy | null {
  const kind = classifySessionRefusal(lastError);
  if (!kind) {
    return null;
  }

  const fallback = SESSION_REFUSAL_FALLBACK[kind];
  const serverText = (lastError ?? "").trim();
  return {
    kind,
    // The server says one thing for two limits; ours names what the person can do about either.
    message: kind === "account_registration_limit" ? fallback.message : serverText || fallback.message,
    title: fallback.title,
  };
}
