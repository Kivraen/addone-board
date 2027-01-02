import * as Linking from "expo-linking";
import { Session, User } from "@supabase/supabase-js";
import { useQueryClient } from "@tanstack/react-query";
import { PropsWithChildren, createContext, useContext, useEffect, useMemo, useRef, useState } from "react";

import { ADDONE_PRIVACY_VERSION, ADDONE_TERMS_VERSION } from "@/constants/legal";
import { forgetCheers } from "@/lib/cheer-volley";
import { clearDialogs } from "@/lib/dialog";
import { AppRuntimeMode, appRuntimeMode } from "@/lib/env";
import { keptBoards } from "@/lib/kept-boards-storage";
import { keptFriends } from "@/lib/kept-friends-storage";
import { hasRememberedAnyLegalAcceptance, hasRememberedLegalAcceptance, rememberLegalAcceptance } from "@/lib/legal-acceptance-memory";
import { loadReviewerPreviewEnabled, persistReviewerPreviewEnabled } from "@/lib/reviewer-access";
import { resetSampleProfile } from "@/lib/sample-profile";
import { analytics, failures, syncObservabilityIdentity } from "@/lib/observability";
import { forgetThisPhone } from "@/lib/notifications";
import { getSupabaseClient, readStoredSession } from "@/lib/supabase";
import { clearReturnPath } from "@/lib/return-path";
import { withReadLimit } from "@/lib/read-limit";
import { recoverStoredSession } from "@/lib/stored-session";
import { webAppAddress } from "@/lib/web-app";
import {
  fetchProfileLegalAcceptance,
  recordProfileLegalAcceptance,
  resetAddOneRepositoryLocalState,
} from "@/lib/supabase/addone-repository";
import { useAddOneStore } from "@/store/addone-store";
import { useBoardArtStore } from "@/store/board-art-store";
import { useDeviceHistorySyncStore } from "@/store/device-history-sync-store";
import { useDeviceSettingsDraftStore } from "@/store/device-settings-draft-store";
import { resetPersistedAppUiState } from "@/store/app-ui-store";
import { usePaletteHistoryStore } from "@/store/palette-history-store";

type AuthStatus = "loading" | "signedOut" | "signedIn" | "demo";
type LegalAcceptanceStatus = "checking" | "required" | "accepted";

const AUTH_REQUEST_TIMEOUT_MS = 15_000;
const LEGAL_CHECK_RETRY_MS = 5_000;
const STORED_SESSION_RETRY_MS = 2_000;
const START_PATIENCE_MS = 4_000;
// This provider appears only after the check for a too old version, and that wait counts too.
const APP_STARTED_AT = Date.now();

class AuthRequestTimeoutError extends Error {
  constructor() {
    super("Timed out contacting AddOne sign-in. Check internet, leave the AddOne Wi-Fi if you are still on it, then try again.");
    this.name = "AuthRequestTimeoutError";
  }
}

interface AuthContextValue {
  mode: AppRuntimeMode;
  status: AuthStatus;
  isConfigured: boolean;
  isSendingOtp: boolean;
  isVerifyingOtp: boolean;
  isAuthenticated: boolean;
  isReviewerPreview: boolean;
  legalAcceptanceStatus: LegalAcceptanceStatus;
  pendingEmail: string | null;
  session: Session | null;
  user: User | null;
  /** Whether it is still this person now, also for an answer that comes after the sign-out. */
  isStillSignedIn: (userId: string | null) => boolean;
  userEmail: string | null;
  acceptCurrentLegalDocuments: (source?: string) => Promise<string | null>;
  enterReviewerPreview: () => Promise<void>;
  exitReviewerPreview: () => Promise<void>;
  sendEmailOtp: (email: string) => Promise<string | null>;
  verifyEmailOtp: (params: { email: string; token: string }) => Promise<string | null>;
  consumeAuthCallback: (url: string) => Promise<string | null>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function normalizeParam(value: string | null) {
  return value?.trim() ? value.trim() : null;
}

function parseAuthCallbackUrl(url: string) {
  const normalized = url.includes("#") ? url.replace("#", "?") : url;
  const parsed = new URL(normalized);

  return {
    accessToken: normalizeParam(parsed.searchParams.get("access_token")),
    code: normalizeParam(parsed.searchParams.get("code")),
    error: normalizeParam(parsed.searchParams.get("error_description")) ?? normalizeParam(parsed.searchParams.get("error")),
    refreshToken: normalizeParam(parsed.searchParams.get("refresh_token")),
    tokenHash: normalizeParam(parsed.searchParams.get("token_hash")),
    type: normalizeParam(parsed.searchParams.get("type")),
  };
}

function normalizeAuthRequestError(error: unknown) {
  if (error instanceof AuthRequestTimeoutError) {
    return error.message;
  }

  const message = error instanceof Error ? error.message : String(error ?? "");
  if (process.env.EXPO_OS === "web" && /failed to fetch|load failed|networkerror/i.test(message)) {
    return "AddOne can’t be reached. Check your internet connection, then try again.";
  }
  if (message.toLowerCase().includes("network request failed")) {
    return "No internet connection. Leave the AddOne Wi‑Fi if you are still on it, then try again.";
  }

  // The sign-in service answers "{}" when a server on the way failed.
  if (!message || message === "{}") {
    return "AddOne sign-in isn’t answering right now. Try again in a minute.";
  }

  return message;
}

function hasAcceptedCurrentLegalVersions(termsVersion?: string | null, privacyVersion?: string | null) {
  // The versions are dates. A newer one was accepted in a newer app: don't ask again for the older text.
  return (termsVersion ?? "") >= ADDONE_TERMS_VERSION && (privacyVersion ?? "") >= ADDONE_PRIVACY_VERSION;
}

async function withAuthRequestTimeout<T>(request: Promise<T>, timeoutMs = AUTH_REQUEST_TIMEOUT_MS) {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  try {
    return await Promise.race([
      request,
      new Promise<T>((_, reject) => {
        timeoutId = setTimeout(() => {
          reject(new AuthRequestTimeoutError());
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}

/** The sample always opens fresh: what was changed, typed or drawn in it before is gone. */
function resetSample() {
  useAddOneStore.setState(useAddOneStore.getInitialState(), true);
  useBoardArtStore.setState({ runs: {}, sampleSettings: {} });
  useBoardArtStore.getState().forgetDrawings("sample");
  resetSampleProfile();
}

export function AuthProvider({ children }: PropsWithChildren) {
  const supabase = useMemo(() => getSupabaseClient(), []);
  const queryClient = useQueryClient();
  // Mirrors `session` for use inside listeners that fire BEFORE the React
  // setSession() update has flushed. We need to observe transitions
  // (signedIn -> signedOut) without missing remote terminations.
  const sessionRef = useRef<Session | null>(null);
  const [reviewerPreviewLoaded, setReviewerPreviewLoaded] = useState(false);
  const [reviewerPreviewEnabled, setReviewerPreviewEnabled] = useState(false);
  const [status, setStatus] = useState<AuthStatus>(supabase ? "loading" : "demo");
  const [legalAcceptanceStatus, setLegalAcceptanceStatus] = useState<LegalAcceptanceStatus>(supabase ? "checking" : "accepted");
  const [session, setSession] = useState<Session | null>(null);
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const [isSendingOtp, setIsSendingOtp] = useState(false);
  const [isVerifyingOtp, setIsVerifyingOtp] = useState(false);
  const lastUserIdRef = useRef<string | null>(null);
  // Who accepted the terms on this screen. A check that started before that may answer after it.
  const acceptedUserIdRef = useRef<string | null>(null);
  const lastObservedUserIdRef = useRef<string | null>(null);
  const effectiveMode: AppRuntimeMode = reviewerPreviewEnabled ? "demo" : appRuntimeMode;

  // Centralized teardown for any signed-in -> signed-out transition (explicit
  // signOut, server-revoked refresh token, exit reviewer preview). Mirrors the
  // App Review §5.1.1 contract so cross-user PII never bleeds into the next
  // sign-in regardless of WHICH path triggered the sign-out.
  async function teardownSignedInState() {
    clearDialogs();
    // A link this person opened isn't for whoever signs in next.
    clearReturnPath();
    // Also when the server ended the sign-in: nothing about the last person arrives here any more.
    void forgetThisPhone();
    queryClient.clear();
    resetAddOneRepositoryLocalState();
    useDeviceSettingsDraftStore.getState().forgetAll();
    forgetCheers();
    usePaletteHistoryStore.getState().forgetAll();
    useDeviceHistorySyncStore.setState({ pendingMirrorByDevice: {} });
    await forgetKeptBoards();
    await resetPersistedAppUiState();
  }

  // Also on its own: a sign-in refused at the start was never a session here, so nothing is torn down,
  // but the boards, friends and colors of the last time are still on the device.
  function forgetKeptBoards() {
    usePaletteHistoryStore.getState().forgetAll();
    // Never fails: the other cleanup goes on if the phone's storage does.
    return Promise.all([keptBoards.forget(), keptFriends.forget()]).catch((error) => failures.note(error, "kept boards"));
  }

  useEffect(() => {
    let mounted = true;

    loadReviewerPreviewEnabled()
      .then((enabled) => {
        if (!mounted) {
          return;
        }

        setReviewerPreviewEnabled(enabled);
      })
      .finally(() => {
        if (mounted) {
          setReviewerPreviewLoaded(true);
        }
      });

    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    const nextUserId = session?.user.id ?? null;
    if (lastUserIdRef.current === nextUserId) {
      return;
    }

    lastUserIdRef.current = nextUserId;
    resetAddOneRepositoryLocalState();
  }, [session?.user.id]);

  useEffect(() => {
    const observedUserId = reviewerPreviewEnabled ? null : session?.user.id ?? null;
    if (lastObservedUserIdRef.current === observedUserId) {
      return;
    }

    lastObservedUserIdRef.current = observedUserId;
    syncObservabilityIdentity(observedUserId);
  }, [reviewerPreviewEnabled, session?.user.id]);

  useEffect(() => {
    if (!reviewerPreviewLoaded) {
      return;
    }

    if (reviewerPreviewEnabled) {
      setSession(null);
      setPendingEmail(null);
      setLegalAcceptanceStatus("accepted");
      setStatus("demo");
      return;
    }

    if (!supabase) {
      setLegalAcceptanceStatus("accepted");
      setStatus("demo");
      return;
    }

    let mounted = true;
    // Set by the first answer, so a slow one can't undo what came after it.
    let settled = false;

    // The server hasn't answered or can't be reached. Someone with a sign-in on this phone goes
    // on with it: the client renews it on its own, and signs out only if the server refuses it.
    async function continueWithStoredSession() {
      const found = await recoverStoredSession({
        // The sign-in page meanwhile, so that nobody is stuck. A sign-in there ends the wait.
        onUnreadable: () => {
          setLegalAcceptanceStatus("accepted");
          setStatus("signedOut");
        },
        // A timer that ran out in the background fires as soon as the app is back in front.
        pause: () => new Promise((resolve) => setTimeout(resolve, STORED_SESSION_RETRY_MS)),
        read: readStoredSession,
        stillWaiting: () => mounted && !settled,
      });
      if (!found) {
        return;
      }

      const stored = found.session;
      settled = true;
      if (!stored) void forgetKeptBoards();
      sessionRef.current = stored;
      setSession(stored);
      setPendingEmail(stored?.user.email ?? null);
      setLegalAcceptanceStatus(stored ? "checking" : "accepted");
      setStatus(stored ? "signedIn" : "signedOut");
    }

    const startupTimeout = setTimeout(
      () => void continueWithStoredSession(),
      Math.max(500, START_PATIENCE_MS - (Date.now() - APP_STARTED_AT)),
    );

    supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (!mounted) {
          return;
        }

        clearTimeout(startupTimeout);

        // A refused sign-in has already been removed from the phone, so this then finds none.
        if (!data.session && error) {
          void continueWithStoredSession();
          return;
        }

        // Already going on with the stored sign-in: the listener below brings the renewed one.
        if (settled && !data.session) {
          return;
        }
        settled = true;
        if (!data.session) void forgetKeptBoards();

        // Already in the app after a slow start: checking the terms again would close the open screen.
        const isSameUser = Boolean(data.session) && sessionRef.current?.user.id === data.session?.user.id;
        sessionRef.current = data.session ?? null;
        setSession(data.session ?? null);
        setPendingEmail(data.session?.user.email ?? null);
        if (!isSameUser) {
          setLegalAcceptanceStatus(data.session ? "checking" : "accepted");
        }
        setStatus(data.session ? "signedIn" : "signedOut");

        // Verify the session's user still exists server-side as a background
        // check — don't block startup on it. Supabase JWTs are stateless
        // (1h lifetime); if the user was deleted by the account-deletion
        // cron while the client still holds a valid token, a local-only
        // session looks fine but FK-backed inserts (profile_legal_acceptances
        // etc.) fail with constraint errors. getUser() hits /user and
        // returns user_not_found / 403 for deleted or banned users — when
        // that happens, sign out and route to /sign-in.
        //
        // Runs AFTER the session is applied so the UI transitions normally
        // while the server round-trip runs. If the endpoint is slow or
        // unreachable, the app still boots — the check fails silently and
        // the user gets the normal retry-on-use path.
        if (data.session) {
          const checked = data.session;
          // A slow answer is about this sign-in only, never about one that came after it.
          const isCurrent = () => sessionRef.current?.user.id === checked.user.id && sessionRef.current.access_token === checked.access_token;
          void supabase.auth
            .getUser(checked.access_token)
            .then(async ({ error: userError }) => {
              if (!mounted || !userError || !isCurrent()) {
                return;
              }

              const code = (userError as { status?: number }).status ?? 0;
              const message = userError.message?.toLowerCase() ?? "";
              const sessionGone =
                code === 401 ||
                code === 403 ||
                message.includes("user_not_found") ||
                message.includes("user not found") ||
                message.includes("banned");

              if (sessionGone) {
                await supabase.auth.signOut({ scope: "local" }).catch(() => {});
                // Signing out has ended this one through the listener below; a newer sign-in stays.
                if (!mounted || (sessionRef.current && !isCurrent())) {
                  return;
                }
                sessionRef.current = null;
                setSession(null);
                setPendingEmail(null);
                setLegalAcceptanceStatus("accepted");
                setStatus("signedOut");
                await teardownSignedInState();
              }
            })
            .catch((error) => {
              // Network hiccup on the validation call — log and ignore.
              // Real-use paths will surface the zombie-session case via
              // the FK-violation handler in acceptCurrentLegalDocuments
              // or via the next token refresh.
              console.warn("[auth] getUser validation skipped", error);
            });
        }
      })
      .catch(() => {
        if (mounted) {
          clearTimeout(startupTimeout);
          void continueWithStoredSession();
        }
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!mounted) {
        return;
      }

      // The first event also says "no session" when the server just couldn't be reached.
      // getSession() above decides about the start.
      if (event === "INITIAL_SESSION" && !nextSession) {
        return;
      }
      settled = true;

      const previousSession = sessionRef.current;
      const sameSignedInUser =
        previousSession?.user.id && nextSession?.user.id === previousSession.user.id;
      sessionRef.current = nextSession;

      // Remote session termination (server-revoked token, refresh failure on
      // resume, post-deletion auth invalidation) — mirror the same teardown
      // the explicit signOut() does. Otherwise device-scoped query keys
      // survive into the next signedIn on the same install.
      if (previousSession && !nextSession) {
        void teardownSignedInState();
      } else if (event === "SIGNED_OUT") {
        void forgetKeptBoards();
      } else if (previousSession && !sameSignedInUser) {
        // Another account without signing out in between, for example from another browser tab.
        void keptFriends.forget().catch((error) => failures.note(error, "kept friends"));
        clearDialogs();
        useDeviceSettingsDraftStore.getState().forgetAll();
        forgetCheers();
        usePaletteHistoryStore.getState().forgetAll();
      }

      setSession(nextSession);
      setPendingEmail(nextSession?.user.email ?? null);
      // Only flip legal-acceptance to "checking" on a real user transition
      // (sign-in, sign-out, switched account). Background events like
      // TOKEN_REFRESHED fire for the SAME signed-in user every ~55min —
      // setting "checking" there would unmount (app)/_layout → kill any
      // active onboarding / recovery flow → land the user back on tabs
      // home with their in-progress state lost. The user-id-keyed useEffect
      // below re-runs the legal fetch when the user actually changes.
      if (!sameSignedInUser) {
        setLegalAcceptanceStatus(nextSession ? "checking" : "accepted");
      }
      setStatus(nextSession ? "signedIn" : "signedOut");
    });

    return () => {
      mounted = false;
      clearTimeout(startupTimeout);
      subscription.unsubscribe();
    };
  }, [reviewerPreviewEnabled, reviewerPreviewLoaded, supabase]);

  useEffect(() => {
    if (!reviewerPreviewLoaded) {
      return;
    }

    if (reviewerPreviewEnabled || !supabase || !session?.user.id) {
      setLegalAcceptanceStatus("accepted");
      return;
    }

    const userId = session.user.id;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    setLegalAcceptanceStatus("checking");

    async function checkLegalAcceptance(isRetry: boolean) {
      try {
        const acceptance = await withReadLimit(fetchProfileLegalAcceptance({ userId }));
        if (cancelled) {
          return;
        }

        if (hasAcceptedCurrentLegalVersions(acceptance?.termsVersion, acceptance?.privacyVersion)) {
          void rememberLegalAcceptance(userId);
          setLegalAcceptanceStatus("accepted");
        } else if (!acceptance && (await hasRememberedAnyLegalAcceptance(userId))) {
          // While the sign-in can't be renewed the server is asked as nobody, and finds nothing.
          if (!cancelled) {
            setLegalAcceptanceStatus("accepted");
          }
        } else if (!cancelled && !isRetry && acceptedUserIdRef.current !== userId) {
          setLegalAcceptanceStatus("required");
        }
      } catch (error) {
        console.warn("[auth] failed to verify legal acceptance", error);
        const remembered = await hasRememberedAnyLegalAcceptance(userId);
        if (cancelled) {
          return;
        }

        if (remembered) {
          // Without a connection nothing can be accepted. New terms are asked for the next time the app opens with one.
          setLegalAcceptanceStatus("accepted");
          return;
        }

        if (!isRetry && acceptedUserIdRef.current !== userId) {
          setLegalAcceptanceStatus("required");
        }
        retryTimer = setTimeout(() => void checkLegalAcceptance(true), LEGAL_CHECK_RETRY_MS);
      }
    }

    void checkLegalAcceptance(false);

    // Accepted on this device before, these very versions: the app opens, and the check above goes on.
    void hasRememberedLegalAcceptance(userId).then((remembered) => {
      if (remembered && !cancelled) {
        setLegalAcceptanceStatus((current) => (current === "checking" ? "accepted" : current));
      }
    });

    return () => {
      cancelled = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
      }
    };
  }, [reviewerPreviewEnabled, reviewerPreviewLoaded, session?.user.id, supabase]);

  const userIdRef = useRef<string | null>(null);
  userIdRef.current = session?.user.id ?? null;

  const value: AuthContextValue = {
    mode: effectiveMode,
    status,
    isConfigured: effectiveMode === "cloud",
    isSendingOtp,
    isVerifyingOtp,
    isAuthenticated: status === "signedIn" || status === "demo",
    isReviewerPreview: reviewerPreviewEnabled,
    legalAcceptanceStatus,
    pendingEmail,
    session,
    user: session?.user ?? null,
    isStillSignedIn: (userId) => userIdRef.current === userId,
    userEmail: session?.user.email ?? pendingEmail,
    async acceptCurrentLegalDocuments(source = "in_app") {
      if (!supabase) {
        return "Supabase is not configured. The app is running in demo mode.";
      }

      try {
        const currentUserId = session?.user.id ?? (await withAuthRequestTimeout(supabase.auth.getUser())).data.user?.id ?? null;
        if (!currentUserId) {
          return "AddOne could not confirm your account session. Please sign in again.";
        }

        await withAuthRequestTimeout(recordProfileLegalAcceptance({
          privacyVersion: ADDONE_PRIVACY_VERSION,
          source,
          termsVersion: ADDONE_TERMS_VERSION,
          userId: currentUserId,
        }));

        acceptedUserIdRef.current = currentUserId;
        void rememberLegalAcceptance(currentUserId);
        setLegalAcceptanceStatus("accepted");
        return null;
      } catch (error) {
        // FK violation on profile_legal_acceptances.user_id → auth.users.id
        // means the session's user was deleted server-side (cron finished
        // an account deletion) while the local JWT stayed valid. Force a
        // sign-out so the app routes to /sign-in instead of re-showing the
        // legal terms screen with the raw Postgres error.
        const message = error instanceof Error ? error.message : String(error);
        if (message.includes("profile_legal_acceptances_user_id_fkey") || message.toLowerCase().includes("violates foreign key")) {
          await supabase.auth.signOut({ scope: "local" }).catch(() => {});
          await teardownSignedInState();
          return "Your account was removed. Sign in again to continue.";
        }

        return error instanceof Error ? error.message : "AddOne could not record your legal acceptance. Please try again.";
      }
    },
    async enterReviewerPreview() {
      resetSample();
      setReviewerPreviewEnabled(true);
      setSession(null);
      setPendingEmail(null);
      setLegalAcceptanceStatus("accepted");
      setStatus("demo");
      await persistReviewerPreviewEnabled(true);
    },
    async exitReviewerPreview() {
      setReviewerPreviewEnabled(false);
      setPendingEmail(null);
      setSession(null);
      setLegalAcceptanceStatus("accepted");
      // Use the shared teardown so the demo cache (and any leftover state
      // from a prior signed-in session) is cleared identically.
      await teardownSignedInState();
      resetSample();
      await persistReviewerPreviewEnabled(false);

      if (supabase) {
        await supabase.auth.signOut({ scope: "local" });
      }

      setStatus(supabase ? "signedOut" : "demo");
    },
    async consumeAuthCallback(url) {
      if (!supabase) {
        return "Supabase is not configured. The app is running in demo mode.";
      }

      try {
        const { accessToken, code, error, refreshToken, tokenHash, type } = parseAuthCallbackUrl(url);

        if (error) {
          return error;
        }

        if (accessToken && refreshToken) {
          const { error: setSessionError } = await withAuthRequestTimeout(
            supabase.auth.setSession({
              access_token: accessToken,
              refresh_token: refreshToken,
            }),
          );
          return setSessionError?.message ?? null;
        }

        if (code) {
          const { error: exchangeError } = await withAuthRequestTimeout(supabase.auth.exchangeCodeForSession(code));
          return exchangeError?.message ?? null;
        }

        if (tokenHash && type) {
          const { error: verifyError } = await withAuthRequestTimeout(
            supabase.auth.verifyOtp({
              token_hash: tokenHash,
              type: type as "email" | "email_change" | "invite" | "magiclink" | "recovery" | "signup",
            }),
          );

          return verifyError?.message ?? null;
        }

        return "Authentication link is missing the required session information.";
      } catch (error) {
        return error instanceof Error ? error.message : "Failed to complete sign-in.";
      }
    },
    async sendEmailOtp(email) {
      if (!supabase) {
        return "Supabase is not configured. The app is running in demo mode.";
      }

      setIsSendingOtp(true);
      setPendingEmail(email);

      try {
        // createURL leaves the web app's base path out.
        const webAddress = webAppAddress();
        const emailRedirectTo = webAddress ? `${webAddress}/auth/callback` : Linking.createURL("/auth/callback");

        const { error } = await withAuthRequestTimeout(
          supabase.auth.signInWithOtp({
            email,
            options: {
              emailRedirectTo,
              shouldCreateUser: true,
            },
          }),
        );

        if (error) {
          return normalizeAuthRequestError(error);
        }

        analytics.trackSignInStarted({
          method: "email_otp",
        });
        return null;
      } catch (error) {
        return normalizeAuthRequestError(error);
      } finally {
        setIsSendingOtp(false);
      }
    },
    async verifyEmailOtp({ email, token }) {
      if (!supabase) {
        return "Supabase is not configured. The app is running in demo mode.";
      }

      const normalizedEmail = email.trim();
      const normalizedToken = token.trim();

      if (!normalizedEmail || !normalizedToken) {
        return "Email and code are required.";
      }

      setIsVerifyingOtp(true);

      try {
        const attemptTypes = ["email", "signup"] as const;
        let lastError: string | null = null;

        for (const type of attemptTypes) {
          const { error } = await withAuthRequestTimeout(
            supabase.auth.verifyOtp({
              email: normalizedEmail,
              token: normalizedToken,
              type,
            }),
          );

          if (!error) {
            setPendingEmail(normalizedEmail);
            analytics.trackSignInCompleted({
              method: "email_otp",
            });
            return null;
          }

          lastError = normalizeAuthRequestError(error);
        }

        return lastError ?? "Failed to verify the email code.";
      } catch (error) {
        return normalizeAuthRequestError(error);
      } finally {
        setIsVerifyingOtp(false);
      }
    },
    async signOut() {
      if (!supabase) {
        return;
      }

      // queryClient.clear() must happen BEFORE supabase.auth.signOut() so the
      // next sign-in doesn't briefly read the previous user's PII from cache
      // (App Review §5.1.1 catch). The remainder of teardown can run after.
      queryClient.clear();
      // A link this person opened isn't for whoever signs in next.
      clearReturnPath();
      // While the session still counts: the server forgets this phone.
      await forgetThisPhone();
      // "local": signing out here leaves the person's other devices signed in.
      const { error } = await supabase.auth.signOut({ scope: "local" });
      if (error) {
        // Without a connection supabase-js keeps the session, so "Sign out" would do nothing.
        // Its own cleanup removes the stored session and tells every listener.
        await (supabase.auth as unknown as { _removeSession: () => Promise<void> })._removeSession();
      }
      await teardownSignedInState();
      setPendingEmail(null);
      setLegalAcceptanceStatus("accepted");
    },
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuthContext() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error("useAuthContext must be used inside AuthProvider.");
  }

  return context;
}
