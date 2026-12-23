import { useIsFocused } from "@react-navigation/native";
import { requireNativeView, requireOptionalNativeModule } from "expo";
import { useMemo, useState } from "react";
import { View, ViewProps } from "react-native";

import { DeviceBoardStage } from "./device-board-stage";
import { boardFrame } from "@/lib/board-frame";
import { useBoardStyle } from "@/store/board-style";
import { BoardPalette, PixelCellState, TodayPointer } from "@/types/addone";

type NativeProps = ViewProps & {
  frameData: number[];
  focused: boolean;
  tilt: boolean;
  graphite: boolean;
  onUnavailable: () => void;
};

const NativeBoard =
  process.env.EXPO_OS === "ios" && requireOptionalNativeModule("AddOneBoard")
    ? requireNativeView<NativeProps>("AddOneBoard")
    : null;
export const supportsBoardMotion = !!NativeBoard;

export function LiveBoard({
  active = true,
  cells,
  palette,
  simple = false,
  today,
}: {
  /** False for a home page that is off screen: no motion sensors, no display link. */
  active?: boolean;
  cells: PixelCellState[][];
  palette: BoardPalette;
  /** A Simple board: row 7 is a day, not the week status. */
  simple?: boolean;
  /** Today's cell; for a Simple board, weekIndex is the column and dayIndex the row. */
  today: TodayPointer;
}) {
  const focused = useIsFocused() && active;
  const { tilt, graphite } = useBoardStyle();
  const [failed, setFailed] = useState(false);
  const frameData = useMemo(() => boardFrame(cells, palette, today, { simple }), [cells, palette, simple, today]);
  return NativeBoard && !failed ? (
    <NativeBoard
      pointerEvents="none"
      frameData={frameData}
      focused={focused}
      tilt={tilt}
      graphite={graphite}
      onUnavailable={() => setFailed(true)}
      style={{ width: "100%", aspectRatio: 4 / 3 }}
    />
  ) : (
    <View style={{ width: "100%", aspectRatio: 4 / 3, paddingHorizontal: 24, justifyContent: "center" }}>
      <DeviceBoardStage cells={cells} palette={palette} accentColor={palette.dayOn} />
    </View>
  );
}
