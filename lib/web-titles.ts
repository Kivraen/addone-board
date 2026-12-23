// Browser tab titles by route. `segments` is what expo-router's useSegments returns.
const TITLES: Record<string, string> = {
  "account-deletion": "Delete account",
  appearance: "Appearance",
  colors: "Edit palette",
  "email-preferences": "Email preferences",
  friends: "People",
  "friends-arrange": "Manage boards",
  "friends-board": "Shared board",
  history: "History",
  "legal-consent": "Terms and privacy",
  onboarding: "Add a board",
  privacy: "Privacy policy",
  profile: "Profile",
  recovery: "Reconnect board",
  "reset-history": "Start new habit",
  routine: "Routine",
  settings: "Board settings",
  "sign-in": "Sign in",
  support: "Support",
  terms: "Terms of use",
  visibility: "Who sees it",
};

export function webTitle(segments: readonly string[]) {
  // The deepest known part of the route names the page; groups and ids have no title.
  // community/profile is "People", not the Profile tab.
  if (segments.includes("community")) return "People · AddOne";
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const title = TITLES[segments[index]];
    if (title) return `${title} · AddOne`;
  }
  return "AddOne";
}
