import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, useWindowDimensions, View, type GestureResponderEvent } from "react-native";

import { StudioAction, StudioBack, StudioHeader } from "@/components/app/studio-controls";
import { PieceBoard } from "@/components/art/art-board";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import { ScreenView } from "@/components/layout/screen-frame";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useDrawings, useTryOnBoard } from "@/hooks/use-board-art";
import { useSwipeBackLock } from "@/hooks/use-swipe-back-lock";
import { useWebUnsavedGuard } from "@/hooks/use-web-unsaved-guard";
import { TRY_MS } from "@/lib/board-art/after-checkin";
import { DRAWING_COLOR_NAMES, DRAWING_COLORS, drawingData, drawLine, EMPTY_DRAWING, fillFrom, newDrawingId, type Light } from "@/lib/board-art/drawing";
import { withAlpha } from "@/lib/color";
import { artPath } from "@/lib/device-routes";
import { showDialog, showToast } from "@/lib/dialog";
import { isWideWebLayout } from "@/lib/web-layout";

const c = theme.colors;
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
function Grid({ lights, onEnd, onStart, onTouch, view }: { lights: string; onEnd: () => void; onStart: (light: Light) => void; onTouch: (light: Light) => void; view: (typeof VIEWS)[number] }) {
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
                <GridLight color={DRAWING_COLORS[Number.parseInt(lights[row * COLS + view.first + at], 16)]} key={at} size={size} />
              ))}
            </View>
          ))
        : null}
    </View>
  );
}

function Swatch({ index, onPress, selected }: { index: number; onPress: () => void; selected: boolean }) {
  return (
    <Pressable
      accessibilityLabel={index === 0 ? "Eraser" : DRAWING_COLOR_NAMES[index]}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      aria-checked={selected}
      onPress={onPress}
      style={{ alignItems: "center", height: 42, justifyContent: "center", width: "12.5%" }}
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
            backgroundColor: index === 0 ? withAlpha(c.textPrimary, 0.1) : DRAWING_COLORS[index],
            borderRadius: 14,
            height: 28,
            justifyContent: "center",
            width: 28,
          }}
        >
          {index === 0 ? <Icon color={c.textPrimary} name="close" size={13} weight="semibold" /> : null}
        </View>
      </View>
    </Pressable>
  );
}

function Tool({ disabled, label, onPress, selected }: { disabled?: boolean; label: string; onPress: () => void; selected?: boolean }) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        alignItems: "center",
        backgroundColor: selected ? c.control : withAlpha(c.textPrimary, 0.09),
        borderRadius: 18,
        flex: 1,
        justifyContent: "center",
        minHeight: 36,
        paddingHorizontal: 6,
        opacity: disabled ? 0.4 : pressed ? 0.7 : 1,
      })}
    >
      <Text adjustsFontSizeToFit minimumFontScale={0.6} numberOfLines={1} style={{ color: selected ? c.textInverse : c.textPrimary, fontSize: 15, fontWeight: "500", letterSpacing: -0.2 }}>{label}</Text>
    </Pressable>
  );
}

/** Draw a still picture, light by light, and see it on the board above while drawing. */
export function DrawScreen() {
  const device = useRoutedDevice();
  const router = useRouter();
  const { height, width } = useWindowDimensions();
  const wide = isWideWebLayout(width);
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { drawings, removeDrawing, saveDrawing } = useDrawings();
  const [saved] = useState(() => drawings.find((drawing) => drawing.id === id) ?? null);
  const [lights, setLights] = useState(saved?.lights ?? EMPTY_DRAWING);
  const [history, setHistory] = useState<string[]>([]);
  const [color, setColor] = useState(3);
  const [filling, setFilling] = useState(false);
  const [view, setView] = useState(0);
  const [trying, setTrying] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const { demo, reachable, tryOut } = useTryOnBoard(device);

  // Between two touches of one stroke there may be no new render.
  const now = useRef(lights);
  const stroke = useRef<{ color: number; last: Light } | null>(null);
  const show = (next: string) => {
    now.current = next;
    setLights(next);
  };
  const remember = () => {
    // Read here: React may run the update only after the next light is drawn.
    const before = now.current;
    setHistory((states) => [...states.slice(-49), before]);
  };

  const start = (light: Light) => {
    // A second touch with the same color takes the light away again.
    const same = now.current[light.row * COLS + light.col] === color.toString(16);
    const next = filling ? fillFrom(now.current, light, same ? 0 : color) : drawLine(now.current, light, light, same ? 0 : color);
    stroke.current = filling ? null : { color: same ? 0 : color, last: light };
    if (next === now.current) return;
    remember();
    show(next);
  };
  const touch = (light: Light) => {
    const { current } = stroke;
    if (!current || (light.row === current.last.row && light.col === current.last.col)) return;
    show(drawLine(now.current, current.last, light, current.color));
    current.last = light;
  };

  const empty = lights === EMPTY_DRAWING;
  const changed = lights !== (saved?.lights ?? EMPTY_DRAWING);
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
    const taken = new Set(drawings.map(({ name }) => name));
    let number = 1;
    while (taken.has(`Drawing ${number}`)) number += 1;
    saveDrawing({ id: newDrawingId(Date.now()), lights, name: saved?.name ?? `Drawing ${number}` }, saved?.id ?? null);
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
  const piece = useMemo(() => ({ data: drawingData(lights), id: "my-try", name: "Drawing" }), [lights]);
  const tryIt = () => {
    if (demo || !reachable) {
      showToast(demo ? "On a real board this plays for 10 seconds" : "Your board is offline");
      return;
    }
    setTrying(true);
    tryOut({ show: "piece" }, null, piece).then(
      () => setTimeout(() => setTrying(false), TRY_MS),
      () => {
        setTrying(false);
        showToast("That didn’t reach your board. Try again.", "error");
      },
    );
  };

  const board = <PieceBoard moving={false} piece={piece} />;
  const editor = (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: "row", gap: 8 }}>
        {VIEWS.map(({ label }, index) => (
          <Tool key={label} label={label} onPress={() => setView(index)} selected={view === index} />
        ))}
      </View>
      <Grid
        lights={lights}
        onEnd={() => {
          stroke.current = null;
        }}
        onStart={start}
        onTouch={touch}
        view={VIEWS[view]}
      />
      <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
        {DRAWING_COLORS.map((_, index) => (
          <Swatch index={index} key={index} onPress={() => setColor(index)} selected={color === index} />
        ))}
      </View>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Tool label="Fill" onPress={() => setFilling(!filling)} selected={filling} />
        <Tool
          disabled={history.length === 0}
          label="Undo"
          onPress={() => {
            show(history[history.length - 1]);
            setHistory(history.slice(0, -1));
          }}
        />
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
    </View>
  );
  const action = <StudioAction disabled={empty || !changed} label="Save" onPress={save} />;
  const tryButton = <Button disabled={trying || empty} label={trying ? "On your board" : "Try on board"} onPress={tryIt} tone="secondary" />;

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenView bottomInset={0} contentMaxWidth={wide ? 1360 : theme.layout.narrowContentWidth} style={wide ? { paddingHorizontal: 40 - theme.layout.pagePadding, paddingTop: 18 } : undefined}>
        {wide ? (
          <View style={{ gap: 24 }}>
            <StudioHeader action={action} left={<StudioBack onPress={goBack} />} title="Draw" />
            <View style={{ flexDirection: "row", gap: 48 }}>
              <View style={{ flex: 1, gap: 24, minWidth: 0 }}>
                {board}
                <View style={{ maxWidth: 220 }}>{tryButton}</View>
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>{editor}</View>
            </View>
          </View>
        ) : (
          <View style={{ flex: 1, gap: 14 }}>
            <View style={{ alignItems: "center", flexDirection: "row", gap: 12, minHeight: 44 }}>
              <StudioBack onPress={goBack} />
              <Text accessibilityRole="header" style={{ flex: 1, color: c.textPrimary, fontSize: 20, lineHeight: 26, fontWeight: "600", letterSpacing: -0.4 }}>
                Draw
              </Text>
              {action}
            </View>
            {/* The smallest phones have no room for both: there the enlarged half takes its place. */}
            {height < 740 && view > 0 ? null : board}
            {editor}
            <View style={{ flex: 1 }} />
            <View style={{ paddingBottom: 12 }}>{tryButton}</View>
          </View>
        )}
      </ScreenView>
    </>
  );
}
