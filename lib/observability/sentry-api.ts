import type { scrubBreadcrumb, scrubEvent } from "./privacy-core";

// The part of Sentry the app uses. Written out, because following its own types makes the type check very slow.

type SentryScope = {
  setExtras(extra: Record<string, boolean | null | number | string>): void;
  setTag(key: string, value: string): void;
};

export type SentryApi = {
  captureException(error: unknown): string | null;
  init(options: {
    beforeBreadcrumb: typeof scrubBreadcrumb;
    beforeSend: typeof scrubEvent;
    debug: boolean;
    dsn?: string;
    enableAutoSessionTracking: boolean;
    enabled: boolean;
    environment: string;
    /** Named here because the browser's client does not find it out by itself. */
    release?: string;
    sendDefaultPii: boolean;
  }): void;
  setTags(tags: Record<string, string>): void;
  setUser(user: { id: string } | null): void;
  withScope(callback: (scope: SentryScope) => void): void;
  wrap<TComponent>(component: TComponent): TComponent;
};
