import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { memo, type ReactNode, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { Pressable, Text, useWindowDimensions, View, type GestureResponderEvent } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import Svg, { Circle, Defs, LinearGradient, Stop } from "react-native-svg";
import ColorPicker, { HueSlider, Panel1 } from "reanimated-color-picker";

import { PieceBoard } from "@/components/art/art-board";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import { ScreenView } from "@/components/layout/screen-frame";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { say, sayProblem } from "@/lib/said";
import { useSaid } from "@/components/ui/said";
import { theme } from "@/constants/theme";
import { useDrawings, useTryOnBoard } from "@/hooks/use-board-art";
import { useSwipeBackLock } from "@/hooks/use-swipe-back-lock";
import { useWebUnsavedGuard } from "@/hooks/use-web-unsaved-guard";
import { TRY_MS } from "@/lib/board-art/after-checkin";
import { DRAWING_COLOR_NAMES, DRAWING_COLORS, drawingData, drawLine, EMPTY_DRAWING, fillFrom, joinColors, looksSame, newDrawingId, nextDrawingName, ownColors, placeColor, sameColors, swapColor, type Light } from "@/lib/board-art/drawing";
import { withAlpha } from "@/lib/color";
import { artPath } from "@/lib/device-routes";
import { showDialog } from "@/lib/dialog";
import { MOTION, timing } from "@/lib/motion";
import { HAS_NATIVE_BAR } from "@/lib/page-bar-options";
import { isWideWebLayout } from "@/lib/web-layout";

const c = theme.colors;
const ERASER = DRAWING_COLORS[0];
/** One own color made into another, and the row of own colors before that. */
type Swap = { from: string; own: readonly string[]; to: string };
const COLS = 21;
const ROWS = 8;
/** What the grid shows: all lights, or half of them twice as large for a finger. */
const VIEWS = [
  { first: 0, label: "Whole board", shown: COLS },
  { first: 0, label: "Left half", shown: 11 },
  { first: 10, label: "Right half", shown: 11 },
];

const GridLight = memo(function GridLight({ color, size }: { color: string; size: number }) {
  const off = color === DRAWING_COLORS[0];
  return (
    <View style={{ height: size, padding: size > 24 ? 2 : 1, width: size }}>
      <View style={{ backgroundColor: off ? withAlpha(c.textPrimary, 0.08) : color, borderCurve: "continuous", borderRadius: size * 0.2, flex: 1 }} />
    </View>
  );
});

/** The lights to draw on, with a finger or a mouse. */
function Grid({ colors, lights, onEnd, onStart, onTouch, view }: { colors: readonly string[]; lights: string; onEnd: () => void; onStart: (light: Light) => void; onTouch: (light: Light) => void; view: (typeof VIEWS)[number] }) {
  const [width, setWidth] = useState(0);
  const size = width / view.shown;
  const lightAt = ({ nativeEvent }: GestureResponderEvent): Light => ({
    col: view.first + Math.min(view.shown - 1, Math.max(0, Math.floor(nativeEvent.locationX / size))),
    row: Math.min(ROWS - 1, Math.max(0, Math.floor(nativeEvent.locationY / size))),
  });
  return (
    <View
      accessibilityLabel="Drawing area, 21 lights wide and 8 high"
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      onMoveShouldSetResponder={() => true}
      onResponderGrant={(event) => onStart(lightAt(event))}
      onResponderMove={(event) => onTouch(lightAt(event))}
      onResponderRelease={onEnd}
      onResponderTerminate={onEnd}
      onResponderTerminationRequest={() => false}
      onStartShouldSetResponder={() => true}
      style={[{ aspectRatio: view.shown / ROWS, width: "100%" }, process.env.EXPO_OS === "web" ? ({ cursor: "crosshair", touchAction: "none", userSelect: "none" } as object) : null]}
    >
      {size > 0
        ? Array.from({ length: ROWS }, (_, row) => (
            <View key={row} pointerEvents="none" style={{ flexDirection: "row" }}>
              {Array.from({ length: view.shown }, (_, at) => (
                <GridLight color={colors[Number.parseInt(lights[row * COLS + view.first + at], 16)]} key={at} size={size} />
              ))}
            </View>
          ))
        : null}
    </View>
  );
}

/** In a browser the Tab key would still find what only can't be seen. */
const UNREACHABLE = process.env.EXPO_OS === "web" ? ({ visibility: "hidden" } as object) : null;
/**
 * One of two contents of the same place: one fades out while the other fades in. The one that shows gives the
 * place its height. `keep`: it stays mounted unseen, so that it is there at once when it comes back. `words`: the
 * old one is gone before the new one begins, because two texts over each other can't be read.
 */
function Layer({ children, keep, shown, words }: { children: ReactNode; keep?: boolean; shown: boolean; words?: boolean }) {
  const reduced = useReducedMotion();
  const [there, setThere] = useState(shown);
  if (shown && !there) setThere(true);
  const opacity = useSharedValue(shown ? 1 : 0);
  useEffect(() => {
    const fade = withTiming(shown ? 1 : 0, timing(words && !shown ? MOTION.leave : MOTION.fade, reduced));
    opacity.value = words && shown && !reduced ? withDelay(MOTION.leave, fade) : fade;
    if (shown) return;
    const gone = setTimeout(() => setThere(false), reduced ? 0 : MOTION.fade + 60);
    return () => clearTimeout(gone);
  }, [opacity, reduced, shown, words]);
  const fading = useAnimatedStyle(() => ({ opacity: opacity.value }));
  if (!shown && !there && !keep) return null;
  return (
    <Animated.View
      accessibilityElementsHidden={!shown}
      aria-hidden={!shown}
      importantForAccessibility={shown ? "auto" : "no-hide-descendants"}
      style={[{ pointerEvents: shown ? "auto" : "none" }, shown ? null : { left: 0, position: "absolute", right: 0, top: 0 }, UNREACHABLE && !shown && !there ? UNREACHABLE : null, fading]}
    >
      {children}
    </Animated.View>
  );
}

/** The place of an own color in its row. It slides when a new one comes in before it; the new one comes out of the plus. */
function Place({ at, cell, children, from }: { at: number; cell: number; children: ReactNode; from: number }) {
  const reduced = useReducedMotion();
  const place = useSharedValue(reduced ? at : from);
  useEffect(() => {
    place.value = withTiming(at, timing(MOTION.move, reduced));
  }, [at, place, reduced]);
  const sliding = useAnimatedStyle(() => ({ transform: [{ translateX: place.value * cell }] }));
  return <Animated.View style={[{ left: 0, position: "absolute", top: 0, width: cell }, sliding]}>{children}</Animated.View>;
}

function Swatch({ color, fill, onPress, own, selected }: { color: string; /** As wide as its place, not an eighth of the row. */ fill?: boolean; onPress: () => void; own?: boolean; selected: boolean }) {
  const eraser = color === ERASER;
  // The pencil shows on the chosen one: a second tap changes it.
  const editable = own && selected;
  // The pencil has to be seen on a light color too.
  const [red, green, blue] = [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));
  const mark = eraser || red * 0.3 + green * 0.59 + blue * 0.11 < 140 ? "#FFFFFF" : "#000000";
  return (
    <Pressable
      accessibilityHint={editable ? "Changes this color" : undefined}
      accessibilityLabel={eraser ? "Eraser" : own ? `Your color ${color}` : DRAWING_COLOR_NAMES[DRAWING_COLORS.findIndex((one) => one === color)]}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      aria-checked={selected}
      onPress={onPress}
      style={{ alignItems: "center", height: 42, justifyContent: "center", width: fill ? "100%" : "12.5%" }}
    >
      <View
        style={{
          alignItems: "center",
          borderColor: selected ? c.textPrimary : "transparent",
          borderRadius: 19,
          borderWidth: 2,
          height: 38,
          justifyContent: "center",
          width: 38,
        }}
      >
        <View
          style={{
            alignItems: "center",
            backgroundColor: eraser ? withAlpha(c.textPrimary, 0.1) : color,
            borderColor: withAlpha(c.textPrimary, 0.16),
            borderRadius: 14,
            borderWidth: 1,
            height: 28,
            justifyContent: "center",
            width: 28,
          }}
        >
          {eraser || editable ? <Icon color={mark} name={eraser ? "close" : "edit"} size={13} weight="semibold" /> : null}
        </View>
      </View>
    </Pressable>
  );
}

/** A plus in a ring of all colors. As long as there is no own color, it says what it does. */
function AddColor({ labelled, onPress }: { labelled: boolean; onPress: () => void }) {
  const id = useId();
  return (
    <Pressable accessibilityLabel="Add your own color" accessibilityRole="button" onPress={onPress} style={{ alignItems: "center", flexDirection: "row", height: 42, width: labelled ? "100%" : "12.5%" }}>
      <View style={{ alignItems: "center", height: 42, justifyContent: "center", width: labelled ? "12.5%" : "100%" }}>
        <Svg height={32} style={{ position: "absolute" }} width={32}>
          <Defs>
            {/* From edge to edge of the circle, not of the square around it: else the first and the last color don't show. */}
            <LinearGradient id={id} x1="0.15" x2="0.85" y1="0.15" y2="0.85">
              {["#FF3296", "#FF9632", "#F0FF32", "#32FFC8", "#3296FF", "#9632FF"].map((color, index) => (
                <Stop key={color} offset={index / 5} stopColor={color} />
              ))}
            </LinearGradient>
          </Defs>
          <Circle cx={16} cy={16} fill="none" r={14} stroke={`url(#${id})`} strokeWidth={3} />
        </Svg>
        <Icon color={c.textPrimary} name="add" size={15} weight="semibold" />
      </View>
      {labelled ? <Text style={{ color: c.textPrimary, fontSize: 15, fontWeight: "500", marginLeft: 4 }}>Add your own color</Text> : null}
    </Pressable>
  );
}

function Tool({ disabled, label, onPress, selected }: { disabled?: boolean; label: string; onPress: () => void; selected?: boolean }) {
  const { height, width } = useWindowDimensions();
  // A browser cuts a word that is too long, where the iPhone app makes it smaller. With little room a longer word gets more of it.
  const tight = process.env.EXPO_OS === "web" && (width < 350 || (width > height && width < 700) || (isWideWebLayout(width) && width < 1040));
  return (
    <Press
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={{
        alignItems: "center",
        backgroundColor: selected ? c.control : withAlpha(c.textPrimary, 0.09),
        borderRadius: 18,
        flexBasis: tight ? "auto" : 0,
        flexGrow: 1,
        flexShrink: 1,
        justifyContent: "center",
        minHeight: 36,
        paddingHorizontal: tight ? 2 : 6,
        opacity: disabled ? 0.4 : 1,
      }}
    >
      <Text adjustsFontSizeToFit minimumFontScale={0.6} numberOfLines={1} style={{ color: selected ? c.textInverse : c.textPrimary, fontSize: tight ? 14 : 15, fontWeight: "500", letterSpacing: -0.2 }}>{label}</Text>
    </Press>
  );
}

const HUE_BAR = 25;
/** Any color. One that is in the drawing already changes on the board above at once. */
function Mixer({ height, onChange, onEnd, value }: { height: number; onChange: (hex: string) => void; onEnd: (hex: string) => void; value: string }) {
  return (
    <ColorPicker
      adaptSpectrum
      boundedThumb
      onChangeJS={({ hex }) => onChange(hex)}
      onCompleteJS={({ hex }) => onEnd(hex)}
      style={{ gap: 14 }}
      thumbAnimationDuration={0}
      thumbScaleAnimationDuration={120}
      thumbSize={26}
      value={value}
    >
      <Panel1 style={{ borderRadius: 18, height: Math.max(130, height - 14 - HUE_BAR), width: "100%" }} />
      <HueSlider adaptSpectrum={false} sliderThickness={HUE_BAR} style={{ borderRadius: 14, width: "100%" }} />
    </ColorPicker>
  );
}

/** Draw a still picture, light by light, and see it on the board above while drawing. */
export function DrawScreen() {
  const device = useRoutedDevice();
  const router = useRouter();
  const { fontScale, height, width } = useWindowDimensions();
  const wide = isWideWebLayout(width);
  // The smallest phones have no room for the board and an enlarged half.
  const small = !wide && height < 740;
  // A phone held sideways, or a window as low as one: the lights are beside the colors, and there is no second board.
  const low = width > height && height < (wide ? 480 : 600);
  // The largest text makes the buttons more than twice as high.
  const crowded = small && fontScale > 1.4;
  const hidesBoard = low || crowded || (!wide && height < 600);
  // This page can't scroll, a finger draws on it. So the lights are never higher than the room they have.
  const gridRoom = low ? height - 150 : wide ? height - 320 : crowded ? height - 515 : null;
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { drawings, keepColors, recentColors, removeDrawing, saveDrawing } = useDrawings();
  const [saved] = useState(() => drawings.find((drawing) => drawing.id === id) ?? null);
  const [colorsAtStart] = useState<readonly string[]>(saved?.colors ?? DRAWING_COLORS);
  const [lights, setLights] = useState(() => (saved ? joinColors(saved.lights, colorsAtStart) : EMPTY_DRAWING));
  // The 16 the board's picture has room for. Which color is where is nothing a person has to know.
  const [colors, setColors] = useState(colorsAtStart);
  const [own, setOwn] = useState<readonly string[]>(() => ownColors(saved?.colors, recentColors, ...drawings.map((drawing) => drawing.colors)));
  const [gridHeight, setGridHeight] = useState(0);
  /** A color being made: a new one, or in place of `from`. */
  const [mixing, setMixing] = useState<{ from: string | null; hex: string } | null>(null);
  /** Where the mixer stands. It moves by itself under a finger, so it hears of a color only after that. */
  const [mixed, setMixed] = useState<string>(DRAWING_COLORS[3]);
  /** What the mixer changes, also while it fades out. */
  const [mixFrom, setMixFrom] = useState<string | null>(null);
  /** The newest own color: it comes out of the plus. */
  const [added, setAdded] = useState<string | null>(null);
  const [rowWidth, setRowWidth] = useState(0);
  const [history, setHistory] = useState<{ colors: readonly string[]; lights: string; swapped?: Swap }[]>([]);
  const [color, setColor] = useState<string>(DRAWING_COLORS[3]);
  const [filling, setFilling] = useState(false);
  const [view, setView] = useState(0);
  const [trying, setTrying] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const { demo, reachable, tryOut } = useTryOnBoard(device);

  // Between two touches of one stroke there may be no new render.
  const now = useRef(lights);
  const nowColors = useRef(colors);
  const stroke = useRef<{ color: number; last: Light } | null>(null);
  const show = (next: string) => {
    now.current = next;
    setLights(next);
  };
  const remember = (swapped?: Swap) => {
    // Read here: React may run the update only after the next light is drawn.
    const before = { colors: nowColors.current, lights: now.current, swapped };
    setHistory((states) => [...states.slice(-49), before]);
  };

  const showColors = (next: readonly string[]) => {
    nowColors.current = next;
    setColors(next);
  };
  const setOwnColors = (next: readonly string[]) => {
    setOwn(next);
    keepColors(next);
  };
  const mix = (hex: string, from: string | null) => {
    setMixed(hex);
    setMixFrom(from);
    setMixing({ from, hex });
  };
  const choose = (next: string) => {
    if (mixing) {
      // Any color is a start for the one being made.
      if (next !== ERASER) mix(next, mixing.from);
    } else if (next === color && own.includes(next)) mix(next, next);
    else setColor(next);
  };
  const keepMixed = () => {
    if (!mixing) return;
    const { from, hex } = mixing;
    if (from && from !== hex) {
      remember({ from, own, to: hex });
      showColors(swapColor(nowColors.current, from, hex));
      show(joinColors(now.current, nowColors.current));
      setOwnColors(ownColors(own.map((one) => (one === from ? hex : one))));
    } else if (!from) {
      if (!own.includes(hex)) setAdded(hex);
      setOwnColors(ownColors([hex], own));
    }
    setColor(hex);
    setMixing(null);
  };
  const said = useSaid("try");
  const undo = () => {
    const { colors: before, lights: lightsBefore, swapped } = history[history.length - 1];
    show(lightsBefore);
    showColors(before);
    if (swapped) {
      // As the row was, after what was added since.
      setOwnColors(ownColors(own.filter((one) => one !== swapped.to && !swapped.own.includes(one)), swapped.own));
      if (color === swapped.to) setColor(swapped.from);
    }
    setHistory(history.slice(0, -1));
  };

  const start = (light: Light) => {
    const place = placeColor(nowColors.current, now.current, color);
    if (!place) {
      sayProblem("try", "15 colors at most");
      return;
    }
    // A second touch with the same color takes the light away again.
    const same = now.current[light.row * COLS + light.col] === place.index.toString(16);
    const paint = same ? 0 : place.index;
    const next = filling ? fillFrom(now.current, light, paint) : drawLine(now.current, light, light, paint);
    stroke.current = filling ? null : { color: paint, last: light };
    if (next === now.current) return;
    remember();
    if (place.colors !== nowColors.current) showColors(place.colors);
    show(next);
  };
  const touch = (light: Light) => {
    const { current } = stroke;
    if (!current || (light.row === current.last.row && light.col === current.last.col)) return;
    show(drawLine(now.current, current.last, light, current.color));
    current.last = light;
  };

  const empty = lights === EMPTY_DRAWING;
  const changed = !looksSame({ colors, lights }, { colors: colorsAtStart, lights: saved?.lights ?? EMPTY_DRAWING });
  const goBack = () => (router.canGoBack() ? router.back() : router.replace(artPath(device.id)));
  const latestGoBack = useRef(goBack);
  latestGoBack.current = goBack;
  const holds = changed && !leaving;
  usePreventRemove(holds, () => {
    showDialog("Discard this drawing?", "What you drew since you opened it will be lost.", [
      { style: "cancel", text: "Keep drawing" },
      { onPress: () => setLeaving(true), style: "destructive", text: "Discard" },
    ]);
  });
  // A finger that draws from the edge must not leave the page.
  useSwipeBackLock(true);
  useWebUnsavedGuard(holds, goBack);
  useEffect(() => {
    if (leaving) latestGoBack.current();
  }, [leaving]);

  const save = () => {
    saveDrawing({ ...(sameColors(colors, DRAWING_COLORS) ? {} : { colors }), id: newDrawingId(Date.now()), lights, name: saved?.name ?? nextDrawingName(drawings) }, saved?.id ?? null);
    setLeaving(true);
  };
  const remove = () =>
    showDialog("Delete this drawing?", "It can’t be brought back.", [
      { style: "cancel", text: "Cancel" },
      {
        onPress: () => {
          if (saved) removeDrawing(saved.id);
          setLeaving(true);
        },
        style: "destructive",
        text: "Delete",
      },
    ]);
  const shownColors = useMemo(() => (mixing?.from ? swapColor(colors, mixing.from, mixing.hex) : colors), [colors, mixing]);
  const piece = useMemo(() => ({ data: drawingData(lights, shownColors), id: "my-try", name: "Drawing" }), [lights, shownColors]);
  const shown = useDeferredValue(piece);
  const tryIt = () => {
    if (demo || !reachable) {
      if (demo) say("try", "Needs a real board");
      else sayProblem("try", "Board is offline");
      return;
    }
    setTrying(true);
    tryOut({ show: "piece" }, null, piece).then(
      () => setTimeout(() => setTrying(false), TRY_MS),
      () => {
        setTrying(false);
        sayProblem("try", "Not sent. Try again");
      },
    );
  };

  const board = <PieceBoard moving={false} piece={shown} />;
  const canvas = (
    <>
      <View>
        <Layer keep shown={!mixing}>
          <View onLayout={({ nativeEvent }) => setGridHeight(nativeEvent.layout.height)} style={{ gap: 14 }}>
            <View style={{ flexDirection: "row", gap: 8 }}>
              {VIEWS.map(({ label }, index) => (
                <Tool key={label} label={label} onPress={() => setView(index)} selected={view === index} />
              ))}
            </View>
            <View style={{ alignSelf: "center", maxWidth: gridRoom ? Math.round((gridRoom * VIEWS[view].shown) / ROWS) : undefined, width: "100%" }}>
              <Grid
                colors={colors}
                lights={lights}
                onEnd={() => {
                  stroke.current = null;
                }}
                onStart={start}
                onTouch={touch}
                view={VIEWS[view]}
              />
            </View>
          </View>
        </Layer>
        <Layer shown={mixing !== null}>
          <Mixer
            // As high as what it stands in for, so that the colors under it stay where they are.
            height={gridHeight}
            // A finger still on it may move after the picker was closed: that must not open it again.
            onChange={(hex) => setMixing((current) => (current ? { ...current, hex: hex.toUpperCase() } : null))}
            onEnd={(hex) => {
              setMixed(hex.toUpperCase());
              setMixing((current) => (current ? { ...current, hex: hex.toUpperCase() } : null));
            }}
            value={mixed}
          />
        </Layer>
      </View>
    </>
  );
  const tools = (
    <>
      <View>
        {/* Two rows of their own: eight eighths, each rounded up to a pixel, can be wider than the row, and the last one would wrap. */}
        {[0, 8].map((first) => (
          <View key={first} style={{ flexDirection: "row" }}>
            {DRAWING_COLORS.slice(first, first + 8).map((one) => (
              <Swatch color={one} key={one} onPress={() => choose(one)} selected={!mixing && color === one} />
            ))}
          </View>
        ))}
        <View onLayout={({ nativeEvent }) => setRowWidth(nativeEvent.layout.width)} style={{ height: 42 }}>
          <Layer keep shown={!mixing || mixing.from !== null}>
            <AddColor labelled={own.length === 0} onPress={() => mix(color === ERASER ? DRAWING_COLORS[3] : color, null)} />
          </Layer>
          <Layer shown={mixing !== null && !mixing.from}>
            <Swatch color={mixing?.hex ?? mixed} onPress={() => undefined} selected />
          </Layer>
          {rowWidth > 0
            ? own.map((one, index) => (
                <Place at={index + 1} cell={rowWidth / 8} from={one === added ? 0 : index + 1} key={one}>
                  <Swatch color={mixing?.from === one ? mixing.hex : one} fill onPress={() => choose(one)} own selected={mixing ? mixing.from === one : color === one} />
                </Place>
              ))
            : null}
        </View>
      </View>
      <View>
        <Layer keep shown={!mixing} words>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Tool label="Fill" onPress={() => setFilling(!filling)} selected={filling} />
            <Tool disabled={history.length === 0} label="Undo" onPress={undo} />
            <Tool
              disabled={empty}
              label="Clear"
              onPress={() => {
                remember();
                show(EMPTY_DRAWING);
              }}
            />
            {saved ? <Tool label="Delete" onPress={remove} /> : null}
          </View>
        </Layer>
        <Layer shown={mixing !== null} words>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Tool label="Cancel" onPress={() => setMixing(null)} />
            <Tool label={mixFrom ? "Done" : "Add color"} onPress={keepMixed} selected />
          </View>
        </Layer>
      </View>
    </>
  );
  const tryLabel = "Try on board";
  const trySaid = trying ? "On your board" : (said?.text ?? null);
  const tryButton =
    low && crowded ? (
      // Two lines of the largest text are more than is left beside the lights. These words get smaller instead.
      <View style={{ flexDirection: "row" }}>
        <Tool disabled={trying || empty} label={trySaid ?? tryLabel} onPress={tryIt} />
      </View>
    ) : (
      <Button disabled={trying || empty} label={tryLabel} onPress={tryIt} said={trySaid} tone="secondary" />
    );
  return (
    <>
      {HAS_NATIVE_BAR ? null : <Stack.Screen options={{ headerShown: false }} />}
      <ScreenView
        bar={{ action: { disabled: empty || !changed || mixing !== null, label: "Save", onPress: save, type: "step" }, onBack: goBack, title: "Draw" }}
        bottomInset={0}
        contentMaxWidth={wide || low ? 1360 : theme.layout.narrowContentWidth}
      >
        {low ? (
          <View style={{ flex: 1, gap: 10 }}>
            <View style={{ flex: 1, flexDirection: "row", gap: 24 }}>
              <View style={{ flex: 1.2, minWidth: 0 }}>{canvas}</View>
              <View style={{ flex: 1, gap: 14, minWidth: 0 }}>
                {tools}
                {tryButton}
              </View>
            </View>
          </View>
        ) : wide ? (
          <View style={{ gap: 24 }}>
            <View style={{ flexDirection: "row", gap: 48 }}>
              <View style={{ flex: 1, gap: 24, minWidth: 0 }}>
                {board}
                <View style={{ maxWidth: 220 }}>{tryButton}</View>
              </View>
              <View style={{ flex: 1, gap: 14, minWidth: 0 }}>
                {canvas}
                {tools}
              </View>
            </View>
          </View>
        ) : (
          <View style={{ flex: 1, gap: small ? 8 : 14 }}>
            {hidesBoard || (small && view > 0) ? null : board}
            {canvas}
            {tools}
            <View style={{ flex: 1 }} />
            <View style={{ paddingBottom: 12 }}>{tryButton}</View>
          </View>
        )}
      </ScreenView>
    </>
  );
}
