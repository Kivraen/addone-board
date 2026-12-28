/** What the case of a board is printed in. `null` is the speckled white of the first boards. */
export type CaseColor = string | null;

export const CASE_COLORS: { color: CaseColor; name: string; swatch: string }[] = [
  { color: null, name: "Speckled white", swatch: "#D5D2CC" },
  { color: "#F0EEEA", name: "White", swatch: "#F0EEEA" },
  { color: "#8E9297", name: "Gray", swatch: "#8E9297" },
  { color: "#35373B", name: "Black", swatch: "#35373B" },
  { color: "#EE7A2B", name: "Orange", swatch: "#EE7A2B" },
  { color: "#2F62B5", name: "Blue", swatch: "#2F62B5" },
];

export function caseColorName(color: CaseColor) {
  return CASE_COLORS.find((entry) => entry.color === color)?.name ?? color ?? "";
}

/** The dark case that was a switch for all boards up to app 2.3. */
export const GRAPHITE = "#35373B";

/** A color picked on this device wins until the account has it. */
export function caseColorOf(device: { caseColor?: CaseColor; id: string }, waiting: Record<string, CaseColor>): CaseColor {
  return device.id in waiting ? waiting[device.id] : device.caseColor ?? null;
}

/**
 * What to do with a picked color. While a save is on its way the account may still get another color,
 * so having the picked one now doesn't mean that it stays.
 */
export function caseColorStep(input: { account: CaseColor; last?: CaseColor; picked: CaseColor; saving: boolean }): "arrived" | "send" | "sent" {
  if (input.saving) return input.last === input.picked ? "sent" : "send";
  if (input.account === input.picked) return "arrived";
  return input.last === input.picked ? "sent" : "send";
}

/** The outline of the case in the board's picture (lib/board-photo.ts), without the button. */
export const CASE_OUTLINE =
  "M4 86L5 81L6 77L9 68L12 62L16 56L19 52L27 44L48 26L60 16L66 12L74 8L83 5L88 4L978 4L983 5L992 8L1000 12L1006 16L1018 26L1039 44L1046 51L1050 56L1054 62L1057 68L1060 77L1061 81L1062 86L1062 132L1059 281L1057 380L1056 403L1055 408L1052 417L1047 427L1045 430L1042 434L1032 444L1028 447L1018 453L1016 454L1007 457L997 459L69 459L63 458L59 457L50 454L46 452L41 449L35 445L23 433L19 427L14 417L11 408L10 403L9 384L8 334L5 182L4 131z";
