import { analytics } from "./analytics";
import { createFailureLog } from "./failures-core";
import { crashReporter, initializeCrashReporting } from "./sentry";

export const failures = createFailureLog(crashReporter);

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
  failures.clear();
  crashReporter.setUser(null);
}

export { analytics, crashReporter };
export { launchEventTaxonomy, requiredLaunchAnalyticsEventNames } from "./event-taxonomy";
