export type CrashContextValue = boolean | null | number | string;
export type CrashContextExtra = Record<string, CrashContextValue | undefined>;

export interface CrashCaptureContext {
  area: string;
  extra?: CrashContextExtra;
  feature?: string;
}

export interface CrashReporterClient {
  captureException: (error: unknown, context?: CrashCaptureContext) => string | null | undefined;
  setUser: (user: { id: string } | null) => void;
}

export interface CrashReporter {
  captureHandledException: (error: unknown, context?: CrashCaptureContext) => string | null;
  setUser: (user: { id: string } | null) => void;
}

export function createCrashReporter(client: CrashReporterClient): CrashReporter {
  return {
    captureHandledException(error, context) {
      return client.captureException(error, context) ?? null;
    },
    setUser(user) {
      client.setUser(user);
    },
  };
}
