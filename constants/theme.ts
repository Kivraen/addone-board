export const theme = {
  colors: {
    bgBase: "#090A0B",
    control: "#EAEAE7",
    bgCanvas: "#090A0B",
    bgSurface: "#101113",
    bgElevated: "#1C1D20",
    bgOverlay: "rgba(17,21,27,0.78)",
    bgStrong: "#24262A",
    strokeSubtle: "#24272C",
    borderSoft: "rgba(244,245,247,0.06)",
    borderStrong: "rgba(244,245,247,0.12)",
    textPrimary: "#F9F9F9",
    textSecondary: "#BCBDC1",
    textTertiary: "#999CA1",
    textMuted: "#94979B",
    textInverse: "#0A0B0D",
    /** Where no board is meant. Everywhere else: useAccent(), the board's own colour. */
    accent: "#F9F9F9",
    statusErrorMuted: "#FF9589",
    /** Something waits for the person, and nothing is lost: a board that is offline. */
    statusWarning: "#FF9F45",
    /** Something new waits: Update on Home. Not a colour of the board or of a warning. */
    news: "#3DDBC1",
    overlayScrim: "rgba(0,0,0,0.48)",
    overlayHighlight: "rgba(255,255,255,0.04)",
  },
  spacing: {
    4: 4,
    8: 8,
    12: 12,
    16: 16,
    20: 20,
    24: 24,
    32: 32,
    40: 40,
  },
  radius: {
    sm: 8,
    card: 22,
    sheet: 16,
    pill: 16,
    hero: 22,
    full: 999,
  },
  layout: {
    pagePadding: 24,
    sectionGap: 22,
    /** From the large title to what comes first, and on a computer from the bar that holds it. */
    underTitle: 24,
    underWideTitle: 36,
    /** Between groups on a page. */
    groupGap: 32,
    /** From a page's side to the words on a surface, and to the label above and the note below it. */
    surfaceInset: 18,
    scrollTop: 18,
    scrollBottom: 32,
    tabScrollBottom: 128,
    maxContentWidth: 760,
    narrowContentWidth: 560,
  },
  typography: {
    display: { fontSize: 30, lineHeight: 34, fontFamily: process.env.EXPO_OS === "android" ? "Rubik" : "System" },
    title: { fontSize: 22, lineHeight: 26, fontFamily: process.env.EXPO_OS === "android" ? "Rubik" : "System" },
    body: { fontSize: 15, lineHeight: 22, fontFamily: process.env.EXPO_OS === "android" ? "Rubik" : "System" },
    label: { fontSize: 15, lineHeight: 20, fontFamily: process.env.EXPO_OS === "android" ? "Rubik" : "System" },
    micro: {
      fontSize: 11,
      lineHeight: 14,
      fontFamily: process.env.EXPO_OS === "android" ? "Rubik" : "System",
      letterSpacing: 0.9,
      textTransform: "uppercase" as const,
    },
  },
  materials: {
    panel: {
      fill: "#17181B",
      fillStrong: "#161719",
      border: "rgba(244,245,247,0.08)",
      borderStrong: "rgba(244,245,247,0.12)",
      highlight: "transparent",
    },
  },
  shadows: {
    floating: "0px 18px 48px rgba(0, 0, 0, 0.32)",
    panel: "0px 5px 16px rgba(0, 0, 0, 0.14)",
  },
  motion: {
    press: { duration: 140 },
    board: { duration: 250 },
    sheet: { duration: 320 },
    reward: { duration: 420 },
  },
};

export type Theme = typeof theme;
