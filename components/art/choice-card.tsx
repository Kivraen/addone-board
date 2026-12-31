import type { ReactNode } from "react";
import { Text, useWindowDimensions, View } from "react-native";

import { GlassCard } from "@/components/ui/glass-card";
import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";

const c = theme.colors;

/** One thing to choose: what it is, when it plays, a picture of what is chosen now. A tap opens all of them. */
export function ChoiceCard({ detail, onPress, picture, title, value }: { detail: string; onPress: () => void; picture: ReactNode; title: string; value: string }) {
  // On the narrowest phones the words need the room.
  const pictureWidth = useWindowDimensions().width < 350 ? 92 : 132;
  return (
    <Press accessibilityHint={detail} accessibilityLabel={`${title}: ${value}`} accessibilityRole="button" onPress={onPress}>
      <GlassCard style={{ paddingHorizontal: 18, paddingVertical: 16 }}>
        <View style={{ alignItems: "center", flexDirection: "row", gap: 14 }}>
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={{ color: c.textSecondary, fontSize: 15, lineHeight: 20, letterSpacing: -0.15 }}>{title}</Text>
            <Text adjustsFontSizeToFit minimumFontScale={0.7} numberOfLines={1} style={{ color: c.textPrimary, fontSize: 21, lineHeight: 26, fontWeight: "600", letterSpacing: -0.45 }}>
              {value}
            </Text>
            <Text style={{ color: c.textTertiary, fontSize: 14, lineHeight: 19, letterSpacing: -0.05 }}>{detail}</Text>
          </View>
          <View style={{ width: pictureWidth }}>{picture}</View>
          <Icon color={withAlpha(c.textPrimary, 0.34)} name="chevron" size={13} weight="semibold" />
        </View>
      </GlassCard>
    </Press>
  );
}
