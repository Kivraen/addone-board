// A tiny Supabase client over fetch, for the setup page: email one-time-code
// sign-in, token refresh, sign-out, `rpc` and plain selects. Nothing else.
// The page needs no bundler and its CSP stays `script-src 'self'`.
//
// Endpoints (Supabase Auth / PostgREST, the same ones supabase-js calls):
//   POST /auth/v1/otp                           {email, create_user: true}
//   POST /auth/v1/verify                        {email, token, type}
//   POST /auth/v1/token?grant_type=refresh_token {refresh_token}
//   POST /auth/v1/logout?scope=local
//   POST /rest/v1/rpc/<name>
//   GET  /rest/v1/<table>?<query>
//
// Secrets: the tokens live in the store the page gives it (sessionStorage
// on the public page, the web app's own sign-in when the app serves the page,
// memory in practice mode and tests) and in this closure. They
// are never logged and never put in a URL. The one-time code is sent once
// and not kept.

import { isSignInRefusal } from "../../../lib/auth-fetch";
import { codesComeAgainAt } from "../../../lib/sign-in-codes";
import type { CloudBackend } from "../../../lib/setup/cloud";
import { AUTH_ERRORS } from "./copy";

export interface StoredSession {
  accessToken: string;
  email: string | null;
  // Seconds since the epoch.
  expiresAt: number;
  refreshToken: string;
  // The account as Supabase returned it. Kept only for the web app's store, which needs it.
  user?: Record<string, unknown>;
}

export interface SessionStore {
  // Only for a sign-in shared with the web app, which may be open in another tab.
  // Runs `task` while no other tab renews the sign-in: a refresh token works once.
  exclusive?<T>(task: () => Promise<T>): Promise<T>;
  load(): StoredSession | null;
  // Calls back when another tab signed in, renewed or signed out.
  onOtherTabChange?(cb: () => void): void;
  save(session: StoredSession | null, change?: AuthChange): void;
}

export function memoryStore(): SessionStore {
  let value: StoredSession | null = null;
  return {
    load: () => value,
    save: (next) => {
      value = next;
    },
  };
}

interface StorageLike {
  getItem(key: string): string | null;
  removeItem(key: string): void;
  setItem(key: string, value: string): void;
}

function isStoredSession(value: unknown): value is StoredSession {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.accessToken === "string" &&
    typeof v.refreshToken === "string" &&
    typeof v.expiresAt === "number" &&
    (v.email === null || typeof v.email === "string")
  );
}

export interface SharedSignInHost {
  // Tells the app's other tabs, on the channel its client listens to.
  announce(key: string, message: { event: string; session: unknown }): void;
  // The app's own client takes no lock: when both renew at once, the sign-in service gives both the same new sign-in.
  exclusive<T>(name: string, task: () => Promise<T>): Promise<T>;
  onStorage(cb: (key: string | null) => void): void;
  storage: StorageLike;
}

// Where the web app's client (supabase-js) keeps its sign-in.
export function appSignInKey(supabaseUrl: string): string {
  return `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
}

// The web app's own sign-in, in the format of its client. Only for the copy of this page
// that the app serves on its own address: signing in, renewing and signing out count for both.
export function appSignInStore(host: SharedSignInHost, supabaseUrl: string): SessionStore {
  const key = appSignInKey(supabaseUrl);
  return {
    exclusive: (task) => host.exclusive(`lock:${key}`, task),
    load() {
      try {
        const raw = JSON.parse(host.storage.getItem(key) ?? "null") as Record<string, unknown> | null;
        if (!raw || typeof raw !== "object") return null;
        const user = (typeof raw.user === "object" && raw.user !== null ? raw.user : undefined) as Record<string, unknown> | undefined;
        const session = {
          accessToken: raw.access_token,
          email: typeof user?.email === "string" ? user.email : null,
          expiresAt: raw.expires_at,
          refreshToken: raw.refresh_token,
          user,
        };
        return isStoredSession(session) ? session : null;
      } catch {
        return null;
      }
    },
    onOtherTabChange(cb) {
      host.onStorage((changed) => {
        // null: everything was cleared.
        if (changed === null || changed === key) cb();
      });
    },
    save(session, change) {
      const value = session && {
        access_token: session.accessToken,
        expires_at: session.expiresAt,
        expires_in: Math.max(0, session.expiresAt - Math.floor(Date.now() / 1000)),
        refresh_token: session.refreshToken,
        token_type: "bearer",
        user: session.user ?? null,
      };
      try {
        if (value) host.storage.setItem(key, JSON.stringify(value));
        else host.storage.removeItem(key);
      } catch {
        // Storage full or blocked: the sign-in still works for this page view.
      }
      host.announce(key, { event: !value ? "SIGNED_OUT" : change === "signed_in" ? "SIGNED_IN" : "TOKEN_REFRESHED", session: value });
    },
  };
}

// sessionStorage: this tab only, gone when the tab closes; never localStorage.
export function storageStore(storage: StorageLike, key: string): SessionStore {
  return {
    load() {
      try {
        const raw = storage.getItem(key);
        const parsed: unknown = raw ? JSON.parse(raw) : null;
        return isStoredSession(parsed) ? parsed : null;
      } catch {
        return null;
      }
    },
    save(session) {
      try {
        if (session) storage.setItem(key, JSON.stringify(session));
        else storage.removeItem(key);
      } catch {
        // Storage full or blocked: the sign-in still works for this page view.
      }
    },
  };
}

export class SupabaseError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string | null,
    // The service itself said no, not a proxy or a busy server in front of it.
    public readonly refused = false,
  ) {
    super(message);
    this.name = "SupabaseError";
  }
}

export type AuthErrorKind = "invalid_email" | "wrong_code" | "rate_limited" | "mail_busy" | "mail_failed" | "mail_used_up" | "offline" | "unavailable" | "other";

export function authErrorKind(error: unknown): AuthErrorKind {
  if (!(error instanceof SupabaseError)) return "other";
  const code = (error.code ?? "").toLowerCase();
  const message = error.message.toLowerCase();
  if (error.status === 0) return "offline";
  // Everybody's sign-in mails together are at their limit, or the mail service took no more.
  if (/email rate limit exceeded|error sending .*(email|mail|otp)/.test(message)) return "mail_busy";
  // The server's own sentences (supabase/functions/_shared/sign-in-code.ts), which come with a 429 too.
  if (codesComeAgainAt(message) || /more sign-in codes today/.test(message)) return "mail_used_up";
  if (/send the code/.test(message)) return "mail_failed";
  if (error.status === 429 || /rate_limit/.test(code) || /security purposes|rate limit/.test(message)) return "rate_limited";
  if (code === "otp_expired" || /token has expired or is invalid|invalid otp|otp.*(expired|invalid)/.test(message)) return "wrong_code";
  if (code === "email_address_invalid" || code === "validation_failed" || /email address|invalid format/.test(message)) return "invalid_email";
  if (error.status >= 500) return "unavailable";
  return "other";
}

/** The page's sentence for a sign-in that didn't work. */
export function authErrorText(error: unknown): string {
  const again = error instanceof SupabaseError ? codesComeAgainAt(error.message) : null;
  return again ? `All sign-in codes for today are used up. Try again after ${again}. Your board also works without an account.` : AUTH_ERRORS[authErrorKind(error)];
}

export type AuthChange = "signed_in" | "signed_out" | "expired";

// The signed-in person's names. shown: what others see (profiles.display_name).
export interface OwnName {
  first: string;
  last: string;
  shown: string;
  // The @username, without the @. Empty: none yet.
  username: string;
}

export interface SupabaseLite extends CloudBackend {
  email(): string | null;
  onAuthChange(cb: (change: AuthChange) => void): () => void;
  // null: this account has no profile row.
  ownName(): Promise<OwnName | null>;
  requestCode(email: string): Promise<void>;
  saveOwnName(first: string, last: string): Promise<void>;
  // Only for someone who has none yet. The username they have now: another one, if they chose it
  // elsewhere in the meantime. null: somebody has it, or it is not allowed.
  saveOwnUsername(username: string): Promise<string | null>;
  signOut(): Promise<void>;
  verifyCode(email: string, code: string): Promise<void>;
}

export interface SupabaseLiteOptions {
  anonKey: string;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
  store: SessionStore;
  // Each request gives up after this long and counts as offline.
  timeoutMs?: number;
  url: string;
}

export const REQUEST_TIMEOUT_MS = 20_000;

// Renew this long before the access token runs out.
const REFRESH_MARGIN_S = 60;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function createSupabaseLite(options: SupabaseLiteOptions): SupabaseLite {
  const base = options.url.replace(/\/+$/, "");
  const now = options.now ?? (() => Date.now());
  const listeners = new Set<(change: AuthChange) => void>();
  let session: StoredSession | null = options.store.load();
  let refreshing: Promise<void> | null = null;
  // Counts sign-ins and sign-outs; a renewal is neither.
  let signIn = 0;

  const notify = (change: AuthChange) => {
    signIn += 1;
    for (const cb of [...listeners]) cb(change);
  };
  const setSession = (next: StoredSession | null, change?: AuthChange) => {
    session = next;
    options.store.save(next, change);
    if (change) notify(change);
  };
  // Takes over what another tab stored. Another account is a sign-out first, so that a
  // setup never goes on with the wrong one.
  const followStore = () => {
    const stored = options.store.load();
    if (stored?.refreshToken === session?.refreshToken) return;
    const before = session;
    const sameAccount = before !== null && stored !== null && before.email === stored.email;
    if (before && !sameAccount) {
      session = null;
      notify("signed_out");
    }
    session = stored;
    if (stored && !sameAccount) notify("signed_in");
  };
  options.store.onOtherTabChange?.(followStore);

  async function call(path: string, init: { body?: unknown; method: "GET" | "PATCH" | "POST"; token?: string | null }): Promise<unknown> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      apikey: options.anonKey,
      // A new key (sb_publishable_...) is no login token: apikey only.
      ...(init.token || !options.anonKey.startsWith("sb_") ? { Authorization: `Bearer ${init.token ?? options.anonKey}` } : {}),
    };
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    // A hung request (captive portal, stalled network) ends as "offline".
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? REQUEST_TIMEOUT_MS);
    const offline = (error: unknown) =>
      new SupabaseError(controller.signal.aborted ? "Timed out" : error instanceof Error ? error.message || "Failed to fetch" : "Failed to fetch", 0, null);
    let response: Response;
    let text: string;
    try {
      try {
        response = await options.fetch(`${base}${path}`, {
          body: init.body === undefined ? undefined : JSON.stringify(init.body),
          cache: "no-store",
          credentials: "omit",
          headers,
          method: init.method,
          referrerPolicy: "no-referrer",
          signal: controller.signal,
        });
      } catch (error) {
        throw offline(error);
      }
      try {
        text = await response.text();
      } catch (error) {
        // Cut off halfway: never an empty success. A refusal still counts by its status.
        if (response.ok) throw offline(error);
        text = "";
      }
      if (controller.signal.aborted) throw offline(null);
    } finally {
      clearTimeout(timer);
    }
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        // Half an answer, or a hotel's sign-in page: no success either.
        if (response.ok) throw offline(error);
        parsed = null;
      }
    }
    if (!response.ok) {
      const body = (typeof parsed === "object" && parsed !== null ? parsed : {}) as Record<string, unknown>;
      const pick = (...keys: string[]) => {
        for (const key of keys) if (typeof body[key] === "string" && body[key]) return body[key] as string;
        return null;
      };
      // PostgREST: {code, message}. Auth: {error_code, msg} or {error, error_description}.
      const message = pick("message", "msg", "error_description", "error") ?? `HTTP ${response.status}`;
      const code = pick("error_code", "code");
      throw new SupabaseError(message, response.status, code, isSignInRefusal(response.status, parsed));
    }
    return parsed;
  }

  function adopt(data: unknown, email: string | null): StoredSession {
    const d = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
    if (typeof d.access_token !== "string" || typeof d.refresh_token !== "string") {
      throw new SupabaseError("The sign-in answer was incomplete.", 500, null);
    }
    const expiresIn = typeof d.expires_in === "number" ? d.expires_in : 3600;
    const expiresAt = typeof d.expires_at === "number" ? d.expires_at : Math.floor(now() / 1000) + expiresIn;
    const user = (typeof d.user === "object" && d.user !== null ? d.user : {}) as Record<string, unknown>;
    return {
      accessToken: d.access_token,
      email: typeof user.email === "string" ? user.email : email,
      expiresAt,
      refreshToken: d.refresh_token,
      ...(options.store.exclusive ? { user } : {}),
    };
  }

  function refresh(): Promise<void> {
    if (refreshing) return refreshing;
    const before = session;
    if (!before) return Promise.reject(new SupabaseError("Not signed in.", 401, null));
    const exclusive = options.store.exclusive ?? (<T>(task: () => Promise<T>) => task());
    refreshing = exclusive(async () => {
      if (options.store.exclusive) {
        followStore();
        if (!session) throw new SupabaseError("Not signed in.", 401, null);
        // Another tab renewed it while this one waited.
        if (session.refreshToken !== before.refreshToken) return;
      }
      const current = session ?? before;
      try {
        const data = await call("/auth/v1/token?grant_type=refresh_token", { body: { refresh_token: current.refreshToken }, method: "POST" });
        // The app takes no lock: it may have signed out or in while the answer was on its way.
        if (options.store.exclusive) followStore();
        if (session === current) setSession(adopt(data, current.email));
      } catch (error) {
        // Refused by the sign-in service: it is over. Anything else (offline, rate limited,
        // a server fault, a web page instead of an answer): keep the sign-in and let the caller retry.
        if (!(error instanceof SupabaseError)) throw error;
        if (error.refused) {
          // The app renewed it meanwhile: the refusal is about the old one.
          if (options.store.exclusive) {
            followStore();
            if (session && session.refreshToken !== current.refreshToken) return;
          }
          if (session === current) setSession(null, "expired");
          throw error;
        }
        if (error.status === 0 || error.status === 429) throw error;
        throw new SupabaseError(`Sign-in service unavailable (${error.status})`, 503, null);
      }
    }).finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  async function authed(path: string, init: { body?: unknown; method: "GET" | "PATCH" | "POST" }): Promise<unknown> {
    if (!session) throw new SupabaseError("Not signed in.", 401, null);
    // A renewal can find that someone else signed in from another tab. What
    // one person asked for is never sent with the next one's sign-in.
    const askedBy = signIn;
    const checkAccount = () => {
      if (session && signIn !== askedBy) throw new SupabaseError("Another account signed in.", 409, null);
    };
    const renew = async () => {
      checkAccount();
      await refresh();
      checkAccount();
      if (!session) throw new SupabaseError("Not signed in.", 401, null);
    };
    if (session.expiresAt - now() / 1000 < REFRESH_MARGIN_S) await renew();
    try {
      return await call(path, { ...init, token: session?.accessToken });
    } catch (error) {
      if (!(error instanceof SupabaseError) || error.status !== 401 || !session) throw error;
      // Expired early or revoked: renew once and try once more. The second
      // try goes to call(), not authed(): a second 401 ends here.
      await renew();
      if (!session) throw error;
      return call(path, { ...init, token: session.accessToken });
    }
  }

  async function select(table: string, query: Record<string, string>): Promise<unknown[]> {
    const search = new URLSearchParams(query).toString();
    const data = await authed(`/rest/v1/${encodeURIComponent(table)}?${search}`, { method: "GET" });
    // An empty answer isn't an empty list: that would read as "you have no such board".
    if (!Array.isArray(data)) throw new SupabaseError("Failed to fetch", 0, null);
    return data;
  }

  // Friends' profiles can be read too, so every profile call names its own row.
  async function ownUserId(): Promise<string> {
    const user = (await authed("/auth/v1/user", { method: "GET" })) as { id?: unknown } | null;
    if (typeof user?.id !== "string" || !user.id) throw new SupabaseError("The account answer was incomplete.", 500, null);
    return user.id;
  }

  return {
    email: () => session?.email ?? null,
    isSignedIn: () => session !== null,
    onAuthChange(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    async ownName() {
      const rows = await select("profiles", { select: "display_name,first_name,last_name,username", user_id: `eq.${await ownUserId()}` });
      const row = rows[0] as { display_name?: unknown; first_name?: unknown; last_name?: unknown; username?: unknown } | undefined;
      if (!row) return null;
      const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
      return { first: text(row.first_name), last: text(row.last_name), shown: text(row.display_name), username: text(row.username) };
    },
    refreshAuth: () => refresh(),
    async requestCode(email: string) {
      const trimmed = email.trim();
      if (!EMAIL_PATTERN.test(trimmed)) throw new SupabaseError("Unable to validate email address: invalid format", 400, "email_address_invalid");
      // As the app: a new email gets an account.
      await call("/auth/v1/otp", { body: { create_user: true, email: trimmed }, method: "POST" });
    },
    async rpc(name: string, args: Record<string, unknown>) {
      return authed(`/rest/v1/rpc/${encodeURIComponent(name)}`, { body: args, method: "POST" });
    },
    async saveOwnName(first: string, last: string) {
      const search = new URLSearchParams({ user_id: `eq.${await ownUserId()}` }).toString();
      await authed(`/rest/v1/profiles?${search}`, { body: { first_name: first, last_name: last }, method: "PATCH" });
    },
    async saveOwnUsername(username: string) {
      const search = new URLSearchParams({ user_id: `eq.${await ownUserId()}`, username: "is.null" }).toString();
      try {
        await authed(`/rest/v1/profiles?${search}`, { body: { username }, method: "PATCH" });
      } catch (error) {
        if (error instanceof SupabaseError && error.code === "23505") return null;
        throw error;
      }
      // A change of no row is no error, so read which one it is now.
      const saved = (await this.ownName())?.username;
      if (!saved) throw new SupabaseError("The username was not saved.", 0, null);
      return saved;
    },
    select,
    async signOut() {
      const current = session;
      setSession(null, "signed_out");
      if (!current) return;
      // This browser only; the phone app stays signed in.
      await call("/auth/v1/logout?scope=local", { method: "POST", token: current.accessToken }).catch(() => undefined);
    },
    async verifyCode(email: string, code: string) {
      const trimmedEmail = email.trim();
      const token = code.replace(/\s+/g, "");
      let lastError: unknown = null;
      // As the app: a new account's first code is a "signup" code.
      for (const type of ["email", "signup"]) {
        try {
          const data = await call("/auth/v1/verify", { body: { email: trimmedEmail, token, type }, method: "POST" });
          setSession(adopt(data, trimmedEmail), "signed_in");
          return;
        } catch (error) {
          lastError = error;
          if (authErrorKind(error) !== "wrong_code") break;
        }
      }
      throw lastError;
    },
  };
}
