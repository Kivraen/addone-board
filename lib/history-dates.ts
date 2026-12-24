// The dates History shows for one column of the board. Pure.

const format = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { ...options, timeZone: "UTC" });

/** "Dec 21" */
export const shortDate = (date: string) => format(date, { day: "numeric", month: "short" });

/** "Monday, December 21" */
export const spokenDate = (date: string) => format(date, { day: "numeric", month: "long", weekday: "long" });

/** "Dec 21 – Dec 27, 2026". Null when the board has no dates. */
export function columnRange(column: (string | null)[] | undefined) {
  const dates = (column ?? []).filter((date): date is string => !!date);
  const last = dates[dates.length - 1];
  return last ? `${shortDate(dates[0])} – ${shortDate(last)}, ${last.slice(0, 4)}` : null;
}
