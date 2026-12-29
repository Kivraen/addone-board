import type { ReactNode } from "react";
import { useWindowDimensions, View, type ViewStyle } from "react-native";

import { isWideWebLayout } from "@/lib/web-layout";

const SIDE_WIDTH = 420;
// The board stays in view while a long list beside it scrolls, under the page's bar. Browsers only.
const STICKY = { position: "sticky", top: 92 } as unknown as ViewStyle;

/** The board above its settings on a phone, large beside them on a computer. */
export function BoardBeside({ board, children, gap, onPhone = true }: { board: ReactNode; children: ReactNode; gap: number; /** Whether a phone shows the board too. */ onPhone?: boolean }) {
  const wide = isWideWebLayout(useWindowDimensions().width);
  if (!wide) {
    return (
      <View style={{ gap }}>
        {onPhone ? board : null}
        {children}
      </View>
    );
  }
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 64 }}>
      <View style={[{ flex: 1, minWidth: 0 }, STICKY]}>{board}</View>
      <View style={{ width: SIDE_WIDTH, flexShrink: 0, gap }}>{children}</View>
    </View>
  );
}
