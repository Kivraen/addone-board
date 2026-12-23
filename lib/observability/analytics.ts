import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import type { PostHogEventProperties } from "@posthog/core";
import PostHog from "posthog-react-native";

import { appRuntimeMode, runtimeConfig } from "@/lib/env";

import { createLaunchAnalytics, type AnalyticsClient, type AnalyticsProperties } from "./analytics-core";

function resolveAppVariant() {
  const appVariant = Constants.expoConfig?.extra?.appVariant;
  return typeof appVariant === "string" && appVariant.trim() ? appVariant.trim() : "development";
}

function toPostHogProperties(properties?: AnalyticsProperties) {
  if (!properties) {
    return undefined;
  }

  const sanitized: PostHogEventProperties = {};

  for (const [key, value] of Object.entries(properties)) {
    if (value === undefined) {
      continue;
    }

    sanitized[key] = value;
  }

  return sanitized;
}

const posthogClient = runtimeConfig.isPosthogConfigured
  ? new PostHog(runtimeConfig.posthogApiKey, {
      captureAppLifecycleEvents: false,
      customStorage: AsyncStorage,
      disableGeoip: true,
      host: runtimeConfig.posthogHost,
      persistence: "file",
    })
  : null;

const noopClient: AnalyticsClient = {
  capture() {},
  async flush() {},
  identify() {},
  reset() {},
};

const analyticsClient: AnalyticsClient = posthogClient
  ? {
      capture(event, properties) {
        posthogClient.capture(event, toPostHogProperties(properties));
      },
      flush() {
        return posthogClient.flush();
      },
      identify(distinctId, properties) {
        const personProperties = toPostHogProperties(properties);
        const identifyProperties: PostHogEventProperties | undefined = personProperties ? { $set: personProperties } : undefined;
        posthogClient.identify(distinctId, identifyProperties);
      },
      reset() {
        posthogClient.reset();
      },
    }
  : noopClient;

if (runtimeConfig.observabilityDebugEnabled && posthogClient) {
  posthogClient.debug();
}

export const analytics = createLaunchAnalytics(analyticsClient, () => ({
  app_variant: resolveAppVariant(),
  runtime_mode: appRuntimeMode,
}));

export const isAnalyticsConfigured = runtimeConfig.isPosthogConfigured;
