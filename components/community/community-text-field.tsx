import { Text, TextInput, type TextInputProps, View } from "react-native";

import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";

export function CommunityTextField(
  props: TextInputProps & { label: string; error?: string | null; helper?: string | null; prefix?: string },
) {
  const { label, error, helper, prefix, style, ...inputProps } = props;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
        <Text style={{ color: theme.colors.textPrimary, fontSize: 15, fontWeight: "500" }}>{label}</Text>
        {error ? (
          <Text accessibilityLiveRegion="polite" numberOfLines={2} style={{ flexShrink: 1, color: theme.colors.statusErrorMuted, fontSize: 13, textAlign: "right" }}>
            {error}
          </Text>
        ) : null}
      </View>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          borderRadius: 12,
          borderCurve: "continuous",
          borderWidth: 1,
          borderColor: error ? withAlpha(theme.colors.statusErrorMuted, 0.32) : withAlpha(theme.colors.textPrimary, 0.1),
          backgroundColor: withAlpha(theme.colors.bgBase, 0.72),
          paddingHorizontal: 14,
        }}
      >
        {prefix ? <Text style={{ color: theme.colors.textSecondary, fontSize: 16, marginRight: 2 }}>{prefix}</Text> : null}
        <TextInput
          accessibilityLabel={label}
          placeholderTextColor={theme.colors.textMuted}
          style={[
            {
              flex: 1,
              minHeight: 50,
              color: theme.colors.textPrimary,
              fontFamily: theme.typography.body.fontFamily,
              fontSize: 16,
            },
            style,
          ]}
          {...inputProps}
        />
      </View>
      {helper && !error ? <Text style={{ color: theme.colors.textTertiary, fontSize: 13, lineHeight: 18 }}>{helper}</Text> : null}
    </View>
  );
}
