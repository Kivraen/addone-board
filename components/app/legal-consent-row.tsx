import { Pressable, Text, View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";

function LegalInlineLink({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Text
      accessibilityRole="link"
      onPress={(event) => {
        // In a browser the press would also reach the sentence around it.
        event.stopPropagation();
        onPress();
      }} style={{ color: theme.colors.textPrimary, fontWeight: "500" }}>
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
          width: 24,
          height: 24,
          // The box is centred on the first line of the text.
          marginTop: -2,
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 12,
          borderWidth: 1.5,
          borderColor: props.accepted ? theme.colors.control : withAlpha(theme.colors.textPrimary, 0.34),
          backgroundColor: props.accepted ? theme.colors.control : "transparent",
          opacity: props.disabled ? 0.6 : 1,
        }}
      >
        {props.accepted ? <Icon color={theme.colors.textInverse} name="check" size={13} weight="semibold" /> : null}
      </Pressable>
      <Text
        // The box is what a screen reader uses; for a finger the sentence is the bigger target.
        onPress={canToggle ? props.onToggle : undefined}
        suppressHighlighting
        style={{ flex: 1, color: theme.colors.textSecondary, fontSize: 14, lineHeight: 20, letterSpacing: -0.05 }}
      >
        I agree to the <LegalInlineLink label="Terms of Use" onPress={props.onOpenTerms} /> and{" "}
        <LegalInlineLink label="Privacy Policy" onPress={props.onOpenPrivacy} />.
      </Text>
    </View>
  );
}
