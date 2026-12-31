import { type ReactNode, useId, useRef, useState } from "react";
import { Text, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import ColorPicker, { HueSlider, Panel1 } from "reanimated-color-picker";

import { BoardPhoto } from "@/components/board/board-photo";
import { CommunityScreen, Notice } from "@/components/community/community-ui";
import { SettingsNote } from "@/components/settings/device-settings-scaffold";
import { Appear } from "@/components/ui/appear";
import { Said } from "@/components/ui/said";
import { Press } from "@/components/ui/press";
import { Shows } from "@/components/ui/shows";
import { theme } from "@/constants/theme";
import { useMyColor } from "@/hooks/use-my-color";
import { getMergedPalette } from "@/lib/board";
import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH, lightCentre } from "@/lib/board-photo";
import { hush, NOT_SAVED, sayProblem } from "@/lib/said";
import { FRIEND_COLORS, friendColor, friendColorName } from "@/lib/friend-color";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { NUDGE_COLOR } from "@/lib/nudges";
import { failures } from "@/lib/observability";
import type { PixelCellState } from "@/types/addone";

const LIGHT = 29;
const SWATCH = 30;
/** Where the picker starts for somebody who has no color of their own yet. */
const FIRST = "#00B7FF";
/** A friend's board, by week, the newest first: "1" is a day that is done. Four days are the goal. */
const WEEKS = ["1010000", "1101101", "0111010", "1011001", "1110110", "0100101", "1101110", "0111011", "1010100", "1101011", "0110111", "1011010", "1110001", "0101000", "1101101"];
const TODAY = { col: 0, row: 3 };
const CELLS: PixelCellState[][] = Array.from({ length: 8 }, (_, row) =>
  Array.from({ length: 21 }, (_, col) => {
    const week = WEEKS[col];
    if (!week) return "socket";
    if (row < 7) return week[row] === "1" ? "done" : "socket";
    if (col === 0) return "socket";
    return week.replaceAll("0", "").length >= 4 ? "weekSuccess" : "weekFail";
  }),
);
/** What the picker says, as a color for a friend's board. */
const usable = ({ hex, hsv }: { hex: string; hsv: string }) => friendColor(hex.slice(0, 7), Number(/[\d.]+/.exec(hsv)?.[0] ?? 0));
const share = (value: number, of: number) => `${(value / of) * 100}%` as const;

function FriendsBoard({ color }: { color: string }) {
  const { x, y } = lightCentre(TODAY.row, TODAY.col);
  return (
    <View accessibilityLabel="A friend’s board with your nudge on it" accessible>
      <BoardPhoto cells={CELLS} palette={getMergedPalette("classic")} />
      <View style={{ position: "absolute", left: share(x - LIGHT / 2, BOARD_PHOTO_WIDTH), top: share(y - LIGHT / 2, BOARD_PHOTO_HEIGHT), width: share(LIGHT, BOARD_PHOTO_WIDTH), aspectRatio: 1, borderRadius: 2.5, backgroundColor: color, boxShadow: `0 0 16px 3px ${color}` }} />
    </View>
  );
}

function Choice({ children, name, onPress, selected }: { children: ReactNode; name: string; onPress: () => void; selected: boolean }) {
  return (
    <Press accessibilityLabel={name} accessibilityRole="radio" accessibilityState={{ checked: selected }} aria-checked={selected} onPress={onPress} style={{ width: 42, height: 44, alignItems: "center", justifyContent: "center" }}>
      <Shows on={selected} style={{ position: "absolute", top: 1, left: 0, width: 42, height: 42, borderRadius: 13, borderCurve: "continuous", borderWidth: 2, borderColor: theme.colors.textPrimary }} />
      {children}
    </Press>
  );
}

/** The automatic choice: a little of each of the four. */
function Four() {
  return (
    <View style={{ width: SWATCH, height: SWATCH, flexDirection: "row", flexWrap: "wrap", gap: 2 }}>
      {FRIEND_COLORS.slice(0, 4).map(({ color }) => (
        <View key={color} style={{ width: SWATCH / 2 - 1, height: SWATCH / 2 - 1, borderRadius: 4, backgroundColor: color }} />
      ))}
    </View>
  );
}

function AnyColor() {
  const id = useId();
  return (
    <Svg height={SWATCH} width={SWATCH}>
      <Defs>
        <LinearGradient id={id} x1="0" x2="1" y1="0" y2="1">
          {["#FF3296", "#FF9632", "#F0FF32", "#32FFC8", "#3296FF", "#9632FF"].map((color, index) => (
            <Stop key={color} offset={index / 5} stopColor={color} />
          ))}
        </LinearGradient>
      </Defs>
      <Rect fill={`url(#${id})`} height={SWATCH} rx={8} width={SWATCH} />
    </Svg>
  );
}

/** The color of my nudges and cheers on friends' boards. The board above shows it as it will look there. */
export function YourColorScreen() {
  const { available, color, isLoading, pick } = useMyColor();
  const isReady = FRIEND_COLORS.some((ready) => ready.color === color);
  const [picks, setPicks] = useState(false);
  // While a finger is on the picker, only the drawn board follows, in this color; it is saved when the finger lifts.
  const [dragged, setDragged] = useState<string | null>(null);
  // Where the finger left it, which can be beside the color that is used.
  const [picker, setPicker] = useState<string | null>(null);
  const last = useRef<string | null>(null);
  const isOwn = picks || (color !== null && !isReady);
  const shown = dragged ?? color ?? NUDGE_COLOR;

  function save(next: string | null) {
    last.current = next;
    hush("my color");
    pick(next).catch((problem) => {
      failures.note(problem, "my-color");
      sayProblem("my color", NOT_SAVED);
      // Back to the color that is saved, unless another choice followed.
      if (last.current !== next) return;
      setPicks(false);
      setPicker(null);
    });
  }
  function choose(next: string | null) {
    triggerNavigationHaptic();
    setPicks(false);
    setPicker(null);
    save(next);
  }
  function pickOwn() {
    if (isOwn) return;
    triggerNavigationHaptic();
    setPicks(true);
    const start = color ?? FIRST;
    setPicker(start);
    save(friendColor(start));
  }

  return (
    <CommunityScreen board={available ? <FriendsBoard color={shown} /> : undefined} boardOnPhone fallbackHref="/profile" loading={isLoading && "Loading your color"} title="Your color">
      {!available ? (
        <Notice text="You can’t choose a color now. Open this page again later." tone="error" />
      ) : (
        <>
          <View accessibilityLabel="Your color" accessibilityRole="radiogroup" style={{ flexDirection: "row", justifyContent: "space-between", marginHorizontal: -(42 - SWATCH) / 2, maxWidth: 412 }}>
            <Choice name="Automatic" onPress={() => choose(null)} selected={!isOwn && color === null}>
              <Four />
            </Choice>
            {FRIEND_COLORS.map((ready) => (
              <Choice key={ready.name} name={ready.name} onPress={() => choose(ready.color)} selected={!isOwn && color === ready.color}>
                <View style={{ width: SWATCH, height: SWATCH, borderRadius: 8, borderCurve: "continuous", backgroundColor: ready.color }} />
              </Choice>
            ))}
            <Choice name="Your own" onPress={pickOwn} selected={isOwn}>
              <AnyColor />
            </Choice>
          </View>
          <View style={{ gap: 4 }}>
            <Text maxFontSizeMultiplier={1.4} style={{ color: theme.colors.textPrimary, fontSize: 21, lineHeight: 26, fontWeight: "600", letterSpacing: -0.45 }}>{isOwn ? "Your own" : friendColorName(color)}</Text>
            <SettingsNote largest={1.4}>
              {isOwn
                ? "Your nudges and cheers light up in this color on every friend’s board. One that looks like a done day, a goal or a missed week shifts a little."
                : color === null
                  ? "On each friend’s board you get a color that few others have there."
                  : "Your nudges and cheers light up in this color on every friend’s board."}
            </SettingsNote>
            <Said gap={4} of="my color" />
          </View>
          {isOwn ? (
            <Appear>
              <ColorPicker
                adaptSpectrum
                boundedThumb
                onChangeJS={(picked) => setDragged(usable(picked))}
                onCompleteJS={(picked) => {
                  setDragged(null);
                  setPicker(picked.hex.slice(0, 7));
                  save(usable(picked));
                }}
                style={{ gap: 18 }}
                thumbAnimationDuration={0}
                thumbSize={26}
                value={picker ?? color ?? FIRST}
              >
                <Panel1 style={{ width: "100%", height: 170, borderRadius: 18 }} />
                <HueSlider adaptSpectrum={false} style={{ borderRadius: 14, width: "100%" }} />
              </ColorPicker>
            </Appear>
          ) : null}
        </>
      )}
    </CommunityScreen>
  );
}
