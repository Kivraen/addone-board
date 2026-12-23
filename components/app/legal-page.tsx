import { Ionicons } from "@expo/vector-icons";
import { PropsWithChildren } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";

import { GlassCard } from "@/components/ui/glass-card";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";

interface LegalPageProps extends PropsWithChildren {
  intro: string;
  title: string;
}

export function LegalPage({ children, intro, title }: LegalPageProps) {
  return (
    <View style={{ gap: 18 }}>
      <View style={{ gap: 8, paddingHorizontal: 4 }}>
        <Text accessibilityRole="header"
          selectable
          style={{
            color: theme.colors.textPrimary,
            fontFamily: theme.typography.title.fontFamily,
            fontSize: 36,fontWeight:"600",letterSpacing:-1.3,
            lineHeight: 42,
          }}
        >
          {title}
        </Text>
        <Text
          selectable
          style={{
            color: theme.colors.textSecondary,
            fontFamily: theme.typography.body.fontFamily,
            fontSize: theme.typography.body.fontSize,
            lineHeight: theme.typography.body.lineHeight,
          }}
        >
          {intro}
        </Text>
      </View>
      {children}
    </View>
  );
}

export function LegalCard({ children }: PropsWithChildren) {
  return (
    <GlassCard
      style={{
        backgroundColor: theme.materials.panel.fill,
        gap: 12,
        paddingHorizontal: 18,
        paddingVertical: 18,
      }}
    >
      {children}
    </GlassCard>
  );
}

export function LegalSectionTitle({ children }: PropsWithChildren) {
  return (
    <Text
      selectable
      style={{
        color: theme.colors.textPrimary,
        fontFamily: theme.typography.label.fontFamily,
        fontSize: 19,fontWeight:"600",letterSpacing:-.35,
        lineHeight: 24,
      }}
    >
      {children}
    </Text>
  );
}

export function LegalBodyCopy({ children }: PropsWithChildren) {
  return (
    <Text
      selectable
      style={{
        color: theme.colors.textSecondary,
        fontFamily: theme.typography.body.fontFamily,
        fontSize: 16,
        lineHeight: 24,
      }}
    >
      {children}
    </Text>
  );
}

export function LegalActionButton(props: {
  destructive?: boolean;
  disabled?: boolean;
  label: string;
  loading?: boolean;
  onPress: () => void;
  secondary?: boolean;
}) {
  const isDisabled = props.disabled || props.loading;

  return (
    <Pressable
      accessibilityRole="button" accessibilityState={{disabled:isDisabled,busy:props.loading}} disabled={isDisabled}
      onPress={props.onPress}
      style={{
        alignItems: "center",
        justifyContent: "center",
        minHeight: 50,
        borderRadius: theme.radius.sheet,
        borderWidth: props.secondary ? 1 : 0,
        borderColor: props.secondary
          ? props.destructive
            ? withAlpha(theme.colors.statusErrorMuted, 0.18)
            : withAlpha(theme.colors.textPrimary, 0.12)
          : "transparent",
        backgroundColor: props.secondary
          ? props.destructive
            ? withAlpha(theme.colors.statusErrorMuted, 0.1)
            : withAlpha(theme.colors.bgElevated, 0.72)
          : props.destructive
            ? withAlpha(theme.colors.statusErrorMuted, 0.92)
            : theme.colors.textPrimary,
        opacity: isDisabled ? 0.6 : 1,
        paddingHorizontal: 16,
      }}
    >
      {props.loading ? (
        <ActivityIndicator color={props.secondary ? theme.colors.textPrimary : theme.colors.textInverse} />
      ) : (
        <Text
          selectable
          style={{
            color: props.secondary
              ? props.destructive
                ? theme.colors.statusErrorMuted
                : theme.colors.textPrimary
              : props.destructive
                ? theme.colors.textInverse
                : theme.colors.textInverse,
            fontFamily: theme.typography.label.fontFamily,
            fontSize: 17,fontWeight:"600",
            lineHeight: 21,
          }}
        >
          {props.label}
        </Text>
      )}
    </Pressable>
  );
}

export function LegalBullet({ children }: PropsWithChildren) {
  return (
    <View style={{ flexDirection: "row", gap: 10 }}>
      <Ionicons color={theme.colors.accentAmber} name="ellipse" size={8} style={{ marginTop: 8 }} />
      <Text
        selectable
        style={{
          color: theme.colors.textSecondary,
          flex: 1,
          fontFamily: theme.typography.body.fontFamily,
          fontSize: theme.typography.body.fontSize,
          lineHeight: theme.typography.body.lineHeight,
        }}
      >
        {children}
      </Text>
    </View>
  );
}
