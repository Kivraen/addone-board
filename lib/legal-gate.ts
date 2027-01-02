// Flows that hold something real, such as a board halfway onto the Wi-Fi: new terms that come out
// meanwhile wait until they are done.
const FINISH_FIRST = new Set(["onboarding", "recovery"]);

/**
 * Whether the page has to wait for the terms. `wasIn`: this person was in the app since it opened.
 * A link straight into one of those flows has nothing to finish yet, so it asks first.
 */
export function asksForTerms({ isRequired, segments, wasIn }: { isRequired: boolean; segments: readonly string[]; wasIn: boolean }) {
  return isRequired && !(wasIn && segments.some((segment) => FINISH_FIRST.has(segment)));
}

/** Whether what this device remembers ("user|terms|privacy") is an acceptance by this user, of whichever version. */
export function isAcceptanceOf(remembered: string | null, userId: string) {
  return remembered?.startsWith(`${userId}|`) ?? false;
}
