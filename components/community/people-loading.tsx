// What People looks like before its boards are there: the same parts in the same
// places and sizes as people-cards.tsx and today-strip.tsx, without anyone in them.

import { useIsFocused } from "expo-router/react-navigation";
import { type ReactNode, useEffect, useState } from "react";
import { type DimensionValue, useWindowDimensions, View } from "react-native";

import { BoardPhoto } from "@/components/board/board-photo";
import { theme } from "@/constants/theme";
import { useMeasuredWidth } from "@/hooks/use-measured-width";
import { getMergedPalette } from "@/lib/board";
import { withAlpha } from "@/lib/color";
import { isWideWebLayout } from "@/lib/web-layout";
import type { PixelCellState } from "@/types/addone";

import { BoardGrid } from "./board-grid";
import { Body } from "./community-ui";
import { CARD, CARD_AIR } from "./people-cards";
import { FACE, FACE_RING, placesIn, PLACES } from "./today-strip";

const EMPTY_CELLS: PixelCellState[][] = Array.from({ length: 8 }, () => Array.from({ length: 21 }, () => "future"));
const PALETTE = getMergedPalette("classic");
const FILL = withAlpha(theme.colors.textPrimary, 0.07);
const SLOW_AFTER_MS = 6_000;

/** A line of text to come: as high as the real line, with a thinner bar in it. */
export function TextBar({ bar, line, width }: { bar: number; line: number; width: DimensionValue }) {
  return (
    <View style={{ height: line, justifyContent: "center" }}>
      <View style={{ width, maxWidth: "100%", height: bar, borderRadius: bar / 2, backgroundColor: FILL }} />
    </View>
  );
}

function Circle({ size }: { size: number }) {
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: FILL }} />;
}

/** The board, and on it a line once the wait gets long: there it moves nothing. */
function Board({ note }: { note?: string | null }) {
  return (
    <View>
      <BoardPhoto cells={EMPTY_CELLS} dimmed palette={PALETTE} />
      {note ? (
        <View style={{ position: "absolute", top: "14%", left: "12%", right: "12%", height: "56%", alignItems: "center", justifyContent: "center" }}>
          <Body center>{note}</Body>
        </View>
      ) : null}
    </View>
  );
}

/** Whose card it is, at the top of both. As high as what stands at its right: 44 for the menu, 38 beside Follow. */
function WhoLoading({ height }: { height: number }) {
  return (
    <View style={{ height: 16 + height, flexDirection: "row", alignItems: "center", gap: 11, paddingHorizontal: 18, paddingTop: 16 }}>
      <Circle size={38} />
      <View>
        <TextBar bar={11} line={20} width={112} />
        <TextBar bar={9} line={18} width={78} />
      </View>
    </View>
  );
}

/** `FriendCard` to come. */
function FriendCardLoading({ note }: { note?: string | null }) {
  return (
    <View style={CARD}>
      <WhoLoading height={44} />
      <View style={{ paddingHorizontal: 14, paddingVertical: CARD_AIR }}>
        <Board note={note} />
      </View>
      <View style={{ gap: 16, paddingHorizontal: 20, paddingBottom: 20 }}>
        <View style={{ gap: 3 }}>
          <TextBar bar={9} line={19} width={104} />
          <TextBar bar={18} line={32} width={176} />
        </View>
        <View style={{ height: 73, flexDirection: "row", gap: 20 }}>
          {[0, 1, 2].map((index) => (
            <View key={index} style={{ flex: 1, justifyContent: "space-between", paddingTop: 6 }}>
              <TextBar bar={6} line={6} width="100%" />
              <View>
                <TextBar bar={16} line={30} width={34} />
                <TextBar bar={8} line={16} width={58} />
              </View>
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}

/** `MeetCard` to come. */
function MeetCardLoading({ note }: { note?: string | null }) {
  return (
    <View style={CARD}>
      <WhoLoading height={38} />
      <View style={{ paddingHorizontal: 14, paddingVertical: CARD_AIR }}>
        <Board note={note} />
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingBottom: 18 }}>
        <TextBar bar={17} line={29} width={138} />
        <View style={{ alignItems: "flex-end" }}>
          <TextBar bar={10} line={20} width={54} />
          <TextBar bar={9} line={18} width={68} />
        </View>
      </View>
    </View>
  );
}

function Loading({ children }: { children: (note: string | null) => ReactNode }) {
  const [slow, setSlow] = useState(false);
  // It also waits behind another tab: only the time someone looks at it counts.
  const isFocused = useIsFocused();
  useEffect(() => {
    if (!isFocused) return;
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER_MS);
    return () => clearTimeout(timer);
  }, [isFocused]);
  return (
    <View accessibilityLabel="Loading boards" accessibilityRole="progressbar" accessible>
      {children(slow ? "Still loading. Your connection may be slow." : null)}
    </View>
  );
}

/** Everyone, and search results, while they load. */
export function EveryoneLoading() {
  return (
    <Loading>
      {(note) => (
        <BoardGrid>
          <MeetCardLoading note={note} />
          <MeetCardLoading />
          <MeetCardLoading />
        </BoardGrid>
      )}
    </Loading>
  );
}

function Faces() {
  const wide = isWideWebLayout(useWindowDimensions().width);
  const { width, ...measured } = useMeasuredWidth();
  return (
    <View {...measured} style={{ flexDirection: "row", gap: placesIn(width, wide).gap }}>
      {Array.from({ length: PLACES }, (_, index) => (
        <View key={index} style={{ width: FACE, alignItems: "center", gap: 7 }}>
          <Circle size={FACE_RING} />
          <TextBar bar={8} line={17} width={44} />
        </View>
      ))}
    </View>
  );
}

/** Following while it loads. The faces stand there once it is known that there will be a row of them. */
export function FollowingLoading({ people }: { /** How many people I follow, as far as known. */ people: number }) {
  return (
    <Loading>
      {(note) => (
        <View style={{ gap: 24 }}>
          {people >= PLACES ? (
            <View style={{ gap: 16 }}>
              <TextBar bar={14} line={32} width={196} />
              <Faces />
            </View>
          ) : null}
          <BoardGrid>
            <FriendCardLoading note={note} />
            <FriendCardLoading />
          </BoardGrid>
        </View>
      )}
    </Loading>
  );
}
