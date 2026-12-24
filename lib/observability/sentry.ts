import Constants from "expo-constants";

import { appRuntimeMode, runtimeConfig } from "@/lib/env";

import { scrubBreadcrumb, scrubEvent } from "./privacy-core";
import { createCrashReporter, type CrashCaptureContext, type CrashReporterClient } from "./crash-reporter-core";
import { Sentry } from "./sentry-sdk";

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
    // On by default, and it would count each time the app is opened. The privacy page says we don't.
    enableAutoSessionTracking: false,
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
