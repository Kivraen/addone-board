import { Ionicons } from "@expo/vector-icons";
import { Pressable, Text, View } from "react-native";

import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";

function LegalInlineLink({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Text
      onPress={onPress}
      style={{
        color: theme.colors.textPrimary,
        fontFamily: theme.typography.label.fontFamily,
        textDecorationColor: withAlpha(theme.colors.textPrimary, 0.6),
        textDecorationLine: "underline",
      }}
    >
      {label}
    </Text>
  );
}

export function LegalConsentRow(props: {
  accepted: boolean;
  disabled?: boolean;
  onOpenPrivacy: () => void;
  onOpenTerms: () => void;
  onToggle?: () => void;
  subtitle?: string | null;
}) {
  const canToggle = Boolean(props.onToggle) && !props.disabled;

  return (
    <View style={{ flexDirection: "row", gap: 12, alignItems: "flex-start" }}>
      <Pressable
        accessibilityLabel={props.accepted ? "Accepted legal terms" : "Accept legal terms"}
        accessibilityRole="checkbox"
        aria-checked={props.accepted}
        accessibilityState={{ checked: props.accepted, disabled: !canToggle }}
        disabled={!canToggle}
        hitSlop={11}
        onPress={props.onToggle}
        style={{
          width: 22,
          height: 22,
          // Centers the 22px box vertically against the 20px first-line of
          // the text (was marginTop:2 which pushed the box ~3px below the
          // text's first-line center, looked misaligned in screenshots).
          marginTop: -1,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 7,
          borderWidth: 1.5,
          borderColor: props.accepted ? "transparent" : withAlpha(theme.colors.textPrimary, 0.34),
          backgroundColor: props.accepted ? theme.colors.accentSuccess : withAlpha(theme.colors.bgCanvas, 0.24),
          opacity: props.disabled ? 0.72 : 1,
        }}
      >
        {props.accepted ? <Ionicons color={theme.colors.textInverse} name="checkmark" size={15} /> : null}
      </Pressable>

      <View style={{ flex: 1, gap: props.subtitle ? 4 : 0 }}>
        <Text
          style={{
            color: theme.colors.textSecondary,
            fontFamily: theme.typography.body.fontFamily,
            fontSize: 14,
            lineHeight: 20,
          }}
        >
          I agree to the <LegalInlineLink label="Terms of Use" onPress={props.onOpenTerms} /> and{" "}
          <LegalInlineLink label="Privacy Policy" onPress={props.onOpenPrivacy} />. AddOne may send onboarding, habit,
          and product emails that I can unsubscribe from.
        </Text>
        {props.subtitle ? (
          <Text
            style={{
              color: theme.colors.textMuted,
              fontFamily: theme.typography.micro.fontFamily,
              fontSize: theme.typography.micro.fontSize,
              letterSpacing: theme.typography.micro.letterSpacing,
              lineHeight: theme.typography.micro.lineHeight,
              textTransform: "uppercase",
            }}
          >
            {props.subtitle}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
