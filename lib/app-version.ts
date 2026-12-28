// Which app this is and whether the App Store has a newer one. Pure: tested in tests/app-version.test.mjs.

export const APP_STORE_URL = "https://apps.apple.com/app/id6762540115";
/** Apple's public record of the app. The question names the app and nothing about the person. */
export const APP_STORE_RECORD_URL = "https://itunes.apple.com/lookup?bundleId=studio.addone";

export type AppUpdateState = "current" | "ready" | "unknown" | "browser" | "test";

const parts = (version: string) => /^\d+(\.\d+)*$/.exec(version.trim())?.[0].split(".").map(Number) ?? null;

export function isNewer(candidate: string, installed: string) {
  const left = parts(candidate);
  const right = parts(installed);
  if (!left || !right) return false;
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference) return difference > 0;
  }
  return false;
}

/** The version in Apple's answer, or null when it holds none. */
export function versionInStore(answer: unknown): string | null {
  const results = (answer as { results?: unknown } | null)?.results;
  const version = Array.isArray(results) ? (results[0] as { version?: unknown } | undefined)?.version : null;
  return typeof version === "string" && parts(version) ? version : null;
}

export function appUpdateText(state: AppUpdateState, latest: string | null) {
  switch (state) {
    case "ready":
      return `${latest} is in the App Store`;
    case "current":
      return "Up to date";
    case "browser":
      return "Always the newest when you open it";
    case "test":
      return "Test version, updated in TestFlight";
    default:
      return null;
  }
}
