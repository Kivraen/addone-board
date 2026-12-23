import { Image } from "expo-image";
import { memo, useId, useMemo } from "react";
import { View } from "react-native";
import Svg, { Defs, Ellipse, G, LinearGradient, Path, RadialGradient, Rect, Stop } from "react-native-svg";

import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH, columnFrame, lightGroups } from "@/lib/board-photo";
import type { BoardPalette, PixelCellState } from "@/types/addone";

const EMPTY_BOARD = require("../../assets/board/board-front.webp");
const FLOOR = 110;

/**
 * The real board as a still picture with this board's lights on it. Home draws
 * the same board live; everywhere else (friends, setup, questions) uses this.
 */
export const BoardPhoto = memo(function BoardPhoto({
  cells,
  column,
  dimmed = false,
  palette,
  reflection = false,
}: {
  cells: PixelCellState[][];
  /** Frames one column, for picking a week. */
  column?: number;
  /** While loading, or for a board that is hidden. */
  dimmed?: boolean;
  palette: BoardPalette;
  /** Light of the bottom row on the table in front of it. */
  reflection?: boolean;
}) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const groups = useMemo(() => lightGroups(cells, palette), [cells, palette]);
  const height = BOARD_PHOTO_HEIGHT + (reflection ? FLOOR : 0);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={{ width: "100%", aspectRatio: BOARD_PHOTO_WIDTH / height, opacity: dimmed ? 0.5 : 1 }}
    >
      {reflection ? (
        <Svg height="100%" style={{ position: "absolute" }} viewBox={`0 0 ${BOARD_PHOTO_WIDTH} ${height}`} width="100%">
          <Defs>
            <RadialGradient cx="50%" cy="50%" id={`floor${id}`} rx="50%" ry="50%">
              <Stop offset="0" stopColor="#3A3D42" stopOpacity="0.55" />
              <Stop offset="1" stopColor="#3A3D42" stopOpacity="0" />
            </RadialGradient>
            {groups.map((group, index) => (
              <LinearGradient id={`glow${id}${index}`} key={group.color} x1="0" x2="0" y1="0" y2="1">
                <Stop offset="0" stopColor={group.color} stopOpacity="0.34" />
                <Stop offset="1" stopColor={group.color} stopOpacity="0" />
              </LinearGradient>
            ))}
          </Defs>
          <Ellipse cx={BOARD_PHOTO_WIDTH / 2} cy={458} fill={`url(#floor${id})`} rx={600} ry={92} />
          {groups.map((group, index) =>
            group.floor.map((x) => <Rect fill={`url(#glow${id}${index})`} height={88} key={x} width={32} x={x - 16} y={468} />),
          )}
        </Svg>
      ) : null}
      <Image
        contentFit="fill"
        source={EMPTY_BOARD}
        style={{ width: "100%", aspectRatio: BOARD_PHOTO_WIDTH / BOARD_PHOTO_HEIGHT }}
        transition={0}
      />
      <Svg height="100%" style={{ position: "absolute" }} viewBox={`0 0 ${BOARD_PHOTO_WIDTH} ${height}`} width="100%">
        {groups.map((group) => (
          <G key={group.color}>
            <Path d={group.body} fill="none" stroke={group.color} strokeLinejoin="round" strokeOpacity={0.07} strokeWidth={26} />
            <Path d={group.body} fill="none" stroke={group.color} strokeLinejoin="round" strokeOpacity={0.16} strokeWidth={10} />
            <Path d={group.body} fill={group.color} fillOpacity={0.9} />
            <Path d={group.core} fill="#FFFFFF" fillOpacity={0.26} />
          </G>
        ))}
        {column === undefined ? null : <Path d={columnFrame(column)} fill="#FFFFFF" fillOpacity={0.1} stroke="#FFFFFF" strokeOpacity={0.75} strokeWidth={2.5} />}
      </Svg>
    </View>
  );
});
