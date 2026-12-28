import { Stack, useRouter } from "expo-router";
import { useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, useWindowDimensions, View, type LayoutChangeEvent, type ScrollViewInstance } from "react-native";
import { useReducedMotion } from "react-native-reanimated";

import { StudioBack, StudioHeader } from "@/components/app/studio-controls";
import { BoardLights } from "@/components/board/board-lights";
import { useElapsed } from "@/components/art/art-board";
import { ScreenView } from "@/components/layout/screen-frame";
import { SettingsGroup, SettingsRow } from "@/components/settings/device-settings-scaffold";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useMeasuredWidth } from "@/hooks/use-measured-width";
import { TRY_MS } from "@/lib/board-art/after-checkin";
import type { Frame } from "@/lib/board-art/draw";
import { withAlpha } from "@/lib/color";
import { afterCheckInPath } from "@/lib/device-routes";
import { showToast } from "@/lib/dialog";
import { isWideWebLayout } from "@/lib/web-layout";

const c = theme.colors;
// A phone draws each board as shapes, so there the small ones stand still and the large one moves.
const TILES_MOVE = process.env.EXPO_OS === "web";

export interface Choice {
  id: string;
  name: string;
  /** What it does, in a few words. A preview of several parts says which one is on. */
  note?: (elapsed: number) => string;
  /** The large preview. `elapsed` counts from the moment it was picked. */
  preview: (elapsed: number, now: number) => Frame;
  tile: ReactNode;
  /** Not something to pick: a tap goes elsewhere. */
  opens?: () => void;
  /** Turns it off, so there is nothing to try on the board. */
  none?: boolean;
  onEdit?: () => void;
}

export interface ChoiceSection {
  id: string;
  title: string;
  detail?: string;
  choices: (moving: boolean) => Choice[];
}

const noNote = () => "";
// The one mark in the app with a colour of its own: "this one", whatever colours the pictures have.
const CHOSEN = "#30D158";

function Tile({ choice, inUse, onLayout, onPress, picked, width }: { choice: Choice; inUse: boolean; onLayout?: (event: LayoutChangeEvent) => void; onPress: () => void; picked: boolean; width: number }) {
  return (
    <Pressable
      accessibilityLabel={inUse ? `${choice.name}, saved` : choice.name}
      accessibilityRole="radio"
      accessibilityState={{ checked: picked }}
      aria-checked={picked}
      onLayout={onLayout}
      onPress={onPress}
      style={({ pressed }) => ({
        backgroundColor: picked ? withAlpha(CHOSEN, 0.2) : "transparent",
        borderColor: picked ? CHOSEN : "transparent",
        borderCurve: "continuous",
        borderRadius: 16,
        borderWidth: 3,
        gap: 7,
        opacity: pressed ? 0.7 : 1,
        padding: 6,
        paddingBottom: 9,
        width,
      })}
    >
      {choice.tile}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 }}>
        {choice.opens ? null : (
          <View style={{ alignItems: "center", backgroundColor: picked ? CHOSEN : "transparent", borderColor: picked ? CHOSEN : withAlpha(c.textPrimary, 0.3), borderRadius: 11, borderWidth: 1.5, height: 22, justifyContent: "center", width: 22 }}>
            {picked ? <Icon color="#000000" name="check" size={12} weight="semibold" /> : null}
          </View>
        )}
        <Text numberOfLines={1} style={{ flexShrink: 1, color: picked ? c.textPrimary : c.textSecondary, fontSize: 15, fontWeight: picked ? "600" : "400", lineHeight: 20, letterSpacing: -0.2 }}>
          {choice.name}
        </Text>
      </View>
    </Pressable>
  );
}

/**
 * Pick by looking: the board stays large at the top while the choices scroll under it. A tap only
 * shows; "Try on board" plays it on the real one for a moment; "Save" chooses.
 */
export function ChooserScreen({
  action,
  deviceId,
  inUse,
  onTry,
  onUse,
  opensAtTop = false,
  pick = null,
  sections,
  start,
  title,
  tryState,
}: {
  /** A setting that goes with whatever is chosen. */
  action?: { onPress: () => void; title: string; value: string };
  deviceId: string;
  /** The id of what the board has now, or null. */
  inUse: string | null;
  onTry: (id: string) => Promise<unknown>;
  onUse: (id: string) => void;
  /** Opens with the first group in sight; the large board shows what is picked. Else it scrolls to the picked one. */
  opensAtTop?: boolean;
  /** Picks this one when it changes, for example a new drawing. */
  pick?: string | null;
  sections: ChoiceSection[];
  /** The one that is picked when the page opens; else what is in use. */
  start?: string;
  title: string;
  tryState: "ready" | "offline" | "sample";
}) {
  const router = useRouter();
  const reduced = useReducedMotion();
  const { height: windowHeight, width: windowWidth } = useWindowDimensions();
  const wide = isWideWebLayout(windowWidth);
  // A phone held sideways: the board above the choices would leave them no room.
  const beside = wide || (windowWidth > windowHeight && windowHeight < 600);
  const { width, ...measured } = useMeasuredWidth();
  const moving = TILES_MOVE && !reduced;
  const lists = sections.map((section) => ({ ...section, list: section.choices(moving) }));
  const all = lists.flatMap((section) => section.list.filter((choice) => !choice.opens));
  const [pickedId, setPickedId] = useState(start ?? inUse ?? all[0].id);
  const [seenPick, setSeenPick] = useState(pick);
  if (pick !== seenPick) {
    setSeenPick(pick);
    if (pick) setPickedId(pick);
  }
  const [trying, setTrying] = useState(false);
  const list = useRef<ScrollViewInstance>(null);
  const [firstId] = useState(pickedId);
  // Where the first picked one is, from three places; they are measured in any order.
  const spot = useRef<{ row?: number; section?: number; tile?: number } | null>(opensAtTop ? null : {});
  const wanted = useRef<number | null>(null);
  const place = (part: "row" | "section" | "tile") => (event: LayoutChangeEvent) => {
    if (!spot.current) return;
    spot.current[part] = event.nativeEvent.layout.y;
    const { row, section, tile } = spot.current;
    if (row === undefined || section === undefined || tile === undefined) return;
    spot.current = null;
    // In its first row the title of the group stays in sight.
    const top = section + (tile > 0 ? row + tile : 0);
    // Once the list has its full height.
    if (top <= 0) return;
    requestAnimationFrame(() => list.current?.scrollTo({ animated: false, y: top }));
    // The last rows may still be missing: a list that grows after this goes there once more.
    wanted.current = top;
    setTimeout(() => (wanted.current = null), 600);
  };
  const picked = all.find((choice) => choice.id === pickedId) ?? all[0];
  const { startedAt, value: note } = useElapsed(picked.id, picked.note ?? noNote);
  const { preview } = picked;
  const draw = (now: number) => preview(Math.max(0, now - startedAt), now);
  const used = picked.id === inUse;

  const back = () => (router.canGoBack() ? router.back() : router.replace(afterCheckInPath(deviceId)));
  const tryIt = () => {
    if (tryState !== "ready") {
      if (tryState === "sample") showToast("On a real board this plays for 10 seconds");
      else showToast("Your board is offline", "error");
      return;
    }
    setTrying(true);
    onTry(picked.id).then(
      () => setTimeout(() => setTrying(false), TRY_MS),
      () => {
        setTrying(false);
        showToast("That didn’t reach your board. Try again.", "error");
      },
    );
  };

  const stage = (
    <View style={{ gap: wide ? 20 : 12 }}>
      <BoardLights draw={draw} moving={!reduced} still={startedAt + 1200} />
      <View style={{ alignItems: "center", flexDirection: "row", gap: 12, minHeight: 48, paddingHorizontal: 4 }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text accessibilityRole="header" numberOfLines={1} style={{ color: c.textPrimary, fontSize: 21, lineHeight: 26, fontWeight: "600", letterSpacing: -0.45 }}>
            {picked.name}
          </Text>
          <Text numberOfLines={2} style={{ color: c.textTertiary, fontSize: 15, lineHeight: 20, letterSpacing: -0.1 }}>
            {note}
          </Text>
        </View>
        {picked.onEdit ? <Button compact label="Edit" onPress={picked.onEdit} tone="secondary" /> : null}
      </View>
      {action ? (
        // Off keeps its place, so that nothing jumps.
        <View pointerEvents={picked.none ? "none" : "auto"} style={{ opacity: picked.none ? 0.4 : 1 }}>
          <SettingsGroup>
            <SettingsRow onPress={action.onPress} title={action.title} value={action.value} />
          </SettingsGroup>
        </View>
      ) : null}
    </View>
  );
  const buttons = (
    <View style={{ flexDirection: "row", gap: 10 }}>
      <View style={{ flex: 1 }}>
        <Button disabled={trying || picked.none} label={trying ? "On your board" : "Try on board"} onPress={tryIt} tone="secondary" />
      </View>
      <View style={{ flex: 1 }}>
        <Button
          disabled={used}
          label={used ? "Saved" : "Save"}
          onPress={() => {
            onUse(picked.id);
            back();
          }}
        />
      </View>
    </View>
  );
  const gap = wide ? 14 : 8;
  const columns = width >= 760 ? 3 : 2;
  const tile = Math.floor((width - gap * (columns - 1)) / columns);
  const gallery = (
    <ScrollView
      ref={list}
      contentContainerStyle={{ paddingBottom: 24, paddingTop: 6 }}
      onContentSizeChange={() => {
        if (wanted.current !== null) list.current?.scrollTo({ animated: false, y: wanted.current });
      }}
      onScrollBeginDrag={() => (wanted.current = null)}
      showsVerticalScrollIndicator={false}
      style={{ flex: 1 }}
    >
      <View {...measured} style={{ gap: 26 }}>
        {lists.map((section) => {
          const isFirst = section.list.some((choice) => choice.id === firstId);
          return (
            <View key={section.id} onLayout={isFirst ? place("section") : undefined} style={{ gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8, paddingHorizontal: 6 }}>
                <Text accessibilityRole="header" style={{ color: c.textPrimary, fontSize: 17, lineHeight: 22, fontWeight: "600", letterSpacing: -0.35 }}>
                  {section.title}
                </Text>
                {section.detail ? <Text style={{ color: c.textTertiary, flexShrink: 1, fontSize: 14, lineHeight: 19 }}>{section.detail}</Text> : null}
              </View>
              <View onLayout={isFirst ? place("row") : undefined} style={{ flexDirection: "row", flexWrap: "wrap", columnGap: gap, rowGap: 6 }}>
                {width > 0
                  ? section.list.map((choice) => (
                      <Tile choice={choice} inUse={choice.id === inUse} key={choice.id} onLayout={choice.id === firstId ? place("tile") : undefined} onPress={choice.opens ?? (() => setPickedId(choice.id))} picked={choice.id === picked.id} width={tile} />
                    ))
                  : null}
              </View>
            </View>
          );
        })}
      </View>
    </ScrollView>
  );
  const heading = (
    <View style={{ alignItems: "center", flexDirection: "row", gap: 12, minHeight: 44 }}>
      <StudioBack onPress={back} />
      <Text accessibilityRole="header" numberOfLines={1} style={{ flex: 1, color: c.textPrimary, fontSize: 20, lineHeight: 26, fontWeight: "600", letterSpacing: -0.4 }}>
        {title}
      </Text>
    </View>
  );

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenView bottomInset={0} contentMaxWidth={beside ? 1360 : theme.layout.narrowContentWidth} style={wide ? { paddingHorizontal: 40 - theme.layout.pagePadding, paddingTop: 18 } : undefined}>
        {beside ? (
          <View style={{ flex: 1, gap: wide ? 24 : 10 }}>
            {wide ? <StudioHeader left={<StudioBack onPress={back} />} title={title} /> : heading}
            <View style={{ flex: 1, flexDirection: "row", gap: wide ? 48 : 24 }}>
              <View style={{ flex: 1, gap: wide ? 24 : 10, minWidth: 0, paddingBottom: 12 }}>
                {/* In a low window it scrolls, so that the buttons stay in sight. */}
                <ScrollView showsVerticalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 1 }}>
                  {stage}
                </ScrollView>
                <View style={{ maxWidth: 440 }}>{buttons}</View>
              </View>
              <View style={{ flex: 1, gap: 14, minWidth: 0 }}>
                {gallery}
              </View>
            </View>
          </View>
        ) : (
          <View style={{ flex: 1, gap: 12 }}>
            {heading}
            {stage}
            {gallery}
            <View style={{ paddingBottom: 12, paddingTop: 4 }}>{buttons}</View>
          </View>
        )}
      </ScreenView>
    </>
  );
}
