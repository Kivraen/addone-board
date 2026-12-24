import Constants from "expo-constants";

import type { SentryApi } from "./sentry-api";

// In a browser @sentry/react-native only wraps @sentry/browser, and brings a third of a megabyte along
// that the app never uses. This asks @sentry/browser for the same reports.

type Integration = object;

interface BrowserSentry extends Omit<SentryApi, "init" | "wrap"> {
  breadcrumbsIntegration(options: { console: boolean; dom: boolean; history: boolean }): Integration;
  browserApiErrorsIntegration(): Integration;
  dedupeIntegration(): Integration;
  functionToStringIntegration(): Integration;
  globalHandlersIntegration(): Integration;
  httpContextIntegration(): Integration;
  inboundFiltersIntegration(): Integration;
  init(options: Parameters<SentryApi["init"]>[0] & { defaultIntegrations: Integration[] }): void;
  linkedErrorsIntegration(): Integration;
  rewriteFramesIntegration(options: { iteratee: <T extends Frame>(frame: T) => T }): Integration;
}

interface Frame {
  filename?: string;
}

const browser = require("@sentry/browser") as BrowserSentry;

/** The iPhone app names its files the same way. A page's address can hold a person's handle, so it is left out. */
export function shortFrame<T extends Frame>(frame: T): T {
  if (!/^https?:/.test(frame.filename ?? "")) return frame;
  const file = /\/([^/?#]+\.m?js)(?:[?#]|$)/.exec(frame.filename ?? "")?.[1];
  return { ...frame, filename: `app:///${file ?? "page"}` };
}

function init(options: Parameters<SentryApi["init"]>[0]) {
  const { name, version } = Constants.expoConfig ?? {};
  browser.init({
    ...options,
    defaultIntegrations: [
      browser.inboundFiltersIntegration(),
      browser.functionToStringIntegration(),
      browser.browserApiErrorsIntegration(),
      // Presses, addresses and console lines are not kept (privacy-core.ts), so they are not collected.
      browser.breadcrumbsIntegration({ console: false, dom: false, history: false }),
      browser.globalHandlersIntegration(),
      browser.linkedErrorsIntegration(),
      browser.dedupeIntegration(),
      browser.httpContextIntegration(),
      browser.rewriteFramesIntegration({ iteratee: shortFrame }),
    ],
    release: name && version ? `${name}@${version}` : undefined,
  });
}

export const Sentry: SentryApi = {
  captureException: (error) => browser.captureException(error),
  init,
  setTags: (tags) => browser.setTags(tags),
  setUser: (user) => browser.setUser(user),
  withScope: (callback) => browser.withScope(callback),
  // Uncaught errors, also those from drawing a screen, reach the window's own handler.
  wrap: (component) => component,
};
