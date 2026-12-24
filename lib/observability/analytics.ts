import { createLaunchAnalytics } from "./analytics-core";

// The iPhone app counts no usage: these steps go nowhere. In a browser analytics.web.ts sends them on.
export const analytics = createLaunchAnalytics(
  {
    capture() {},
    identify() {},
    reset() {},
  },
  () => ({}),
);
