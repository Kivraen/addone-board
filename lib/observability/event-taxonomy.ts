export const requiredLaunchAnalyticsEventNames = [
  "app opened",
  "sign in started",
  "sign in completed",
  "no-device state viewed",
  "waitlist cta tapped",
  "learn-more cta tapped",
  "onboarding started",
  "onboarding completed",
  "device connected",
  "day toggle",
  "firmware update started",
  "firmware update completed",
  "account deletion started",
  "account deletion completed",
] as const;

export type LaunchAnalyticsEventName = (typeof requiredLaunchAnalyticsEventNames)[number];

export const launchEventTaxonomy: Record<
  LaunchAnalyticsEventName,
  {
    description: string;
  }
> = {
  "app opened": {
    description: "The app mounted and the launch session began.",
  },
  "sign in started": {
    description: "The email OTP flow successfully requested a sign-in code.",
  },
  "sign in completed": {
    description: "The email OTP flow successfully verified and returned a signed-in session.",
  },
  "no-device state viewed": {
    description: "The companion-mode home state rendered without an owned AddOne board.",
  },
  "waitlist cta tapped": {
    description: "The user tapped the no-device waitlist CTA.",
  },
  "learn-more cta tapped": {
    description: "The user tapped the no-device learn-more CTA.",
  },
  "onboarding started": {
    description: "The onboarding route opened for a new setup session.",
  },
  "onboarding completed": {
    description: "The onboarding route completed successfully and returned to the app.",
  },
  "device connected": {
    description: "A board was successfully connected to the signed-in account during onboarding.",
  },
  "day toggle": {
    description: "The board's current-day completion state was confirmed after an app toggle.",
  },
  "firmware update started": {
    description: "A firmware update request was accepted for a board.",
  },
  "firmware update completed": {
    description: "A board reported a succeeded firmware update state for the requested release.",
  },
  "account deletion started": {
    description: "The in-app account deletion flow was initiated.",
  },
  "account deletion completed": {
    description: "The in-app account deletion request was successfully recorded in the backend.",
  },
};
