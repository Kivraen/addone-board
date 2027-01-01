import { useIsFocused } from "expo-router/react-navigation";
import { requireNativeView, requireOptionalNativeModule } from "expo";
import { useEffect, useMemo, useRef, useState } from "react";
import { View, ViewProps } from "react-native";

import { useBoardCase } from "./board-case";
import { BoardWithLights } from "./board-lights";
import { useInSight } from "@/hooks/use-in-sight";
import type { Frame } from "@/lib/board-art/draw";
import { CHANGE_STEP_MS } from "@/lib/board-art/glide";
import { boardFrame, pictureFrame } from "@/lib/board-frame";
import { useBoardStyle } from "@/store/board-style";
import { BoardPalette, PixelCellState, TodayPointer } from "@/types/addone";

type NativeProps = ViewProps & {
  frameData: number[];
  /** A color for each light, in place of the days. Empty: the days. */
  picture: number[];
  focused: boolean;
  tilt: boolean;
  caseColor: string | null;
  fadesSides: boolean;
  onUnavailable: () => void;
};

const NativeBoard =
  process.env.EXPO_OS === "ios" && requireOptionalNativeModule("AddOneBoard")
    ? requireNativeView<NativeProps>("AddOneBoard")
    : null;
export const supportsBoardMotion = !!NativeBoard;

/** The photo of the board where the live one stands in its 4:3 view: as large, and as far from the top. */
export const BOARD_PICTURE = { width: "100%", aspectRatio: 4 / 3, justifyContent: "center", paddingHorizontal: "5.79%", paddingTop: "7.92%" } as const;
const LIGHT_STEPS = 24;
const ART_FPS = 15;
const NO_PICTURE: number[] = [];
const NO_TODAY: TodayPointer = { dayIndex: 0, weekIndex: 21 };

/** What `art` shows now, for the board's own lights: they tilt with the board, and nothing lies over it. */
function usePicture(art: ((now: number) => Frame) | null, moving: boolean, stepMs: number) {
  const isInSight = useInSight();
  const [now, setNow] = useState(() => Date.now());
  const isPlaying = art !== null;
  useEffect(() => {
    if (!isPlaying || !moving || !isInSight) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), stepMs);
    return () => clearInterval(timer);
  }, [isInSight, isPlaying, moving, stepMs]);
  // The one it begins with is of this moment, not of the last time.
  const begins = useRef(art);
  const at = begins.current === art ? now : Date.now();
  useEffect(() => {
    begins.current = art;
  });
  return useMemo(() => (art ? pictureFrame(art(at)) : NO_PICTURE), [art, at]);
}

export function LiveBoard({
  active = true,
  art = null,
  cells,
  changing = false,
  daysLight,
  palette,
  simple = false,
  slides = false,
  today,
}: {
  /** False for a home page that is off screen: no motion sensors, no display link. */
  active?: boolean;
  /** An animation or art in place of the days, for any moment. The board itself stays where it is. */
  art?: ((now: number) => Frame) | null;
  cells: PixelCellState[][];
  /** `art` is giving way to something else right now. */
  changing?: boolean;
  /** With `art`: how much light of the days is still on the table, 0 to 1. */
  daysLight?: (now: number) => number;
  palette: BoardPalette;
  /** A Simple board: row 7 is a day, not the week status. */
  simple?: boolean;
  /** Other boards slide in beside it: the room around it then ends softly at the sides. */
  slides?: boolean;
  /** Today's cell; for a Simple board, weekIndex is the column and dayIndex the row. */
  today: TodayPointer;
}) {
  const focused = useIsFocused() && active;
  const tilt = useBoardStyle((state) => state.tilt);
  const boardCase = useBoardCase();
  const caseColor = palette.caseColor ?? boardCase;
  const [failed, setFailed] = useState(false);
  const playing = art !== null;
  const [tableLight, setTableLight] = useState(1);
  useEffect(() => {
    if (!playing || !focused || !daysLight) return;
    const follow = () => setTableLight(Math.round(daysLight(Date.now()) * LIGHT_STEPS) / LIGHT_STEPS);
    follow();
    const timer = setInterval(follow, 1000 / 15);
    return () => clearInterval(timer);
  }, [daysLight, focused, playing]);
  const frameData = useMemo(
    () => (playing ? boardFrame(cells, palette, NO_TODAY, { simple, tableLight }) : boardFrame(cells, palette, today, { simple })),
    [cells, palette, playing, simple, tableLight, today],
  );
  const picture = usePicture(NativeBoard && !failed ? art : null, focused, changing ? CHANGE_STEP_MS : 1000 / ART_FPS);
  return NativeBoard && !failed ? (
    <View pointerEvents="none" style={{ width: "100%", aspectRatio: 4 / 3 }}>
      <NativeBoard
        frameData={frameData}
        picture={picture}
        focused={focused}
        tilt={tilt}
        caseColor={caseColor}
        fadesSides={slides}
        onUnavailable={() => setFailed(true)}
        style={{ width: "100%", height: "100%" }}
      />
    </View>
  ) : (
    <View style={BOARD_PICTURE}>
      <BoardWithLights art={art} cells={cells} moving={focused} palette={palette} reflection />
    </View>
  );
}
