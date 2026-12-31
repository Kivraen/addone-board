import { type ReactNode, type Ref, useState } from "react";
import { Text, TextInput, type TextInputProps, type TextStyle, View, type TextInputInstance } from "react-native";

import { theme } from "@/constants/theme";
import { useAnnounce } from "@/hooks/use-announce";
import { withAlpha } from "@/lib/color";

// A field of several lines is as high as its text.
const GROWS = process.env.EXPO_OS === "web" ? ({ fieldSizing: "content" } as unknown as TextStyle) : null;
// The whole field shows the focus; the browser would frame the text alone.
const NO_OUTLINE = process.env.EXPO_OS === "web" ? ({ outlineStyle: "none" } as unknown as TextStyle) : null;

export function TextField(
  props: TextInputProps & { label: string; error?: string | null; helper?: string | null; prefix?: string; ref?: Ref<TextInputInstance>; showCount?: boolean; trailing?: ReactNode },
) {
  const { label, error, helper, prefix, ref, showCount, style, trailing, onBlur, onFocus, ...inputProps } = props;
  useAnnounce(error);
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 10 }}>
      {label ? <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12, paddingHorizontal: theme.layout.surfaceInset }}>
        <Text style={{ flexShrink: 1, color: theme.colors.textSecondary, fontSize: 15, lineHeight: 20, fontWeight: "500", letterSpacing: -0.15 }}>{label}</Text>
        {error ? (
          <Text numberOfLines={2} style={{ flexShrink: 1, color: theme.colors.statusErrorMuted, fontSize: 14, lineHeight: 19, textAlign: "right" }}>
            {error}
          </Text>
        ) : showCount && inputProps.maxLength ? (
          <Text maxFontSizeMultiplier={1.6} style={{ flexShrink: 0, color: theme.colors.textTertiary, fontSize: 14, lineHeight: 20, fontVariant: ["tabular-nums"] }}>
            {`${inputProps.value?.length ?? 0} / ${inputProps.maxLength}`}
          </Text>
        ) : null}
      </View> : null}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          borderRadius: 16,
          borderCurve: "continuous",
          borderWidth: 1,
          borderColor: error ? withAlpha(theme.colors.statusErrorMuted, 0.5) : focused ? withAlpha(theme.colors.textPrimary, 0.5) : "transparent",
          backgroundColor: withAlpha(theme.colors.textPrimary, 0.07),
          // Its frame is part of that.
          paddingHorizontal: theme.layout.surfaceInset - 1,
        }}
      >
        {prefix ? <Text style={{ color: theme.colors.textSecondary, fontSize: 16, marginRight: 2 }}>{prefix}</Text> : null}
        <TextInput
          accessibilityLabel={label}
          ref={ref}
          numberOfLines={process.env.EXPO_OS === "web" && inputProps.multiline ? 1 : undefined}
          placeholderTextColor={theme.colors.textMuted}
          style={[
            {
              flex: 1,
              minWidth: 0,
              minHeight: 52,
              color: theme.colors.textPrimary,
              fontFamily: theme.typography.body.fontFamily,
              fontSize: 17,
              letterSpacing: -0.3,
            },
            inputProps.multiline ? [{ paddingTop: 15, paddingBottom: 15, lineHeight: 22 }, GROWS] : null,
            NO_OUTLINE,
            style,
          ]}
          {...inputProps}
          onBlur={(event) => {
            setFocused(false);
            onBlur?.(event);
          }}
          onFocus={(event) => {
            setFocused(true);
            onFocus?.(event);
          }}
        />
        {trailing}
      </View>
      {helper && !error ? <Text style={{ color: theme.colors.textTertiary, fontSize: 14, lineHeight: 19, letterSpacing: -0.05, paddingHorizontal: theme.layout.surfaceInset }}>{helper}</Text> : null}
    </View>
  );
}
