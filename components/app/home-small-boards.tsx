// Under the board on Home: every one of my boards, small, then the plus for one more.

import { type Href, useRouter } from "expo-router";
import { type Ref, useEffect, useMemo, useRef } from "react";
import { View, type ViewInstance } from "react-native";

import { Lights, SMALL_BOARD_EDGE, SmallPlace, SmallRow, type SmallBoardPlace } from "@/components/board/small-boards";
import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useBoardToday } from "@/hooks/use-board-today";
import { announce } from "@/lib/announce";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import { boardLabels, type HomePage, homePageIndicatorValue } from "@/lib/owned-boards";
import type { AddOneDevice } from "@/types/addone";

type PlaceProps = { hereRef: Ref<ViewInstance>; onLongPress: () => void; place: SmallBoardPlace };

function BoardPlace({ device: listed, hereRef, label, onLongPress, place }: PlaceProps & { device: AddOneDevice; label: string }) {
  const { accent, device, done } = useBoardToday(listed);
  const cells = useMemo(() => buildBoardCells(device), [device]);
  const palette = useMemo(() => getMergedPalette(device.paletteId, device.customPalette), [device]);
  return (
    <SmallPlace
      isHere={place.isHere}
      label={`${label}, ${done ? "checked in today" : "not yet today"}`}
      light={done ? accent : null}
      onLongPress={onLongPress}
      onPress={place.onPress}
      ref={hereRef}
    >
      <Lights cells={cells} palette={palette} width={place.width} />
    </SmallPlace>
  );
}

function AddPlace({ hereRef, label, onLongPress, place }: PlaceProps & { label: string }) {
  return (
    <SmallPlace isHere={place.isHere} label={label} onLongPress={onLongPress} onPress={place.onPress} ref={hereRef}>
      {/* As high as a board of this width. */}
      <View style={{ width: place.width, height: ((place.width - 12) * 80) / 210 + 12, alignItems: "center", justifyContent: "center", borderRadius: 7, borderCurve: "continuous", backgroundColor: "#FFFFFF0F" }}>
        <Icon color={theme.colors.textSecondary} name="add" size={15} />
      </View>
    </SmallPlace>
  );
}

// Every page has its own row. With a keyboard, the place just chosen keeps the focus on the next page.
let isFocusMoving = false;

/** With one board there is no row. A long press opens the list of boards. */
export function HomeSmallBoards({ active, devices, index, inset, onGo, pages }: {
  /** This page is on screen. */
  active: boolean;
  devices: AddOneDevice[];
  /** The page this row stands on. */
  index: number;
  inset: number;
  onGo: (index: number) => void;
  pages: HomePage[];
}) {
  const router = useRouter();
  const here = useRef<ViewInstance>(null);
  useEffect(() => {
    if (!active || !isFocusMoving) return;
    isFocusMoving = false;
    here.current?.focus();
  }, [active]);
  if (pages.length < 2) return null;

  const labels = boardLabels(devices);
  const nameOf = (page: HomePage) => (page.kind === "add" ? null : labels[page.deviceId]);
  const go = (next: number) => {
    isFocusMoving = process.env.EXPO_OS === "web" && document.activeElement?.matches(":focus-visible") === true;
    onGo(next);
    announce([nameOf(pages[next]), homePageIndicatorValue(pages, next)].filter(Boolean).join(", "));
  };
  const openList = () => router.push("/boards" as Href);
  return (
    <SmallRow count={pages.length} index={index} inset={inset} onIndex={go}>
      {(of, place) => {
        const page = pages[of];
        const shared = { hereRef: place.isHere ? here : null, onLongPress: openList, place };
        const where = homePageIndicatorValue(pages, of);
        if (page.kind === "add") return <AddPlace {...shared} key={page.key} label={where} />;
        const device = devices.find((candidate) => candidate.id === page.deviceId);
        return device ? <BoardPlace {...shared} device={device} key={page.key} label={`${nameOf(page)}, ${where.toLowerCase()}`} /> : null;
      }}
    </SmallRow>
  );
}

/** Its height on Home: a small board, its frame and the light of today. */
export const HOME_SMALL_BOARDS_HEIGHT = 32 + 2 * SMALL_BOARD_EDGE + 9;
