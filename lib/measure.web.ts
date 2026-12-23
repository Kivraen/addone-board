// Tells the page's visit counter (web/measure/measure.js) what the app knows: the screen and the steps.
// The counter decides whether anything is sent, and sees presses by itself.

const queue = (): unknown[][] => {
  const page = window as unknown as { addoneMeasure?: unknown[][] };
  return (page.addoneMeasure ??= []);
};

/** Set by web/app/build.mjs when the build has a Google Analytics ID. */
export const canMeasure = process.env.EXPO_PUBLIC_WEB_MEASURE === "1";

// No ids, dates or addresses: they would say whose board it is.
const KEPT = ["completion_path", "connection_path", "entry_point", "next_state", "to_version"];

/** The route's pattern, such as "devices/[deviceId]/history", never its address. */
export function measureScreen(pattern: string) {
  if (canMeasure) queue().push(["screen", `/${pattern}`]);
}

export function measureEvent(name: string, properties: Record<string, unknown> = {}) {
  if (!canMeasure) return;
  const kept = Object.fromEntries(KEPT.filter((key) => typeof properties[key] === "string").map((key) => [key, properties[key]]));
  // Google Analytics takes only letters, digits and underscores.
  queue().push(["event", name.replace(/[^a-z0-9]+/gi, "_").toLowerCase(), kept]);
}

export function askAboutMeasuring() {
  queue().push(["ask"]);
}
