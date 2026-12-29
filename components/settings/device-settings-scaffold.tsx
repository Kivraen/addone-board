import { Stack, useRouter } from "expo-router";
import { Children, Fragment, PropsWithChildren, ReactNode, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { StudioAction, StudioBack, StudioHeader } from "@/components/app/studio-controls";
import { BoardBeside } from "@/components/layout/board-beside";
import { ScreenScrollView } from "@/components/layout/screen-frame";
import { Appear } from "@/components/ui/appear";
import { GlassCard } from "@/components/ui/glass-card";
import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { Toggle } from "@/components/ui/toggle";
import { theme } from "@/constants/theme";
import { useDeviceSettingsDraft } from "@/hooks/use-device-settings-draft";
import { MOTION } from "@/lib/motion";
import { withAlpha } from "@/lib/color";
import { isDeviceControlReady } from "@/lib/device-recovery";
import { deviceSettingsPath } from "@/lib/device-routes";
import { HOLDS_A_NAME } from "@/lib/measure";
import { isWideWebLayout, WIDE_PAGE } from "@/lib/web-layout";
import { SECTION_HEADING } from "@/lib/web-a11y";
import { AddOneDevice } from "@/types/addone";

// iOS and browsers draw the header in the page; Android uses the stack header.
const hasPageHeader = process.env.EXPO_OS !== "android";
const GROUP_PADDING = 18;

export const SETTINGS_PAGE_GAP = 32;
export const SETTINGS_SURFACE_GAP = 18;
export const SETTINGS_HEADER_GAP = 6;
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
          color: disabled ? theme.colors.textTertiary : theme.colors.accent,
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
  return <Text style={{ color: theme.colors.textPrimary, fontSize: 17, lineHeight: 22, letterSpacing: -0.35 }}>{children}</Text>;
}

export function SettingsSectionTitle({ children }: PropsWithChildren) {
  return (
    <Text {...SECTION_HEADING} accessibilityRole="header" style={{ color: theme.colors.textSecondary, fontSize: 15, lineHeight: 20, fontWeight: "500", letterSpacing: -0.15 }}>
      {children}
    </Text>
  );
}

export function SettingsNote({ children, tone = "secondary" }: PropsWithChildren<{ tone?: "error" | "secondary" }>) {
  return (
    <Text selectable style={{ color: tone === "error" ? theme.colors.statusErrorMuted : theme.colors.textTertiary, fontSize: 14, lineHeight: 19, letterSpacing: -0.05 }}>
      {children}
    </Text>
  );
}

export function SettingsDivider() {
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: withAlpha(theme.colors.textPrimary, 0.14) }} />;
}

/** Rows that belong together on one surface, with a line between them, as in the iPhone's own settings. */
export function SettingsGroup({ children, footer, title }: { children: ReactNode; footer?: string; title?: string }) {
  const rows = Children.toArray(children);
  return (
    <View style={{ gap: 10 }}>
      {title ? (
        <View style={{ paddingHorizontal: GROUP_PADDING }}>
          <SettingsSectionTitle>{title}</SettingsSectionTitle>
        </View>
      ) : null}
      <GlassCard style={{ paddingHorizontal: GROUP_PADDING, paddingVertical: 2 }}>
        {rows.map((row, index) => (
          <Fragment key={index}>
            {index > 0 ? <SettingsDivider /> : null}
            {row}
          </Fragment>
        ))}
      </GlassCard>
      {footer ? (
        <View style={{ paddingHorizontal: GROUP_PADDING }}>
          <SettingsNote>{footer}</SettingsNote>
        </View>
      ) : null}
    </View>
  );
}

export function SettingsRow({
  busy = false,
  destructive = false,
  detail,
  holdsName = false,
  leading,
  onPress,
  plain = false,
  title,
  trailing,
  value,
}: {
  busy?: boolean;
  destructive?: boolean;
  /** A line under the title, only when the title does not say enough. */
  detail?: string;
  /** The title is something a person typed. */
  holdsName?: boolean;
  /** A mark before the title, only for something new that waits. */
  leading?: ReactNode;
  onPress?: () => void;
  /** Acts on the spot, so it has no arrow. */
  plain?: boolean;
  title: string;
  trailing?: ReactNode;
  /** What it is set to now, on the right. */
  value?: string;
}) {
  const opens = Boolean(onPress) && !destructive && !plain;
  // A short value is always whole: beside a long title, the title takes a second line. A long one is cut.
  const keepsValue = Boolean(value && !trailing && (holdsName || value.length <= 14));
  const body = (
    <View style={{ minHeight: 54, paddingVertical: 11, flexDirection: "row", alignItems: "center", gap: 14 }}>
      {leading}
      <View style={{ flexGrow: 1, flexShrink: detail || !value || keepsValue ? 1 : 0, gap: 2, maxWidth: "100%" }}>
        <Text style={{ color: destructive ? theme.colors.statusErrorMuted : theme.colors.textPrimary, fontSize: 17, lineHeight: 22, letterSpacing: -0.35 }}>{title}</Text>
        {detail ? <SettingsNote>{detail}</SettingsNote> : null}
      </View>
      {value || trailing || busy || opens ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: value && !keepsValue ? 1 : 0, maxWidth: "62%" }}>
          {value ? (
            <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.colors.textTertiary, fontSize: 17, lineHeight: 22, letterSpacing: -0.35 }}>
              {value}
            </Text>
          ) : null}
          {trailing}
          {busy ? (
            <ActivityIndicator color={theme.colors.textSecondary} size="small" />
          ) : opens ? (
            <Icon color={withAlpha(theme.colors.textPrimary, 0.34)} name="chevron" size={13} weight="semibold" />
          ) : null}
        </View>
      ) : null}
    </View>
  );
  if (!onPress) return body;
  return (
    <Press {...(holdsName ? HOLDS_A_NAME : null)} accessibilityRole="button" onPress={onPress}>
      {body}
    </Press>
  );
}

export function SettingsSwitchRow({ detail, disabled, onChange, title, value }: { detail?: string; disabled?: boolean; onChange: (value: boolean) => void; title: string; value: boolean }) {
  return <SettingsRow detail={detail} title={title} trailing={<Toggle disabled={disabled} label={title} onChange={onChange} value={value} />} />;
}

/** One of a few: the check mark on the left shows which. */
export function SettingsChoiceRow({
  detail,
  disabled,
  holdsName = false,
  onPress,
  selected,
  title,
  trailing,
}: {
  detail?: string;
  disabled?: boolean;
  /** The title is something a person typed. */
  holdsName?: boolean;
  onPress: () => void;
  selected: boolean;
  title: string;
  trailing?: ReactNode;
}) {
  return (
    <Press
      {...(holdsName ? HOLDS_A_NAME : null)}
      accessibilityLabel={detail ? `${title}, ${detail}` : title}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      aria-checked={selected}
      disabled={disabled}
      onPress={onPress}
      style={{ minHeight: 54, paddingVertical: 11, flexDirection: "row", alignItems: "center", gap: 12, opacity: disabled ? 0.5 : 1 }}
    >
      <View style={{ width: 20, alignItems: "center" }}>{selected ? <Icon color={theme.colors.textPrimary} name="check" size={16} weight="semibold" /> : null}</View>
      <View style={{ flex: 1, gap: 2 }}>
        <SettingsFieldLabel>{title}</SettingsFieldLabel>
        {detail ? <SettingsNote>{detail}</SettingsNote> : null}
      </View>
      {trailing}
    </Press>
  );
}

export function SettingsSwatchStrip({ colors }: { colors: string[] }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      {colors.map((color, index) => (
        <View
          key={`${color}-${index}`}
          style={{ width: 14, height: 14, borderRadius: 4, borderCurve: "continuous", borderWidth: 1, borderColor: withAlpha(theme.colors.textPrimary, 0.14), backgroundColor: color }}
        />
      ))}
    </View>
  );
}

export function DeviceSettingsScaffold({
  board,
  boardOnPhone = true,
  children,
  device,
  headerLeft,
  largeTitle = false,
  page,
  showHeaderApply = true,
  subtitle,
  title,
  underTitle,
}: {
  /** The board these settings change. It stands beside them on a computer. */
  board?: (settings: ReturnType<typeof useDeviceSettingsDraft>) => ReactNode;
  boardOnPhone?: boolean;
  children: (settings: ReturnType<typeof useDeviceSettingsDraft>) => ReactNode;
  device: AddOneDevice;
  headerLeft?: () => ReactNode;
  largeTitle?: boolean;
  /** Stands in place of the board and its settings. */
  page?: ReactNode;
  showHeaderApply?: boolean;
  subtitle?: string;
  title: string;
  /** Stays under the title, whichever part of the page is open. */
  underTitle?: ReactNode;
}) {
  const router = useRouter();
  const settings = useDeviceSettingsDraft(device);
  // Says why Apply stays off when the only thing missing is the board.
  const needsBoard = !device.inApp && settings.isDirty && settings.validation.isValid && !settings.canApply && !settings.isSavingSettings && !isDeviceControlReady(device);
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
  const wide = isWideWebLayout(useWindowDimensions().width);
  // The first part is just there; the other one comes up softly in its place.
  const [firstPart] = useState(Boolean(page));
  const [hasSwitched, setHasSwitched] = useState(false);
  if (firstPart !== Boolean(page) && !hasSwitched) setHasSwitched(true);
  const fields = (
    <>
      {subtitle || settings.statusError || needsBoard ? (
        <View style={{ gap: SETTINGS_FIELD_GAP }}>
          {subtitle ? <SettingsNote>{subtitle}</SettingsNote> : null}
          {needsBoard ? <SettingsNote>The board is offline. Reconnect it to apply your changes.</SettingsNote> : null}
          {settings.statusError ? <SettingsNote tone="error">{settings.statusError}</SettingsNote> : null}
        </View>
      ) : null}
      <View style={{ gap: SETTINGS_PAGE_GAP }}>{children(settings)}</View>
    </>
  );
  const part = page ? (
    <View style={wide ? { maxWidth: 600 } : undefined}>{page}</View>
  ) : board ? (
    <BoardBeside board={board(settings)} gap={SETTINGS_PAGE_GAP} onPhone={boardOnPhone}>
      {fields}
    </BoardBeside>
  ) : (
    <View style={{ gap: SETTINGS_PAGE_GAP }}>{fields}</View>
  );
  const content = underTitle ? (
    <View style={{ gap: wide ? SETTINGS_PAGE_GAP : 24 }}>
      <View style={wide ? { width: 420 } : undefined}>{underTitle}</View>
      <Appear disabled={!hasSwitched} duration={MOTION.fade} key={page ? "page" : "fields"}>
        {part}
      </Appear>
    </View>
  ) : (
    part
  );

  if (hasPageHeader) {
    return (
      <>
        <ScreenScrollView
          contentContainerStyle={{ paddingTop: 8 }}
          contentMaxWidth={theme.layout.narrowContentWidth}
          {...(wide ? WIDE_PAGE : null)}
          header={
            <StudioHeader title={title} left={resolvedHeaderLeft?.()} action={showHeaderApply ?
              <StudioAction label={applyLabel} busy={settings.isSavingSettings} disabled={!settings.canApply} onPress={()=>void settings.apply()}/> : undefined} />
          }
          safeAreaEdges={["top", "left", "right", "bottom"]}
        >
          {wide ? <View style={{ paddingTop: 20 }}>{content}</View> : content}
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
