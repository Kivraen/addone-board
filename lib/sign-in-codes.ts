/** The server's sentence when the day's sign-in codes are used up (supabase/functions/_shared/sign-in-code.ts). */
const USED_UP_TODAY = /all its sign-in codes for today/i;

/** When codes come again, in this person's own time, such as "4:00 PM". null: the server said something else. */
export function codesComeAgainAt(message: string, now = new Date(), timeZone?: string): string | null {
  if (!USED_UP_TODAY.test(message)) return null;
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return next.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", ...(timeZone ? { timeZone } : {}) });
}
