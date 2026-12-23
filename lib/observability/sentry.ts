import Constants from "expo-constants";

import { appRuntimeMode, runtimeConfig } from "@/lib/env";

import { scrubBreadcrumb, scrubEvent } from "./privacy-core";
import { createCrashReporter, type CrashCaptureContext, type CrashReporterClient } from "./crash-reporter-core";

type SentryScope = {
  setExtras(extra: Record<string, boolean | null | number | string>): void;
  setTag(key: string, value: string): void;
};

type SentryApi = {
  captureException(error: unknown): string | null;
  init(options: {
    beforeBreadcrumb: typeof scrubBreadcrumb;
    beforeSend: typeof scrubEvent;
    debug: boolean;
    dsn?: string;
    enabled: boolean;
    environment: string;
    sendDefaultPii: boolean;
  }): void;
  setTags(tags: Record<string, string>): void;
  setUser(user: { id: string } | null): void;
  withScope(callback: (scope: SentryScope) => void): void;
  wrap<TComponent>(component: TComponent): TComponent;
};

const Sentry = require("@sentry/react-native") as SentryApi;

let didInitializeSentry = false;

function resolveAppVariant() {
  const appVariant = Constants.expoConfig?.extra?.appVariant;
  return typeof appVariant === "string" && appVariant.trim() ? appVariant.trim() : "development";
}

function sanitizeExtra(extra?: CrashCaptureContext["extra"]) {
  if (!extra) {
    return {};
  }

  const sanitized: Record<string, boolean | null | number | string> = {};

  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) {
      continue;
    }

    sanitized[key] = value;
  }

  return sanitized;
}

export function initializeCrashReporting() {
  if (didInitializeSentry) {
    return;
  }

  didInitializeSentry = true;

  Sentry.init({
    beforeBreadcrumb: (breadcrumb) => scrubBreadcrumb(breadcrumb),
    beforeSend: (event) => scrubEvent(event),
    debug: runtimeConfig.observabilityDebugEnabled,
    dsn: runtimeConfig.sentryDsn || undefined,
    enabled: runtimeConfig.isSentryConfigured,
    // A browser build has no variant: only a published one is told where to send errors.
    environment: process.env.EXPO_OS === "web" ? "browser" : `${resolveAppVariant()}-${appRuntimeMode}`,
    sendDefaultPii: false,
  });

  Sentry.setTags({
    app_variant: resolveAppVariant(),
    runtime_mode: appRuntimeMode,
    surface: process.env.EXPO_OS === "web" ? "browser" : (process.env.EXPO_OS ?? "app"),
  });
}

const sentryClient: CrashReporterClient = {
  captureException(error, context) {
    if (!runtimeConfig.isSentryConfigured) {
      return null;
    }

    let eventId: string | null = null;

    Sentry.withScope((scope) => {
      if (context?.area) {
        scope.setTag("error_area", context.area);
      }

      if (context?.feature) {
        scope.setTag("feature", context.feature);
      }

      const extra = sanitizeExtra(context?.extra);
      if (Object.keys(extra).length > 0) {
        scope.setExtras(extra);
      }

      eventId = Sentry.captureException(error);
    });

    return eventId;
  },
  setUser(user) {
    Sentry.setUser(user ? { id: user.id } : null);
  },
};

export const crashReporter = createCrashReporter(sentryClient);
export { Sentry };
