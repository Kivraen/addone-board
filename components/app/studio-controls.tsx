import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import type { ReactNode } from "react";
import { Text, useWindowDimensions, View } from "react-native";
import { UpdateDot } from "@/components/settings/update-dot";
import { Busy } from "@/components/ui/busy";
import { Icon, type IconName } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { isWideWebLayout } from "@/lib/web-layout";

/** A button in a page's top bar: back, more, settings. Round, or longer with a word in it. */
export function BarButton({ color = theme.colors.textPrimary, disabled, dot, icon, label, onPress, text }: { /** Of the word or the symbol. */ color?: string; disabled?: boolean; /** Something new waits behind it. */ dot?: boolean; /** Not needed with a word. */ icon?: IconName; label: string; onPress: () => void; text?: string }) {
  return (
    <Press
      accessibilityLabel={label}
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      feedback={isLiquidGlassAvailable() ? "none" : "push"}
      style={{ opacity: disabled ? 0.45 : 1 }}
    >
      <GlassView
        colorScheme="dark"
        isInteractive
        style={{
          minWidth: 44,
          height: 44,
          borderRadius: 22,
          paddingHorizontal: text ? 16 : 0,
          flexDirection: "row",
          gap: 7,
          alignItems: "center",
          justifyContent: "center",
          // Also under glass, which iOS leaves out while the page around it is still fading in.
          backgroundColor: withAlpha(theme.colors.textPrimary, isLiquidGlassAvailable() ? 0.06 : 0.09),
        }}
      >
        {icon ? <Icon color={color} name={icon} size={text ? 16 : 18} weight="semibold" /> : null}
        {text ? <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ color, fontSize: 15, lineHeight: 20, fontWeight: "600", letterSpacing: -0.2 }}>{text}</Text> : null}
      </GlassView>
      {dot ? (
        <View pointerEvents="none" style={{ position: "absolute", top: 2, right: 2 }}>
          <UpdateDot />
        </View>
      ) : null}
    </Press>
  );
}

export function StudioBack({ onPress, label = "Back", disabled }: { onPress: () => void; label?: string; disabled?: boolean }) {
  return <BarButton disabled={disabled} icon="back" label={label} onPress={onPress} />;
}

/** The page's own step, top right: Apply, Save. */
export function StudioAction({
  label,
  onPress,
  disabled,
  busy,
  accessibilityLabel,
  quiet,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  busy?: boolean;
  accessibilityLabel?: string;
  /** Not the step that finishes the page. */
  quiet?: boolean;
}) {
  const blocked = !!(busy || disabled);
  const color = disabled ? theme.colors.textTertiary : quiet ? theme.colors.textPrimary : theme.colors.textInverse;
  return (
    <Press
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ busy, disabled: blocked }}
      disabled={blocked}
      onPress={onPress}
      feedback="push"
      style={{
        minHeight: 44,
        paddingHorizontal: 20,
        borderRadius: 22,
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: disabled || quiet ? withAlpha(theme.colors.textPrimary, quiet ? 0.09 : 0.07) : theme.colors.control,
      }}
    >
      <Busy busy={Boolean(busy)} color={color}>
        <Text maxFontSizeMultiplier={1.5} numberOfLines={1} style={{ fontSize: 16, fontWeight: "600", letterSpacing: -0.25, color }}>{label}</Text>
      </Busy>
    </Press>
  );
}

export function StudioTitle({ title, action }: { title: string; action?: ReactNode }) {
  return (
    // With large text the action goes below: beside it the word would break in the middle.
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
      <Text
        accessibilityRole="header"
        // Large already: beyond this a long word breaks in the middle.
        maxFontSizeMultiplier={1.6}
        style={{
          color: theme.colors.textPrimary,
          fontSize: 37,
          fontWeight: "600",
          letterSpacing: -1.35,
          flexShrink: 1,
        }}
      >
        {title}
      </Text>
      {action}
    </View>
  );
}

export function StudioHeader({ left, title, action }: { left: ReactNode; title: string; action?: ReactNode }) {
  const wide = isWideWebLayout(useWindowDimensions().width);
  if (wide) {
    return (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 18, minHeight: 48 }}>
        {left}
        <View style={{ flex: 1, minWidth: 0 }}>{title ? <StudioTitle title={title} /> : null}</View>
        {action}
      </View>
    );
  }
  return (
    <View style={{ gap: 18 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 44 }}>
        {left}
        {action}
      </View>
      {title ? <StudioTitle title={title} /> : null}
    </View>
  );
}
