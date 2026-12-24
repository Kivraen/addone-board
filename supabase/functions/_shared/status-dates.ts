import type { FixedDate } from "./status-email.ts";

/**
 * What runs out on a known day and needs a person. The status mails warn 30 days ahead, then weekly.
 * The list is empty here, because every server has its own dates. An example:
 *
 *   { action: "Make a new one and save it in the settings.", name: "Access token", on: "2030-01-31" },
 */
export const FIXED_DATES: FixedDate[] = [];
