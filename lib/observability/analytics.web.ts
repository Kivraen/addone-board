import { canMeasure, measureEvent } from "@/lib/measure";

import { createLaunchAnalytics } from "./analytics-core";

// In a browser the same steps go to the page's visit counter, without the account they belong to.
export const analytics = createLaunchAnalytics(
  {
    capture: measureEvent,
    identify() {},
    reset() {},
  },
  () => ({}),
);

export const isAnalyticsConfigured = canMeasure;
