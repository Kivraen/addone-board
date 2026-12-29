/** The iPhone's own navigation bar. Elsewhere the bar is drawn in the page (`components/layout/page-bar.tsx`). */
export const HAS_NATIVE_BAR = process.env.EXPO_OS === "ios";

/**
 * The bar is there from the first frame of a push, empty until the page fills it, so nothing moves
 * when it does. No color behind it: the system softens what scrolls under its buttons.
 */
export const PAGE_BAR = HAS_NATIVE_BAR
  ? ({ headerBackVisible: false, headerShadowVisible: false, headerShown: true, headerStyle: undefined, headerTitle: "", headerTitleAlign: "center", headerTransparent: true } as const)
  : ({ headerShown: false } as const);

/** The routes that open with it. A page that is missing here still gets its bar, a moment later. */
const PAGES = new Set([
  "account-deletion",
  "boards",
  "cheers",
  "community/find",
  "community/people",
  "community/profile",
  "community/report",
  "community/u/[handle]",
  "email-preferences",
  "friends-board/[membershipId]",
  "friends-board/animation/[membershipId]",
  "history",
  "licenses",
  "notifications",
  "onboarding/index",
  "privacy",
  "profile/color",
  "profile/edit",
  "recovery",
  "report-problem",
  "review-preview",
  "settings",
  "start-habit",
  "support",
  "terms",
  "versions",
]);

export function pageBarFor(routeName: string) {
  return PAGES.has(routeName) ? PAGE_BAR : ({ headerShown: false } as const);
}
