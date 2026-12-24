import LottieView from "lottie-react-native";
import { type ReactNode, useEffect } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, withTiming } from "react-native-reanimated";

import { BarButton } from "@/components/app/studio-controls";
import { SettingsGroup, SettingsRow } from "@/components/settings/device-settings-scaffold";
import { Appear } from "@/components/ui/appear";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { TextField } from "@/components/ui/text-field";
import { theme } from "@/constants/theme";
import { useAnnounce } from "@/hooks/use-announce";
import { withAlpha } from "@/lib/color";
import { showDialog } from "@/lib/dialog";
import { HOLDS_A_NAME } from "@/lib/measure";

// The parts every setup and Wi-Fi recovery step is made of.

type SetupProgressState = "active" | "complete" | "pending";

const STEP_MS = 280;
const STEP_SHIFT = 28;

export function SetupActionButton({
  accessibilityHint,
  busy = false,
  disabled = false,
  label,
  onPress,
  secondary = false,
}: {
  accessibilityHint?: string;
  busy?: boolean;
  disabled?: boolean;
  label: string;
  onPress: () => void;
  secondary?: boolean;
}) {
  return <Button accessibilityHint={accessibilityHint} disabled={disabled} label={label} loading={busy} onPress={onPress} tone={secondary ? "secondary" : "primary"} />;
}

export function SetupInlineButton({ disabled = false, label, onPress }: { disabled?: boolean; label: string; onPress: () => void }) {
  return <Button compact disabled={disabled} label={label} onPress={onPress} tone="secondary" />;
}

function StepMark({ filled }: { filled: boolean }) {
  const reduced = useReducedMotion();
  const fill = useAnimatedStyle(() => ({ opacity: withTiming(filled ? 1 : 0, { duration: reduced ? 0 : 320 }) }), [filled, reduced]);
  return (
    <View style={{ width: 22, height: 5, borderRadius: 2.5, overflow: "hidden", backgroundColor: withAlpha(theme.colors.textPrimary, 0.16) }}>
      <Animated.View style={[{ flex: 1, backgroundColor: theme.colors.accent }, fill]} />
    </View>
  );
}

/** Stays in place while the steps change under it, so only the marks move on. */
export function SetupRouteHeader({ onClose, step, totalSteps }: { onClose: () => void; step?: number; totalSteps: number }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 44, paddingBottom: 18 }}>
      <BarButton icon="close" label="Close" onPress={onClose} />
      {step ? (
        <View accessibilityLabel={`Step ${step} of ${totalSteps}`} accessible style={{ flexDirection: "row", gap: 5 }}>
          {Array.from({ length: totalSteps }, (_, index) => (
            <StepMark filled={index < step} key={index} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function SetupStageLayout({ children }: { children: ReactNode }) {
  return <View style={{ gap: 28 }}>{children}</View>;
}

/** One step. A new `sceneKey` brings the next one in from the right. */
export function SetupStageScene({ children, disableEnter = false, sceneKey }: { children: ReactNode; disableEnter?: boolean; sceneKey: string }) {
  return (
    <Appear duration={STEP_MS} disabled={disableEnter} key={sceneKey} shift={STEP_SHIFT}>
      {children}
    </Appear>
  );
}

/** A part of a step that changes while its title stays. */
export function SetupStageSwap({ children, gap = 0, swapKey }: { children: ReactNode; gap?: number; swapKey: string }) {
  return (
    <Appear duration={STEP_MS} gap={gap} key={swapKey}>
      {children}
    </Appear>
  );
}

export function SetupBottomActionBar({ children, maxWidth = theme.layout.narrowContentWidth }: { children: ReactNode; maxWidth?: number }) {
  return (
    <View pointerEvents="box-none" style={{ paddingHorizontal: theme.layout.pagePadding, paddingTop: 12, paddingBottom: 20 }}>
      <View style={{ alignSelf: "center", gap: 12, maxWidth, width: "100%" }}>{children}</View>
    </View>
  );
}

export function SetupWifiScanState() {
  const reduced = useReducedMotion();
  return (
    <View accessibilityLabel="Looking for Wi‑Fi networks" accessible style={{ alignItems: "center", paddingTop: 36 }}>
      {reduced ? (
        <ActivityIndicator color={theme.colors.textPrimary} />
      ) : (
        <LottieView autoPlay loop source={require("../../assets/animations/wifi-connection.json")} style={{ height: 200, width: 200 }} />
      )}
    </View>
  );
}

export function SetupBodyText({ children }: { children: string }) {
  return <Text style={{ color: theme.colors.textSecondary, fontSize: 17, lineHeight: 25, letterSpacing: -0.2 }}>{children}</Text>;
}

export function SetupError({ children }: { children: string }) {
  useAnnounce(children);
  return (
    <Text style={{ color: theme.colors.statusErrorMuted, fontSize: 15, lineHeight: 21 }}>
      {children}
    </Text>
  );
}

/** A failure that needs reading: the app's own dialog, once for each message. */
export function SetupFeedbackOverlay({ body, onClose, title, visible }: { body?: string | null; onClose: () => void; title: string; visible: boolean }) {
  useEffect(() => {
    if (!visible || !body) return;
    showDialog(title, body);
    onClose();
    // The dialog holds its own words; only a new message opens another.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, body, title]);
  return null;
}

function ProgressGlyph({ state }: { state: SetupProgressState }) {
  if (state === "active") return <ActivityIndicator color={theme.colors.textPrimary} size="small" />;
  if (state === "complete") return <Icon color={theme.colors.accent} name="check" size={16} weight="semibold" />;
  return null;
}

export function SetupProgressList({ steps }: { steps: { label: string; state: SetupProgressState }[] }) {
  return (
    <SettingsGroup>
      {steps.map((step) => (
        <View key={step.label} style={{ minHeight: 54, flexDirection: "row", alignItems: "center", gap: 14 }}>
          <Text style={{ flex: 1, color: step.state === "pending" ? theme.colors.textTertiary : theme.colors.textPrimary, fontSize: 17, lineHeight: 22, letterSpacing: -0.35 }}>
            {step.label}
          </Text>
          <View style={{ width: 22, height: 22, alignItems: "center", justifyContent: "center" }}>
            <ProgressGlyph state={step.state} />
          </View>
        </View>
      ))}
    </SettingsGroup>
  );
}

export function SetupSelectionCard({ label, value }: { label: string; value: string }) {
  return (
    <SettingsGroup>
      <SettingsRow title={label} value={value} />
    </SettingsGroup>
  );
}

export function SetupStepHeader({ subtitle, title }: { subtitle?: string; title: string }) {
  return (
    <View style={{ gap: 10 }}>
      <Text accessibilityRole="header" style={{ color: theme.colors.textPrimary, fontSize: 34, lineHeight: 40, fontWeight: "600", letterSpacing: -1.2 }}>
        {title}
      </Text>
      {subtitle ? <SetupBodyText>{subtitle}</SetupBodyText> : null}
    </View>
  );
}

export function SetupNumberedSteps({ steps }: { steps: string[] }) {
  return (
    <View style={{ gap: 18 }}>
      {steps.map((step, index) => (
        <View key={step} style={{ flexDirection: "row", gap: 14 }}>
          <View style={{ alignItems: "center", justifyContent: "center", width: 30, height: 30, borderRadius: 15, backgroundColor: withAlpha(theme.colors.textPrimary, 0.09) }}>
            <Text style={{ color: theme.colors.textPrimary, fontSize: 15, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{index + 1}</Text>
          </View>
          <Text style={{ color: theme.colors.textPrimary, flex: 1, fontSize: 17, lineHeight: 25, letterSpacing: -0.2, paddingTop: 2 }}>{step}</Text>
        </View>
      ))}
    </View>
  );
}

const FIELD_SURFACE = {
  minHeight: 54,
  flexDirection: "row",
  alignItems: "center",
  gap: 10,
  borderRadius: 16,
  borderCurve: "continuous",
  backgroundColor: withAlpha(theme.colors.textPrimary, 0.07),
  paddingHorizontal: 17,
} as const;

export function SetupSelectionField({ disabled = false, onPress, placeholder, value }: { disabled?: boolean; onPress: () => void; placeholder: string; value: string }) {
  return (
    <Pressable {...(value ? HOLDS_A_NAME : null)} accessibilityLabel={value ? `${placeholder}, ${value}` : placeholder} accessibilityRole="button" disabled={disabled} onPress={onPress} style={({ pressed }) => ({ ...FIELD_SURFACE, opacity: disabled ? 0.5 : pressed ? 0.7 : 1 })}>
      <Text numberOfLines={1} style={{ flex: 1, color: value ? theme.colors.textPrimary : theme.colors.textMuted, fontSize: 17, letterSpacing: -0.3 }}>
        {value || placeholder}
      </Text>
      <Icon color={theme.colors.textSecondary} name="chevronDown" size={15} weight="semibold" />
    </Pressable>
  );
}

export function SetupPasswordField({
  disabled = false,
  onChangeText,
  onToggleReveal,
  placeholder = "Password",
  revealed,
  value,
}: {
  disabled?: boolean;
  onChangeText: (value: string) => void;
  onToggleReveal: () => void;
  placeholder?: string;
  revealed: boolean;
  value: string;
}) {
  return (
    <View style={{ opacity: disabled ? 0.5 : 1 }}>
      <TextField
        accessibilityLabel={placeholder}
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect={false}
        editable={!disabled}
        label=""
        onChangeText={onChangeText}
        placeholder={placeholder}
        secureTextEntry={!revealed}
        trailing={
          <Pressable
            accessibilityLabel={revealed ? "Hide password" : "Show password"}
            accessibilityRole="button"
            disabled={disabled}
            onPress={onToggleReveal}
            style={({ pressed }) => ({ width: 44, height: 44, marginRight: -12, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.5 : 1 })}
          >
            <Icon color={theme.colors.textSecondary} name={revealed ? "eyeOff" : "eye"} size={19} />
          </Pressable>
        }
        value={value}
      />
    </View>
  );
}

export function SetupTextField({ disabled = false, onChangeText, placeholder, value }: { disabled?: boolean; onChangeText: (value: string) => void; placeholder: string; value: string }) {
  return (
    <TextField accessibilityLabel={placeholder} autoCapitalize="none" autoCorrect={false} editable={!disabled} label="" onChangeText={onChangeText} placeholder={placeholder} value={value} />
  );
}
