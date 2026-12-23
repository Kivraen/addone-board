// Where the web app is served: https://app.justadd.one, at the root. A build can use a
// path instead (`ADDONE_WEB_BASE_PATH`, for example "/app"); expo-router adds it to its
// own links, so only addresses built by hand need this.
export const WEB_BASE_PATH = (process.env.EXPO_BASE_URL ?? "").replace(/\/+$/, "");

/** Origin plus base path in a browser, null on a phone. */
export function webAppAddress(): string | null {
  if (process.env.EXPO_OS !== "web") return null;
  const origin = globalThis.location?.origin;
  return origin ? `${origin}${WEB_BASE_PATH}` : null;
}
