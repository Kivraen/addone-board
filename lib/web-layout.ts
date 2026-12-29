// Browser layout breakpoint. From this width the tab screens show a side rail and
// Home puts the board beside its details. Native phones keep the phone layout even
// when they are turned sideways.
export const WIDE_LAYOUT_MIN_WIDTH = 960;
export const SIDE_RAIL_WIDTH = 216;

export function isWideWebLayout(width: number, os: string | undefined = process.env.EXPO_OS) {
  return os === "web" && width >= WIDE_LAYOUT_MIN_WIDTH;
}

/** The iPhone's floating bar with the check-in beside it. A phone's browser gets the same one. */
export function usesDock(width: number, os: string | undefined = process.env.EXPO_OS) {
  return os === "ios" || (os === "web" && width < WIDE_LAYOUT_MIN_WIDTH);
}

/** A page on a computer: it starts beside the side navigation and uses the window's width. */
export const WIDE_PAGE = {
  bottomInset: 48,
  contentContainerStyle: { paddingHorizontal: 40, paddingTop: 28 },
  contentMaxWidth: 1360,
};

// Before the app itself there is nothing to go to.
const WITHOUT_SIDE_NAV = ["/sign-in", "/legal-consent", "/auth", "/review-preview", "/dev"];

export function hasSideNav(pathname: string) {
  return !WITHOUT_SIDE_NAV.some((path) => pathname === path || pathname.startsWith(`${path}/`));
}

const PROFILE_PAGES = ["/profile", "/profile/edit", "/profile/color", "/community/profile", "/settings", "/versions", "/support", "/report-problem", "/privacy", "/terms", "/licenses", "/email-preferences", "/notifications", "/account-deletion"];

/** The tab a page belongs to. */
export function sideNavTab(pathname: string): "/" | "/friends" | "/profile" {
  if (PROFILE_PAGES.includes(pathname)) return "/profile";
  return pathname.startsWith("/friends") || pathname.startsWith("/community") ? "/friends" : "/";
}
