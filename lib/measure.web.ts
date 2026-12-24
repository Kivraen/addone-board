// Tells the page's visit counter (web/measure/measure.js) what the app knows: the screen and the steps.
// The counter decides whether anything is sent, and sees presses by itself.

const tell = (entry: unknown[]) => {
  const page = window as unknown as { addoneMeasure?: unknown[][] };
  try {
    (page.addoneMeasure ??= []).push(entry);
  } catch (error) {
    // Counting never stops the app.
    console.warn("Not counted:", error);
  }
};

/** Set by web/app/build.mjs when the build has a Google Analytics ID. */
export const canMeasure = process.env.EXPO_PUBLIC_WEB_MEASURE === "1";

// No ids, dates or addresses: they would say whose board it is.
const KEPT = ["completion_path", "connection_path", "entry_point", "next_state", "to_version"];

/** The route's pattern, such as "devices/[deviceId]/history", never its address. */
export function measureScreen(pattern: string) {
  if (canMeasure) tell(["screen", `/${pattern}`]);
}

export function measureEvent(name: string, properties: Record<string, unknown> = {}) {
  if (!canMeasure) return;
  const kept = Object.fromEntries(KEPT.filter((key) => typeof properties[key] === "string").map((key) => [key, properties[key]]));
  // Google Analytics takes only letters, digits and underscores.
  tell(["event", name.replace(/[^a-z0-9]+/gi, "_").toLowerCase(), kept]);
}

/** For a button that shows what a person typed: its words are never sent, even when they are also in our code. */
export const HOLDS_A_NAME = { dataSet: { measurePrivate: "" } };

export function askAboutMeasuring() {
  tell(["ask"]);
}
