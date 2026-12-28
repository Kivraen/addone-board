// Browser tab titles by route. `segments` is what expo-router's useSegments returns.
const TITLES: Record<string, string> = {
  "+not-found": "Page not found",
  "account-deletion": "Delete account",
  "after-check-in": "Animations and art",
  animation: "Animation",
  appearance: "Colors and brightness",
  art: "Art",
  boards: "Your boards",
  case: "Case color",
  celebration: "Celebration",
  cheers: "Cheers",
  colors: "Edit palette",
  "email-preferences": "Emails",
  draw: "Draw",
  edit: "Edit profile",
  firmware: "Firmware",
  friends: "People",
  "friends-arrange": "Manage boards",
  "friends-board": "Shared board",
  history: "History",
  "legal-consent": "Terms and privacy",
  licenses: "Licenses",
  notifications: "Notifications",
  onboarding: "Add a board",
  privacy: "Privacy policy",
  profile: "Profile",
  recovery: "Reconnect board",
  "review-preview": "Sample",
  "reset-history": "Start new habit",
  restore: "Move a habit here",
  routine: "Routine",
  settings: "Settings",
  "sign-in": "Sign in",
  "start-habit": "Start a habit",
  support: "Support",
  "report-problem": "Report a problem",
  terms: "Terms of use",
  versions: "Versions",
  visibility: "Who sees this board",
};

const COMMUNITY_TITLES: Record<string, string> = { profile: "Blocked people", report: "Report" };

export function webTitle(segments: readonly string[], handle?: string | null) {
  // The deepest known part of the route names the page; groups and ids have no title.
  const community = segments.indexOf("community");
  if (community >= 0) {
    const page = segments[community + 1];
    if (page === "u" && handle) return `@${handle} · AddOne`;
    return `${COMMUNITY_TITLES[page] ?? "People"} · AddOne`;
  }
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const title = TITLES[segments[index]];
    if (title) return `${title} · AddOne`;
  }
  return "AddOne";
}
