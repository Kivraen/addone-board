import type { Href } from "expo-router";
import type { PropsWithChildren } from "react";
import { Text, View } from "react-native";

import { CommunityScreen } from "@/components/community/community-ui";
import { theme } from "@/constants/theme";
import { SECTION_HEADING } from "@/lib/web-a11y";

/** A page to read: plain text on the page, no boxes. */
export function LegalPage({ children, fallbackHref, intro, title, updated }: PropsWithChildren<{ fallbackHref: Href; intro: string; title: string; updated: string }>) {
  return (
    <CommunityScreen fallbackHref={fallbackHref} title={title}>
      <View style={{ gap: 32 }}>
        <View style={{ gap: 12 }}>
          <LegalBodyCopy>{intro}</LegalBodyCopy>
          <Text selectable style={{ color: theme.colors.textTertiary, fontSize: 14, lineHeight: 19 }}>{`Last updated ${updated}`}</Text>
        </View>
        {children}
      </View>
    </CommunityScreen>
  );
}

export function LegalCard({ children }: PropsWithChildren) {
  return <View style={{ gap: 10 }}>{children}</View>;
}

export function LegalSectionTitle({ children }: PropsWithChildren) {
  return (
    <Text {...SECTION_HEADING} accessibilityRole="header" selectable style={{ color: theme.colors.textPrimary, fontSize: 20, lineHeight: 25, fontWeight: "600", letterSpacing: -0.5 }}>
      {children}
    </Text>
  );
}

export function LegalBodyCopy({ children }: PropsWithChildren) {
  return (
    // Not a plain 24: rounding on the iPhone then left no room for the last line of some long paragraphs.
    <Text selectable style={{ color: theme.colors.textSecondary, fontSize: 16, lineHeight: 24.02, letterSpacing: -0.1 }}>
      {children}
    </Text>
  );
}

export function LegalBullet({ children }: PropsWithChildren) {
  return (
    <View style={{ flexDirection: "row", gap: 12 }}>
      <View style={{ width: 5, height: 5, borderRadius: 3, marginTop: 10, backgroundColor: theme.colors.textTertiary }} />
      <View style={{ flex: 1 }}>
        <LegalBodyCopy>{children}</LegalBodyCopy>
      </View>
    </View>
  );
}
