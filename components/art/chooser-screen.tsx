import { Stack, useRouter } from "expo-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ScrollView, Text, useWindowDimensions, View, type LayoutChangeEvent, type ScrollViewInstance } from "react-native";
import { useReducedMotion } from "react-native-reanimated";

import { BoardLights } from "@/components/board/board-lights";
import { useElapsed } from "@/components/art/art-board";
import { ScreenView } from "@/components/layout/screen-frame";
import { SettingsGroup, SettingsRow } from "@/components/settings/device-settings-scaffold";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { Said, useSaid } from "@/components/ui/said";
import { theme } from "@/constants/theme";
import { useMeasuredWidth } from "@/hooks/use-measured-width";
import { TRY_MS } from "@/lib/board-art/after-checkin";
import type { Frame } from "@/lib/board-art/draw";
import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH } from "@/lib/board-photo";
import { withAlpha } from "@/lib/color";
import { afterCheckInPath } from "@/lib/device-routes";
import { say, sayProblem } from "@/lib/said";
import { HAS_NATIVE_BAR } from "@/lib/page-bar-options";
import { isWideWebLayout } from "@/lib/web-layout";

const c = theme.colors;
// A phone draws each board as shapes, so there the small ones stand still and the large one moves.
const TILES_MOVE = process.env.EXPO_OS === "web";
/** Boards drawn with the page: as many as the tallest iPhone shows. The others follow once it has slid in. */
const AT_FIRST = 10;
const REST_AFTER_MS = 450;
/** The buttons stay in sight: at the largest text they would leave the choices no room. */
const LARGEST_BUTTON = 1.2;
/** Half a phone holds no more of a name. */
const LARGEST_NAME = 1.4;

export interface Choice {
  id: string;
  name: string;
  /** What it does, in a few words. A preview of several parts says which one is on. */
  note?: (elapsed: number) => string;
  /** The large preview. `elapsed` counts from the moment it was picked. */
  preview: (elapsed: number, now: number) => Frame;
  /** The moment of the preview that stands still with Reduce Motion. */
  still?: number;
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
const FRAME = 3;
// From a tile's frame to its board. The boards, not the frames, stand in line with the texts and the large board.
const EDGE = 9;
// The list is so much wider than the page, or it would cut the frames.
const ROOM = 12;

function Tile({ choice, inUse, isLater, onLayout, onPress, picked, several, width }: { choice: Choice; inUse: boolean; /** Its place is there, its board comes in a moment. */ isLater: boolean; onLayout?: (event: LayoutChangeEvent) => void; onPress: () => void; picked: boolean; several: boolean; width: number }) {
  return (
    <Press
      accessibilityLabel={inUse ? `${choice.name}, saved` : choice.name}
      accessibilityRole={several ? "checkbox" : "radio"}
      accessibilityState={{ checked: picked }}
      aria-checked={picked}
      onLayout={onLayout}
      onPress={onPress}
      style={{
        backgroundColor: picked ? withAlpha(CHOSEN, 0.2) : "transparent",
        borderColor: picked ? CHOSEN : "transparent",
        borderCurve: "continuous",
        borderRadius: 16,
        borderWidth: FRAME,
        gap: 7,
        padding: EDGE - FRAME,
        paddingBottom: 9,
        width,
      }}
    >
      {isLater ? <View style={{ aspectRatio: BOARD_PHOTO_WIDTH / BOARD_PHOTO_HEIGHT }} /> : choice.tile}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 }}>
        {choice.opens ? null : (
          <View style={{ alignItems: "center", backgroundColor: picked ? CHOSEN : "transparent", borderColor: picked ? CHOSEN : withAlpha(c.textPrimary, 0.3), borderRadius: 11, borderWidth: 1.5, height: 22, justifyContent: "center", width: 22 }}>
            {picked ? <Icon color="#000000" name="check" size={12} weight="semibold" /> : null}
          </View>
        )}
        <Text maxFontSizeMultiplier={LARGEST_NAME} numberOfLines={2} style={{ flexShrink: 1, color: picked ? c.textPrimary : c.textSecondary, fontSize: 15, fontWeight: picked ? "600" : "400", lineHeight: 20, letterSpacing: -0.2 }}>
          {choice.name}
        </Text>
      </View>
    </Press>
  );
}

/**
 * Pick by looking: the board stays large at the top while the choices scroll under it. A tap only
 * shows; "Try on board" plays it on the real one for a moment; "Save" chooses.
 */
export function ChooserScreen({
  action,
  backTo,
  deviceId,
  inUse,
  onTry,
  onUse,
  opensAtTop = false,
  pick = null,
  sections,
  several,
  start,
  title,
  tryState,
}: {
  /** A setting that goes with whatever is chosen. */
  action?: { onPress: () => void; title: string; value: string };
  /** Where Back leads, if not to the page for after a check-in. */
  backTo?: () => void;
  deviceId: string;
  /** The id of what the board has now, or null. */
  inUse: string | null;
  onTry: (id: string) => Promise<unknown>;
  onUse: (id: string) => void;
  /** Opens with the first group in sight; the large board shows what is picked. Else it scrolls to the picked one. */
  opensAtTop?: boolean;
  /** Picks this one when it changes, for example a new drawing. */
  pick?: { id: string } | null;
  sections: ChoiceSection[];
  /** Marks several: a tap marks one and shows it, a second tap takes it out. The page that opens this one keeps them. */
  several?: {
    canSave: boolean;
    /** Large until the first tap. */
    intro: Choice;
    /** Above the button: how many, or what is missing. */
    line: string;
    marked: readonly string[];
    onSave: () => void;
    onToggle: (id: string) => void;
    side: { label: string; onPress: () => void };
  };
  /** The one that is picked when the page opens; else what is in use. */
  start?: string;
  title: string;
  tryState: "ready" | "offline" | "sample";
}) {
  const router = useRouter();
  const reduced = useReducedMotion();
  const { fontScale, height: windowHeight, width: windowWidth } = useWindowDimensions();
  const wide = isWideWebLayout(windowWidth);
  // A phone held sideways: the board above the choices would leave them no room.
  const beside = wide || (windowWidth > windowHeight && windowHeight < 600);
  // With large text only the board stays at the top: the words under it would leave the choices no room.
  const wordsScroll = !beside && fontScale > 1.4;
  const { width, ...measured } = useMeasuredWidth();
  const moving = TILES_MOVE && !reduced;
  const lists = sections.map((section) => ({ ...section, list: section.choices(moving) }));
  const all = lists.flatMap((section) => section.list.filter((choice) => !choice.opens));
  const [pickedId, setPickedId] = useState(several?.intro.id ?? start ?? inUse ?? all[0].id);
  const [seenPick, setSeenPick] = useState(pick);
  if (pick !== seenPick) {
    setSeenPick(pick);
    if (pick) setPickedId(pick.id);
  }
  const [trying, setTrying] = useState(false);
  // Opened at the top, the boards below the screen are drawn once the page is there: all at once, they hold it back after the tap.
  const [hasAll, setHasAll] = useState(!opensAtTop || process.env.EXPO_OS === "web");
  useEffect(() => {
    if (hasAll) return;
    const timer = setTimeout(() => setHasAll(true), REST_AFTER_MS);
    return () => clearTimeout(timer);
  }, [hasAll]);
  const said = useSaid("try");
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
  const picked = all.find((choice) => choice.id === pickedId) ?? several?.intro ?? all[0];
  const { startedAt, value: note } = useElapsed(picked.id, picked.note ?? noNote);
  const { preview } = picked;
  const draw = (now: number) => preview(Math.max(0, now - startedAt), now);
  const used = picked.id === inUse;

  const back = backTo ?? (() => (router.canGoBack() ? router.back() : router.replace(afterCheckInPath(deviceId))));
  const tryIt = () => {
    if (tryState !== "ready") {
      if (tryState === "sample") say("try", "Needs a real board");
      else sayProblem("try", "Board is offline");
      return;
    }
    setTrying(true);
    onTry(picked.id).then(
      () => setTimeout(() => setTrying(false), TRY_MS),
      () => {
        setTrying(false);
        sayProblem("try", "Not sent. Try again");
      },
    );
  };

  const lights = <BoardLights draw={draw} moving={!reduced} still={startedAt + (picked.still ?? 1200)} />;
  const words = (
    <>
      <View style={{ alignItems: "center", flexDirection: "row", gap: 12, minHeight: 48 }}>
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
    </>
  );
  const stage = (
    <View style={{ gap: wide ? 20 : 12 }}>
      {lights}
      {wordsScroll ? null : words}
    </View>
  );
  const buttons = several ? (
    <View style={{ gap: 8 }}>
      <View style={{ alignItems: "center", flexDirection: "row", gap: 12, minHeight: 34 }}>
        <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={LARGEST_NAME} style={{ color: c.textSecondary, flex: 1, fontSize: 15, lineHeight: 20, letterSpacing: -0.1 }}>
          {several.line}
        </Text>
        <Button
          compact
          label={several.side.label}
          largest={LARGEST_BUTTON}
          onPress={() => {
            several.side.onPress();
            setPickedId(several.intro.id);
          }}
          tone="secondary"
        />
      </View>
      <Button disabled={!several.canSave} label="Save collection" largest={LARGEST_BUTTON} onPress={several.onSave} />
    </View>
  ) : (
    <View style={{ flexDirection: "row", gap: 10 }}>
      <View style={{ flex: 1 }}>
        <Button disabled={trying || picked.none} label="Try on board" largest={LARGEST_BUTTON} onPress={tryIt} said={trying ? "On your board" : (said?.text ?? null)} tone="secondary" />
      </View>
      <View style={{ flex: 1 }}>
        <Button
          disabled={used}
          label={used ? "Saved" : "Save"}
          largest={LARGEST_BUTTON}
          onPress={() => {
            onUse(picked.id);
            back();
          }}
        />
      </View>
    </View>
  );
  // A collection saved on the page over this one may not reach the board.
  const news = <Said gap={8} of={`art ${deviceId}`} side={0} />;
  const gap = wide ? 14 : 8;
  const columns = width >= 760 ? 3 : 2;
  const tile = Math.floor((width + 2 * EDGE - gap * (columns - 1)) / columns);
  const gallery = (
    <ScrollView
      ref={list}
      alwaysBounceVertical={false}
      contentContainerStyle={{ paddingBottom: 24, paddingHorizontal: ROOM, paddingTop: 6 }}
      onContentSizeChange={() => {
        if (wanted.current !== null) list.current?.scrollTo({ animated: false, y: wanted.current });
      }}
      onScrollBeginDrag={() => (wanted.current = null)}
      showsVerticalScrollIndicator={false}
      style={{ flex: 1, marginHorizontal: -ROOM }}
    >
      <View {...measured} style={{ gap: 24 }}>
        {wordsScroll ? <View style={{ gap: 12 }}>{words}</View> : null}
        {lists.map((section, at) => {
          const before = lists.slice(0, at).reduce((count, { list: theirs }) => count + theirs.length, 0);
          const isFirst = section.list.some((choice) => choice.id === firstId);
          return (
            <View key={section.id} onLayout={isFirst ? place("section") : undefined} style={{ gap: 8 }}>
              <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
                <Text accessibilityRole="header" style={{ color: c.textPrimary, fontSize: 17, lineHeight: 22, fontWeight: "600", letterSpacing: -0.35 }}>
                  {section.title}
                </Text>
                {section.detail ? <Text style={{ color: c.textTertiary, flexShrink: 1, fontSize: 14, lineHeight: 19 }}>{section.detail}</Text> : null}
              </View>
              <View onLayout={isFirst ? place("row") : undefined} style={{ flexDirection: "row", flexWrap: "wrap", columnGap: gap, marginHorizontal: -EDGE, rowGap: 6 }}>
                {width > 0
                  ? section.list.map((choice, index) => (
                      <Tile choice={choice} inUse={choice.id === inUse} isLater={!hasAll && before + index >= AT_FIRST} key={choice.id} onLayout={choice.id === firstId ? place("tile") : undefined} onPress={
                          choice.opens ??
                          (() => {
                            setPickedId(choice.id);
                            several?.onToggle(choice.id);
                          })
                        }
                        picked={several ? several.marked.includes(choice.id) : choice.id === picked.id}
                        several={Boolean(several)}
                        width={tile} />
                    ))
                  : null}
              </View>
            </View>
          );
        })}
      </View>
    </ScrollView>
  );
  return (
    <>
      {HAS_NATIVE_BAR ? null : <Stack.Screen options={{ headerShown: false }} />}
      <ScreenView bar={{ onBack: back, title }} bottomInset={0} contentMaxWidth={beside ? 1360 : theme.layout.narrowContentWidth}>
        {beside ? (
          <View style={{ flex: 1, gap: wide ? 24 : 10 }}>
            <View style={{ flex: 1, flexDirection: "row", gap: wide ? 48 : 24 }}>
              <View style={{ flex: 1, gap: wide ? 24 : 10, minWidth: 0, paddingBottom: 12 }}>
                {/* In a low window it scrolls, so that the buttons stay in sight. */}
                <ScrollView alwaysBounceVertical={false} showsVerticalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 1 }}>
                  {stage}
                </ScrollView>
                <View style={{ gap: 8, maxWidth: 440 }}>
                  {news}
                  {buttons}
                </View>
              </View>
              <View style={{ flex: 1, gap: 14, minWidth: 0 }}>
                {gallery}
              </View>
            </View>
          </View>
        ) : (
          <View style={{ flex: 1, gap: 12 }}>
            {stage}
            {gallery}
            <View style={{ gap: 8, paddingBottom: 12, paddingTop: 4 }}>
              {news}
              {buttons}
            </View>
          </View>
        )}
      </ScreenView>
    </>
  );
}
