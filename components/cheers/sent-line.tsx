import type { ReactNode } from "react";
import { Text, View } from "react-native";

import { theme } from "@/constants/theme";

export const SENT_TEXT = { color: theme.colors.textSecondary, fontSize: 14, lineHeight: 19, letterSpacing: -0.1 } as const;

/** Under a friend's name: the symbol of a cheer or a nudge, both as wide, and what it was. */
export function SentLine({ children, habit, symbol }: { children: ReactNode; /** Which of my habits it was for, when I have several. */ habit?: string; symbol: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", gap: 6 }}>
      <View style={{ width: 17, height: 19, justifyContent: "center" }}>{symbol}</View>
      <View style={{ flex: 1, minWidth: 0 }}>
        {children}
        {habit ? <Text numberOfLines={1} style={[SENT_TEXT, { color: theme.colors.textTertiary }]}>{habit}</Text> : null}
      </View>
    </View>
  );
}
