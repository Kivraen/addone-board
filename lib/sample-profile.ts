import type { SocialProfile } from "@/types/addone";

export const DEMO_PROFILE_USER_ID = "demo-user";

// A complete profile: without one, People would ask to finish it first, also for App Review.
const SAMPLE: SocialProfile = {
  avatarUrl: null,
  displayName: "Ava Moreno",
  firstName: "Ava",
  lastName: "Moreno",
  updatedAt: "2026-01-01T00:00:00.000Z",
  userId: DEMO_PROFILE_USER_ID,
  username: "avamoreno",
};

/** The sample board's person, kept only while the app is open. */
export const sampleProfile = { current: SAMPLE };

/** Nothing the last visitor typed or uploaded shows up for the next one. */
export function resetSampleProfile() {
  sampleProfile.current = SAMPLE;
}
