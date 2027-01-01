import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import Svg, { G, Path } from "react-native-svg";

import { BoardPhoto } from "@/components/board/board-photo";
import { useInSight } from "@/hooks/use-in-sight";
import { DARK_CELLS, DARK_PALETTE } from "@/lib/board-art/dark-board";
import type { Frame } from "@/lib/board-art/draw";
import { CHANGE_STEP_MS } from "@/lib/board-art/glide";
import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH, lightShape } from "@/lib/board-photo";
import type { BoardPalette, PixelCellState } from "@/types/addone";

export interface BoardLightsProps {
  /** The picture at a moment (Date.now()). Keep it the same function while nothing changes. */
  draw: (now: number) => Frame;
  /** `draw` is giving way to something else right now. */
  changing?: boolean;
  /** Off: one still picture. */
  moving?: boolean;
  /** The moment of the still picture. Without it the picture it stopped at stays. */
  still?: number;
  reflection?: boolean;
}

const FPS = 15;

/** Colors close to each other become one, so a picture is a few shapes. */
function groupLights(frame: Frame) {
  const groups = new Map<string, { body: string; core: string; strength: number }>();
  for (let i = 0; i < 168; i += 1) {
    const [r, g, b] = [0, 1, 2].map((k) => Math.min(255, Math.round(frame[i * 3 + k] / 12) * 12));
    const strongest = Math.max(r, g, b);
    if (strongest < 12) continue;
    const color = `rgb(${r},${g},${b})`;
    const group = groups.get(color) ?? { body: "", core: "", strength: strongest / 255 };
    const shape = lightShape(Math.floor(i / 21), i % 21);
    group.body += shape.body;
    group.core += shape.core;
    groups.set(color, group);
  }
  return [...groups];
}

/** Only the lights, the size of the board's photo, to lay over a board. */
export function Lights({ changing = false, draw, moving = true, still }: Omit<BoardLightsProps, "reflection">) {
  const isInSight = useInSight();
  const [now, setNow] = useState(() => (moving ? Date.now() : (still ?? Date.now())));
  useEffect(() => {
    if (!moving) {
      if (still !== undefined) setNow(still);
      return;
    }
    // Under another page it rests with its last picture.
    if (!isInSight) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), changing ? CHANGE_STEP_MS : 1000 / FPS);
    return () => clearInterval(timer);
  }, [changing, isInSight, moving, still]);
  const groups = useMemo(() => groupLights(draw(now)), [draw, now]);
  return (
    <View pointerEvents="none" style={{ aspectRatio: BOARD_PHOTO_WIDTH / BOARD_PHOTO_HEIGHT, width: "100%" }}>
      <Svg height="100%" viewBox={`0 0 ${BOARD_PHOTO_WIDTH} ${BOARD_PHOTO_HEIGHT}`} width="100%">
        {groups.map(([color, group]) => (
          <G key={color}>
            <Path d={group.body} fill="none" stroke={color} strokeLinejoin="round" strokeOpacity={0.14} strokeWidth={14} />
            <Path d={group.body} fill={color} fillOpacity={0.92} />
            <Path d={group.core} fill="#FFFFFF" fillOpacity={0.24 * group.strength} />
          </G>
        ))}
      </Svg>
    </View>
  );
}

export interface BoardWithLightsProps {
  /** An animation or art in place of the days. */
  art?: BoardLightsProps["draw"] | null;
  cells: PixelCellState[][];
  moving?: boolean;
  palette: BoardPalette;
  reflection?: boolean;
}

/** The board's days, or a picture in their place. The case stays the same one: made anew, it would be missing for a moment. */
export function BoardWithLights({ art, cells, moving, palette, reflection = false }: BoardWithLightsProps) {
  return (
    <View pointerEvents="none">
      <BoardPhoto cells={art ? DARK_CELLS : cells} palette={art ? DARK_PALETTE : palette} reflection={reflection} />
      {art ? (
        <View style={{ left: 0, position: "absolute", right: 0, top: 0 }}>
          <Lights draw={art} moving={moving} />
        </View>
      ) : null}
    </View>
  );
}

/** The real board with any picture on it: art, the clock, an animation. Browsers draw it in board-lights.web.tsx. */
export function BoardLights({ reflection = false, ...lights }: BoardLightsProps) {
  return (
    <View pointerEvents="none">
      <BoardPhoto cells={DARK_CELLS} palette={DARK_PALETTE} reflection={reflection} />
      <View style={{ left: 0, position: "absolute", right: 0, top: 0 }}>
        <Lights {...lights} />
      </View>
    </View>
  );
}
