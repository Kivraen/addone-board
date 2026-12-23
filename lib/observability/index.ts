import { analytics } from "./analytics";
import { crashReporter, initializeCrashReporting } from "./sentry";

export function initializeObservability() {
  initializeCrashReporting();
}

export function syncObservabilityIdentity(userId: string | null) {
  if (userId) {
    analytics.identifyUser({
      distinctId: userId,
      properties: {
        auth_state: "signed_in",
      },
    });
    crashReporter.setUser({ id: userId });
    return;
  }

  analytics.resetUser();
  crashReporter.setUser(null);
}

export { analytics, crashReporter };
export { launchEventTaxonomy, requiredLaunchAnalyticsEventNames } from "./event-taxonomy";
