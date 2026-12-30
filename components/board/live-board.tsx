import { useIsFocused } from "expo-router/react-navigation";
import { requireNativeView, requireOptionalNativeModule } from "expo";
import { useEffect, useMemo, useState } from "react";
import { View, ViewProps } from "react-native";

import { useBoardCase } from "./board-case";
import { BoardWithLights, Lights } from "./board-lights";
import type { Frame } from "@/lib/board-art/draw";
import { boardFrame } from "@/lib/board-frame";
import { useBoardStyle } from "@/store/board-style";
import { BoardPalette, PixelCellState, TodayPointer } from "@/types/addone";

type NativeProps = ViewProps & {
  frameData: number[];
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

// Where the live board's lights are in its 4:3 view, against the board's photo.
const LIGHTS_OVER_BOARD = { left: "5.83%", position: "absolute", top: "23.1%", width: "88.38%" } as const;
const LIGHT_STEPS = 24;
const HANDOVER_MS = 80;
const NO_TODAY: TodayPointer = { dayIndex: 0, weekIndex: 21 };

export function LiveBoard({
  active = true,
  art = null,
  cells,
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
  // The live board needs a moment to light its days again: until then the last picture stays over it.
  const [lastArt, setLastArt] = useState(() => art);
  useEffect(() => {
    if (art) {
      setLastArt(() => art);
      return;
    }
    const timer = setTimeout(() => setLastArt(null), HANDOVER_MS);
    return () => clearTimeout(timer);
  }, [art]);
  const picture = art ?? lastArt;
  return NativeBoard && !failed ? (
    <View pointerEvents="none" style={{ width: "100%", aspectRatio: 4 / 3 }}>
      <NativeBoard
        frameData={frameData}
        // The lights over it don't tilt along.
        focused={focused && !playing}
        tilt={tilt}
        caseColor={caseColor}
        fadesSides={slides}
        onUnavailable={() => setFailed(true)}
        style={{ width: "100%", height: "100%" }}
      />
      {picture ? (
        <View style={LIGHTS_OVER_BOARD}>
          <Lights draw={picture} moving={focused} />
        </View>
      ) : null}
    </View>
  ) : (
    <View style={{ width: "100%", aspectRatio: 4 / 3, paddingHorizontal: "4%", justifyContent: "center" }}>
      <BoardWithLights art={art} cells={cells} moving={focused} palette={palette} reflection />
    </View>
  );
}
