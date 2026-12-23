import { Ionicons } from "@expo/vector-icons";
import {StudioAction, StudioBack, StudioHeader} from "@/components/app/studio-controls";

import { Stack, useRouter } from "expo-router";
import { PropsWithChildren, ReactNode } from "react";
import { Pressable, StyleProp, Text, View, ViewStyle } from "react-native";

import { ScreenScrollView } from "@/components/layout/screen-frame";
import { GlassCard } from "@/components/ui/glass-card";
import { theme } from "@/constants/theme";
import { useDeviceSettingsDraft } from "@/hooks/use-device-settings-draft";
import { withAlpha } from "@/lib/color";
import { isDeviceControlReady } from "@/lib/device-recovery";
import { deviceSettingsPath } from "@/lib/device-routes";
import { AddOneDevice } from "@/types/addone";

// iOS and browsers draw the header in the page; Android uses the stack header.
const hasPageHeader = process.env.EXPO_OS !== "android";
const SETTINGS_SURFACE_PADDING_HORIZONTAL = 18;
const SETTINGS_SURFACE_PADDING_VERTICAL = 18;
const SETTINGS_LIST_GAP = 2;
const SETTINGS_LIST_PADDING_VERTICAL = 8;
const SETTINGS_ROW_MIN_HEIGHT = 66;
const SETTINGS_ROW_TEXT_GAP = 3;

export const SETTINGS_PAGE_GAP = 24;
export const SETTINGS_SURFACE_GAP = 18;
export const SETTINGS_HEADER_GAP = 6;
export const SETTINGS_HEADER_BOTTOM_SPACE = 16;
export const SETTINGS_FIELD_GAP = 10;

function HeaderActionButton({
  disabled = false,
  label,
  onPress,
}: {
  disabled?: boolean;
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={{
        opacity: disabled ? 0.4 : 1,
        paddingHorizontal: 2,
        paddingVertical: 6,
      }}
    >
      <Text
        style={{
          color: disabled ? theme.colors.textTertiary : theme.colors.accentAmber,
          fontFamily: theme.typography.label.fontFamily,
          fontSize: theme.typography.label.fontSize,
          lineHeight: theme.typography.label.lineHeight,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function SettingsFieldLabel({ children }: PropsWithChildren) {
  return (
    <Text
      style={{
        color: theme.colors.textPrimary,
        fontFamily: theme.typography.label.fontFamily,
        fontSize: theme.typography.label.fontSize,
        lineHeight: theme.typography.label.lineHeight,
      }}
    >
      {children}
    </Text>
  );
}

export function SettingsSectionTitle({ children }: PropsWithChildren) {
  return (
    <Text accessibilityRole="header" style={{ color:theme.colors.textPrimary, fontSize:20,
      fontWeight:"600", letterSpacing:-0.45, marginLeft:2, marginBottom:3 }}>
      {children}
    </Text>
  );
}

export function SettingsNote({ children, tone = "secondary" }: PropsWithChildren<{ tone?: "error" | "secondary" }>) {
  return (
    <Text
      selectable
      style={{
        color: tone === "error" ? theme.colors.statusErrorMuted : theme.colors.textSecondary,
        fontFamily: theme.typography.body.fontFamily,
        fontSize: 14,
        lineHeight: 20,
      }}
    >
      {children}
    </Text>
  );
}

export function SettingsSurface({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <GlassCard
      style={[
        {
          gap: SETTINGS_SURFACE_GAP,
          paddingHorizontal: SETTINGS_SURFACE_PADDING_HORIZONTAL,
          paddingVertical: SETTINGS_SURFACE_PADDING_VERTICAL,
        },
        style,
      ]}
    >
      {children}
    </GlassCard>
  );
}

export function SettingsListSurface({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return (
    <SettingsSurface
      style={[
        {
          gap: SETTINGS_LIST_GAP,
          paddingVertical: SETTINGS_LIST_PADDING_VERTICAL,
        },
        style,
      ]}
    >
      {children}
    </SettingsSurface>
  );
}

export function SettingsRow({
  detail,
  onPress,
  title,
  trailing,
}: {
  detail: ReactNode;
  onPress?: () => void;
  title: string;
  trailing?: ReactNode;
}) {
  const body = (
    <View
      style={{
        minHeight: SETTINGS_ROW_MIN_HEIGHT, paddingVertical: 9,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 14,
      }}
    >
      <View style={{ flex: 1, gap: SETTINGS_ROW_TEXT_GAP }}>
        <Text style={{color:title === "Factory reset and remove" ? theme.colors.statusErrorMuted : theme.colors.textPrimary, fontSize:17, fontWeight:"500", letterSpacing:-0.32}}>{title}</Text>
        {typeof detail === "string" ? <SettingsNote>{detail}</SettingsNote> : detail}
      </View>

      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        {trailing}
        {onPress ? (
          <Ionicons name="chevron-forward" color={theme.colors.textTertiary} size={17} />
        ) : null}
      </View>
    </View>
  );

  if (!onPress) {
    return body;
  }

  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({pressed})=>({opacity:pressed ? 0.6 : 1})}
    >
      {body}
    </Pressable>
  );
}

export function SettingsSwatchStrip({ colors }: { colors: string[] }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      {colors.map((color, index) => (
        <View
          key={`${color}-${index}`}
          style={{
            width: 14,
            height: 14,
            borderRadius: 7,
            borderWidth: 1,
            borderColor: withAlpha(theme.colors.textPrimary, 0.08),
            backgroundColor: color,
          }}
        />
      ))}
    </View>
  );
}

export function SettingsDivider() {
  return <View style={{ height: 1, backgroundColor: withAlpha(theme.colors.textPrimary, 0.06) }} />;
}

export function DeviceSettingsScaffold({
  children,
  device,
  headerLeft,
  largeTitle = false,
  showHeaderApply = true,
  subtitle,
  title,
}: {
  children: (settings: ReturnType<typeof useDeviceSettingsDraft>) => ReactNode;
  device: AddOneDevice;
  headerLeft?: () => ReactNode;
  largeTitle?: boolean;
  showHeaderApply?: boolean;
  subtitle?: string;
  title: string;
}) {
  const router = useRouter();
  const settings = useDeviceSettingsDraft(device);
  // Says why Apply stays off when the only thing missing is the board.
  const needsBoard = settings.isDirty && settings.validation.isValid && !settings.canApply && !settings.isSavingSettings && !isDeviceControlReady(device);
  const applyLabel = settings.isSavingSettings ? "Applying…" : "Apply";
  const resolvedHeaderLeft =
    headerLeft ??
    (hasPageHeader
      ? () => (
          <StudioBack
            onPress={() => {
              if (router.canGoBack()) {
                router.back();
                return;
              }

              router.replace(deviceSettingsPath(device.id));
            }}
          />
        )
      : undefined);
  const content = (
    <View style={{ gap: SETTINGS_PAGE_GAP }}>
      {subtitle || settings.statusError || needsBoard ? (
        <View style={{ gap: SETTINGS_FIELD_GAP }}>
          {subtitle ? <SettingsNote>{subtitle}</SettingsNote> : null}
          {needsBoard ? <SettingsNote>The board is offline. Reconnect it to apply your changes.</SettingsNote> : null}
          {settings.statusError ? <SettingsNote tone="error">{settings.statusError}</SettingsNote> : null}
        </View>
      ) : null}
      <View style={{ gap: SETTINGS_PAGE_GAP }}>{children(settings)}</View>
    </View>
  );

  if (hasPageHeader) {
    return (
      <>
        <ScreenScrollView
          contentContainerStyle={{ paddingTop: process.env.EXPO_OS === "web" ? theme.layout.scrollTop : 5 }}
          contentMaxWidth={theme.layout.narrowContentWidth}
          header={
            <StudioHeader title={title} left={resolvedHeaderLeft?.()} action={showHeaderApply ?
              <StudioAction label={applyLabel} busy={settings.isSavingSettings} disabled={!settings.canApply} onPress={()=>void settings.apply()}/> : undefined} />
          }
          safeAreaEdges={["top", "left", "right", "bottom"]}
        >
          {content}
        </ScreenScrollView>

        <Stack.Screen
          options={{
            headerShown: false,
          }}
        />
      </>
    );
  }

  return (
    <>
      <ScreenScrollView
        contentContainerStyle={{ paddingTop: 0 }}
        contentMaxWidth={theme.layout.narrowContentWidth}
        safeAreaEdges={["left", "right", "bottom"]}
      >
        {content}
      </ScreenScrollView>

      <Stack.Screen
        options={{
          headerBackVisible: headerLeft ? undefined : true,
          headerShadowVisible: false,
          headerStyle: { backgroundColor: theme.colors.bgBase },
          headerTintColor: theme.colors.textPrimary,
          headerLeft: resolvedHeaderLeft,
          headerRight: showHeaderApply
            ? () => (
                <HeaderActionButton
                  disabled={!settings.canApply}
                  label={applyLabel}
                  onPress={() => {
                    void settings.apply();
                  }}
                />
              )
            : undefined,
        }}
      />

      <Stack.Screen.Title
        large={largeTitle}
        largeStyle={
          largeTitle
            ? {
                color: theme.colors.textPrimary,
                fontFamily: theme.typography.display.fontFamily,
                fontSize: theme.typography.display.fontSize,
              }
            : undefined
        }
        style={{
          color: theme.colors.textPrimary,
          fontFamily: theme.typography.title.fontFamily,
          fontSize: theme.typography.title.fontSize,
          textAlign: "left",
        }}
      >
        {title}
      </Stack.Screen.Title>
    </>
  );
}
