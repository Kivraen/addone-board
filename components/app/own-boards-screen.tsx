// All my boards in one list: today's state of each, and the order they have on Home.

import { type Href, Stack, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { Text, useWindowDimensions, View } from "react-native";
import DragList, { type DragListRenderItemInfo } from "react-native-draglist";

import { Lights } from "@/components/board/small-boards";
import { LoadingCard, StateCard } from "@/components/community/community-ui";
import { ScreenView } from "@/components/layout/screen-frame";
import { SettingsDivider, SettingsNote } from "@/components/settings/device-settings-scaffold";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { MoveHandle } from "@/components/ui/move-handle";
import { Press } from "@/components/ui/press";
import { theme } from "@/constants/theme";
import { useBoardToday } from "@/hooks/use-board-today";
import { useDevices } from "@/hooks/use-devices";
import { useStartBoardSetup } from "@/hooks/use-start-board-setup";
import { announce } from "@/lib/announce";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { HOLDS_A_NAME } from "@/lib/measure";
import { HAS_NATIVE_BAR } from "@/lib/page-bar-options";
import { BOARD_CAP_MESSAGE, boardLabels, boardOrderKey, canAddOwnedBoard, ownedBoardCount } from "@/lib/owned-boards";
import { isWideWebLayout, WIDE_PAGE } from "@/lib/web-layout";
import { useBoardOrder } from "@/store/board-order";
import type { AddOneDevice } from "@/types/addone";

function BoardRow({
  arranging,
  info,
  label,
  onMove,
  onOpen,
  total,
}: {
  arranging: boolean;
  info: DragListRenderItemInfo<AddOneDevice>;
  label: string;
  onMove: (from: number, to: number) => void;
  onOpen: (device: AddOneDevice) => void;
  total: number;
}) {
  const { index, isActive, item, onDragEnd, onDragStart } = info;
  const { accent, device, done } = useBoardToday(item);
  const cells = useMemo(() => buildBoardCells(device), [device]);
  const palette = useMemo(() => getMergedPalette(device.paletteId, device.customPalette), [device]);
  // An open day of a board that is away says nothing: its button may have been pressed since.
  const offline = !device.isLive && device.syncState === "offline";
  const today = done ? (offline ? "Done today · Offline" : "Done today") : offline ? "Offline" : "Not yet today";
  const state = device.inApp ? `${today} · In the app` : today;
  return (
    <View style={{ backgroundColor: theme.colors.bgBase, opacity: isActive ? 0.8 : 1 }}>
      {index > 0 ? <SettingsDivider /> : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Press
          {...HOLDS_A_NAME}
          accessibilityHint="Opens it on Home"
          accessibilityLabel={`${label}, ${state}`}
          accessibilityRole="button"
          disabled={arranging}
          onPress={() => onOpen(item)}
          style={{ flex: 1, minWidth: 0, minHeight: 88, flexDirection: "row", alignItems: "center", gap: 14 }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Text numberOfLines={2} style={{ color: theme.colors.textPrimary, fontSize: 19, lineHeight: 24, fontWeight: "600", letterSpacing: -0.45 }}>
              {label}
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              {done ? <Icon color={accent} name="check" size={13} weight="semibold" /> : null}
              <Text numberOfLines={2} style={{ flexShrink: 1, color: theme.colors.textSecondary, fontSize: 15, lineHeight: 20, letterSpacing: -0.15 }}>{state}</Text>
            </View>
          </View>
          <Lights cells={cells} palette={palette} />
        </Press>
        {arranging ? <MoveHandle index={index} label={label} onDragEnd={onDragEnd} onDragStart={onDragStart} onMove={onMove} total={total} /> : null}
      </View>
    </View>
  );
}

export function OwnBoardsScreen() {
  const router = useRouter();
  const wide = isWideWebLayout(useWindowDimensions().width);
  const { devices, hasLoaded, setActiveDevice, unfinishedSetup } = useDevices();
  const setOrder = useBoardOrder((state) => state.setOrder);
  const startBoardSetup = useStartBoardSetup();
  const [arranging, setArranging] = useState(false);
  const labels = boardLabels(devices);
  const canAdd = Boolean(unfinishedSetup) || canAddOwnedBoard(ownedBoardCount(devices));

  function move(from: number, to: number) {
    const next = [...devices];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setOrder(next.map(boardOrderKey));
    announce(`${labels[moved.id]}, ${to + 1} of ${next.length}`);
  }

  function open(device: AddOneDevice) {
    triggerNavigationHaptic();
    setActiveDevice(device.id);
    router.dismissTo(`/?board=${encodeURIComponent(device.id)}` as Href);
  }

  return (
    <>
      {HAS_NATIVE_BAR ? null : <Stack.Screen options={{ headerShown: false }} />}
      <ScreenView
        bar={{
          action: devices.length > 1 ? { label: arranging ? "Done" : "Arrange", onPress: () => setArranging((current) => !current), quiet: !arranging, type: "step" } : undefined,
          onBack: () => (router.canGoBack() ? router.back() : router.replace("/")),
          title: "Your boards",
        }}
        bottomInset={0}
        contentMaxWidth={wide ? WIDE_PAGE.contentMaxWidth : theme.layout.narrowContentWidth}
        largeTitle
      >
          <View style={{ flex: 1, maxWidth: wide ? 640 : undefined }}>
            {!hasLoaded && devices.length === 0 ? <LoadingCard label="Loading boards…" /> : null}
            {hasLoaded && devices.length === 0 ? <StateCard body="Set one up and it shows here." icon="grid" title="No boards yet" /> : null}
            {devices.length > 0 ? (
              <DragList
                data={devices}
                keyExtractor={(device) => device.id}
                ListFooterComponent={
                  arranging ? (
                    <View style={{ paddingTop: 16 }}>
                      <SettingsNote>This is their order on Home, on this device.</SettingsNote>
                    </View>
                  ) : (
                    <View style={{ gap: 14, paddingTop: 24, paddingBottom: theme.layout.scrollBottom }}>
                      {canAdd ? <Button label={unfinishedSetup ? "Finish board setup" : "Add a board"} onPress={() => void startBoardSetup()} tone="secondary" /> : <SettingsNote>{BOARD_CAP_MESSAGE}</SettingsNote>}
                    </View>
                  )
                }
                onReordered={move}
                renderItem={(info) => <BoardRow arranging={arranging} info={info} label={labels[info.item.id]} onMove={move} onOpen={open} total={devices.length} />}
                showsVerticalScrollIndicator={false}
              />
            ) : null}
          </View>
      </ScreenView>
    </>
  );
}
