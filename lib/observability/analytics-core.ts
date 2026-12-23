import type { LaunchAnalyticsEventName } from "./event-taxonomy.ts";

export type AnalyticsValue = boolean | null | number | string;
export type AnalyticsProperties = Record<string, AnalyticsValue | undefined>;

export interface AnalyticsIdentity {
  distinctId: string;
  properties?: AnalyticsProperties;
}

export interface AnalyticsClient {
  capture: (event: LaunchAnalyticsEventName | string, properties?: AnalyticsProperties) => void;
  flush?: () => Promise<void> | void;
  identify: (distinctId: string, properties?: AnalyticsProperties) => void;
  reset: () => void;
}

export interface LaunchAnalytics {
  flush: () => Promise<void>;
  identifyUser: (identity: AnalyticsIdentity) => void;
  resetUser: () => void;
  trackAccountDeletionCompleted: (properties?: AnalyticsProperties) => void;
  trackAccountDeletionStarted: (properties?: AnalyticsProperties) => void;
  trackAppOpened: (properties?: AnalyticsProperties) => void;
  trackDayToggle: (properties?: AnalyticsProperties) => void;
  trackDeviceConnected: (properties?: AnalyticsProperties) => void;
  trackFirmwareUpdateCompleted: (properties?: AnalyticsProperties) => void;
  trackFirmwareUpdateStarted: (properties?: AnalyticsProperties) => void;
  trackLearnMoreCtaTapped: (properties?: AnalyticsProperties) => void;
  trackNoDeviceStateViewed: (properties?: AnalyticsProperties) => void;
  trackOnboardingCompleted: (properties?: AnalyticsProperties) => void;
  trackOnboardingStarted: (properties?: AnalyticsProperties) => void;
  trackSignInCompleted: (properties?: AnalyticsProperties) => void;
  trackSignInStarted: (properties?: AnalyticsProperties) => void;
  trackWaitlistCtaTapped: (properties?: AnalyticsProperties) => void;
}

function sanitizeProperties(properties: AnalyticsProperties) {
  const sanitized: Record<string, AnalyticsValue> = {};

  for (const [key, value] of Object.entries(properties)) {
    if (value === undefined) {
      continue;
    }

    sanitized[key] = value;
  }

  return sanitized;
}

export function createLaunchAnalytics(client: AnalyticsClient, getBaseProperties: () => AnalyticsProperties): LaunchAnalytics {
  const capture = (event: LaunchAnalyticsEventName, properties: AnalyticsProperties = {}) => {
    client.capture(event, sanitizeProperties({ ...getBaseProperties(), ...properties }));
  };

  return {
    async flush() {
      await client.flush?.();
    },
    identifyUser(identity) {
      client.identify(identity.distinctId, sanitizeProperties({ ...getBaseProperties(), ...identity.properties }));
    },
    resetUser() {
      client.reset();
    },
    trackAccountDeletionCompleted(properties) {
      capture("account deletion completed", properties);
    },
    trackAccountDeletionStarted(properties) {
      capture("account deletion started", properties);
    },
    trackAppOpened(properties) {
      capture("app opened", properties);
    },
    trackDayToggle(properties) {
      capture("day toggle", properties);
    },
    trackDeviceConnected(properties) {
      capture("device connected", properties);
    },
    trackFirmwareUpdateCompleted(properties) {
      capture("firmware update completed", properties);
    },
    trackFirmwareUpdateStarted(properties) {
      capture("firmware update started", properties);
    },
    trackLearnMoreCtaTapped(properties) {
      capture("learn-more cta tapped", properties);
    },
    trackNoDeviceStateViewed(properties) {
      capture("no-device state viewed", properties);
    },
    trackOnboardingCompleted(properties) {
      capture("onboarding completed", properties);
    },
    trackOnboardingStarted(properties) {
      capture("onboarding started", properties);
    },
    trackSignInCompleted(properties) {
      capture("sign in completed", properties);
    },
    trackSignInStarted(properties) {
      capture("sign in started", properties);
    },
    trackWaitlistCtaTapped(properties) {
      capture("waitlist cta tapped", properties);
    },
  };
}
