import type { ReactNode } from "react";
import { Text, useWindowDimensions, View } from "react-native";

import { ScreenView } from "@/components/layout/screen-frame";
import { theme } from "@/constants/theme";
import { isWideWebLayout } from "@/lib/web-layout";

/** One centred message on a page of its own, with its buttons at the bottom. */
export function MessageScreen(props: { title: string; body?: string; children?: ReactNode; detail?: string; media?: ReactNode }) {
  // On a phone the buttons are at the thumb; in a wide window they stay by the words.
  const wide = isWideWebLayout(useWindowDimensions().width);
  return (
    <ScreenView contentMaxWidth={theme.layout.narrowContentWidth}>
      <View style={{ flex: 1, alignItems: "center", justifyContent: wide ? "flex-end" : "center", gap: 12, paddingBottom: wide ? 32 : 40 }}>
        {props.media ? <View style={{ paddingBottom: 12 }}>{props.media}</View> : null}
        <Text accessibilityRole="header" style={{ color: theme.colors.textPrimary, fontSize: 28, lineHeight: 34, fontWeight: "600", letterSpacing: -0.9, textAlign: "center" }}>
          {props.title}
        </Text>
        {props.body ? (
          <Text selectable style={{ maxWidth: 330, color: theme.colors.textSecondary, fontSize: 17, lineHeight: 24, letterSpacing: -0.3, textAlign: "center" }}>
            {props.body}
          </Text>
        ) : null}
        {props.detail ? (
          <Text numberOfLines={4} selectable style={{ maxWidth: 330, color: theme.colors.textTertiary, fontSize: 13, lineHeight: 18, textAlign: "center" }}>
            {props.detail}
          </Text>
        ) : null}
      </View>
      {props.children ? <View style={{ flex: wide ? 1.2 : undefined, gap: 10 }}>{props.children}</View> : null}
    </ScreenView>
  );
}
