import { useEffect, useState, type KeyboardEvent } from "react";
import { useWindowDimensions, Pressable, Text, View } from "react-native";
import Animated, {
  FadeIn,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";

import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { gridStep } from "@/lib/web-a11y";
import { BoardPalette, HighlightTarget, PixelCellState, PixelGridMode } from "@/types/addone";

interface PixelGridProps {
  availableWidth?: number;
  availableHeight?: number;
  cells: PixelCellState[][];
  /** A line over the grid: the dates of the selected column. */
  caption?: string | null;
  /** A date over each column. */
  columnLabels?: string[];
  /** A column was pressed, or on a computer reached with the pointer or the keys. */
  onColumn?: (col: number) => void;
  selectedColumn?: number;
  footerHint?: string | null;
  /** What a screen reader calls a day, such as "Monday, December 21". */
  cellName?: (row: number, col: number) => string | null;
  isCellLocked?: (row: number, col: number) => boolean;
  palette: BoardPalette;
  mode: PixelGridMode;
  highlightToday?: HighlightTarget;
  maxWidth?: number;
  onLockedCellPress?: (row: number, col: number) => void;
  pendingPulse?: HighlightTarget | null;
  onCellPress?: (row: number, col: number) => void;
  readOnly?: boolean;
  showFooterHint?: boolean;
  showWeekNumbers?: boolean;
  /** Names shown to the left of the rows. */
  rowLabels?: string[];
  /** False for a Simple board: row 7 holds days and can be tapped like the rest. */
  statusRow?: boolean;
  /** Where the Tab key enters the grid in a browser; the arrow keys lead on from there. */
  tabCell?: HighlightTarget;
}

const ROW_LABEL_WIDTH = 46;
const CAPTION_HEIGHT = 44;
const COLUMN_LABEL_HEIGHT = 18;
const FIRST_CELL: HighlightTarget = { row: 0, col: 0 };

function PendingPulse({ cellSize }: { cellSize: number }) {
  const opacity = useSharedValue(0.24);
  const scale = useSharedValue(1);

  useEffect(() => {
    opacity.value = withRepeat(
      withSequence(withTiming(0.5, { duration: 320 }), withTiming(0.18, { duration: 320 })),
      -1,
      true,
      undefined,
      ReduceMotion.System,
    );
    scale.value = withRepeat(
      withSequence(withTiming(1.08, { duration: 320 }), withTiming(1, { duration: 320 })),
      -1,
      true,
      undefined,
      ReduceMotion.System,
    );
  }, [opacity, scale]);

  const animatedStyle = useAnimatedStyle(() => ({
    opacity: opacity.value,
    transform: [{ scale: scale.value }],
  }));

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        {
          position: "absolute",
          top: -2,
          right: -2,
          bottom: -2,
          left: -2,
          borderRadius: Math.max(6, Math.floor(cellSize * 0.34)),
          borderWidth: 1,
          borderColor: withAlpha(theme.colors.accent, 0.9),
          backgroundColor: withAlpha(theme.colors.accent, 0.14),
        },
        animatedStyle,
      ]}
    />
  );
}

function cellColors(state: PixelCellState, palette: BoardPalette) {
  switch (state) {
    case "done":
      return {
        fill: palette.dayOn,
      };
    case "weekSuccess":
      return {
        fill: palette.weekSuccess,
      };
    case "weekFail":
      return {
        fill: palette.weekFail,
      };
    case "socket":
      return {
        fill: shadeHex(palette.socketEdge, 0.84),
      };
    default:
      return {
        fill: shadeHex(palette.socketEdge, 0.84),
      };
  }
}

function isLitCell(state: PixelCellState) {
  return state === "done" || state === "weekSuccess" || state === "weekFail";
}

function shadeHex(hex: string, factor: number) {
  const normalized = hex.replace("#", "");
  const value =
    normalized.length === 3 ? normalized.split("").map((char) => char + char).join("") : normalized;

  const red = Math.max(0, Math.min(255, Math.round(Number.parseInt(value.slice(0, 2), 16) * factor)));
  const green = Math.max(0, Math.min(255, Math.round(Number.parseInt(value.slice(2, 4), 16) * factor)));
  const blue = Math.max(0, Math.min(255, Math.round(Number.parseInt(value.slice(4, 6), 16) * factor)));

  return `rgb(${red}, ${green}, ${blue})`;
}

function parseColorChannels(color: string) {
  const normalized = color.trim();

  if (normalized.startsWith("#")) {
    const hex = normalized.slice(1);
    const value = hex.length === 3 ? hex.split("").map((char) => char + char).join("") : hex;
    return {
      red: Number.parseInt(value.slice(0, 2), 16),
      green: Number.parseInt(value.slice(2, 4), 16),
      blue: Number.parseInt(value.slice(4, 6), 16),
    };
  }

  const rgbMatch = normalized.match(/rgba?\(([^)]+)\)/i);
  if (!rgbMatch) {
    return null;
  }

  const [red = "0", green = "0", blue = "0"] = rgbMatch[1].split(",").map((part) => part.trim());
  return {
    red: Number.parseFloat(red),
    green: Number.parseFloat(green),
    blue: Number.parseFloat(blue),
  };
}

function relativeLuminance(color: string) {
  const channels = parseColorChannels(color);
  if (!channels) {
    return 0;
  }

  const normalize = (value: number) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };

  return 0.2126 * normalize(channels.red) + 0.7152 * normalize(channels.green) + 0.0722 * normalize(channels.blue);
}

function weekNumberTreatment(fill: string) {
  const luminance = relativeLuminance(fill);
  const useDarkInk = luminance > 0.45;

  return {
    shadowColor: useDarkInk ? withAlpha("#FFFFFF", 0.65) : withAlpha("#000000", 0.82),
    textColor: useDarkInk ? "#050608" : "#F4F5F7",
  };
}

function litPixelTreatment(fill: string) {
  return {
    edgeFill: shadeHex(fill, 0.72),
    centerFill: fill,
    outerGlowOpacity: 0.18,
  };
}

function LitPixelDiffuser({ cellSize, fill }: { cellSize: number; fill: string }) {
  const fullRadius = Math.max(4, Math.floor(cellSize * 0.28));
  const layers = [
    { size: 0.98, alpha: 0.14 },
    { size: 0.8, alpha: 0.24 },
    { size: 0.6, alpha: 0.34 },
    { size: 0.38, alpha: 0.5 },
  ];

  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: fullRadius,
        overflow: "hidden",
      }}
    >
      {layers.map((layer, index) => {
        const size = Math.max(4, Math.floor(cellSize * layer.size));
        return (
          <View
            key={`diffuser-${index}`}
            style={{
              position: "absolute",
              width: size,
              height: size,
              borderRadius: Math.max(3, Math.floor(size * 0.28)),
              backgroundColor: withAlpha(fill, layer.alpha),
            }}
          />
        );
      })}
    </View>
  );
}

export function PixelGrid({
  availableWidth,
  availableHeight,
  caption,
  cells,
  cellName,
  columnLabels,
  footerHint,
  isCellLocked,
  palette,
  mode,
  highlightToday,
  maxWidth,
  onColumn,
  onLockedCellPress,
  pendingPulse = null,
  onCellPress,
  readOnly = false,
  showFooterHint = true,
  showWeekNumbers = false,
  rowLabels,
  selectedColumn,
  statusRow = true,
  tabCell = FIRST_CELL,
}: PixelGridProps) {
  const [tabStop, setTabStop] = useState(tabCell);
  const { width } = useWindowDimensions();
  const unclampedWidth = availableWidth ?? width - 48;
  const resolvedWidth = (maxWidth ? Math.min(unclampedWidth, maxWidth) : unclampedWidth) - (rowLabels ? ROW_LABEL_WIDTH : 0);
  // A board shown on a very narrow screen gets smaller pixels, so its outer columns are not cut off.
  const narrow = mode === "display" && resolvedWidth < 290;
  const gap = narrow ? 3 : mode === "display" || mode === "preview" ? 4 : 5;
  const widthBoundCellSize = Math.floor((resolvedWidth - gap * 20) / 21);
  const hasFooterHint = mode === "edit" && showFooterHint && footerHint !== null;
  // In a browser the hint counts as part of the grid, so the frame around it holds both.
  const hintInside = hasFooterHint && process.env.EXPO_OS === "web";
  const heightBoundCellSize =
    availableHeight !== undefined ? Math.floor((availableHeight - (hintInside ? 32 : 0) - (caption ? CAPTION_HEIGHT : 0) - (columnLabels ? COLUMN_LABEL_HEIGHT + gap : 0) - gap * 7) / 8) : Number.POSITIVE_INFINITY;
  const cellSize = Math.max(narrow ? 6 : 10, Math.min(widthBoundCellSize, heightBoundCellSize));
  const boardWidth = cellSize * 21 + gap * 20;
  const boardHeight = cellSize * 8 + gap * 7;

  // In a browser 147 days would be 147 presses of Tab, so the grid is one stop with arrow keys inside.
  const oneStop = process.env.EXPO_OS === "web" && mode === "edit" && !readOnly;
  const gridKeys = oneStop
    ? {
        "aria-label": "Days. Move with the arrow keys.",
        onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          const next = gridStep(event.key, tabStop.row, tabStop.col, statusRow ? 7 : 8, 21);
          if (!next) return;
          event.preventDefault();
          setTabStop(next);
          event.currentTarget.querySelector<HTMLElement>(`[data-cell="${next.row}-${next.col}"]`)?.focus();
        },
        role: "group",
      }
    : null;

  // "Dec 21" needs about 38 points: on smaller lights every second column has its date.
  const showsLabel = (col: number) =>
    col === selectedColumn || cellSize >= 38 || (col % 2 === 0 && Math.abs(col - (selectedColumn ?? -2)) !== 1);

  return (
    <Animated.View entering={mode === "display" ? undefined : FadeIn.duration(theme.motion.board.duration)} style={{ height: hintInside ? undefined : boardHeight, width: boardWidth, marginLeft: rowLabels ? ROW_LABEL_WIDTH : 0 }}>
      {caption ? (
        <Text style={{ height: CAPTION_HEIGHT, color: theme.colors.textPrimary, fontSize: 20, lineHeight: 26, fontWeight: "600", letterSpacing: -0.4 }}>{caption}</Text>
      ) : null}
      {columnLabels ? (
        // Each day says its own date to a screen reader.
        <View aria-hidden style={{ flexDirection: "row", gap, height: COLUMN_LABEL_HEIGHT, marginBottom: gap }}>
          {columnLabels.map((label, col) => (
            <View key={`date-${col}`} style={{ width: cellSize, alignItems: "center" }}>
              {showsLabel(col) ? (
                <Text numberOfLines={1} style={{ width: 60, maxWidth: 60, color: col === selectedColumn ? theme.colors.textPrimary : theme.colors.textTertiary, fontSize: 11, lineHeight: 16, textAlign: "center" }}>
                  {label}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
      <View {...(gridKeys as object | null)} style={{ gap, width: boardWidth }}>
        {cells.map((row, rowIndex) => (
          <View key={`row-${rowIndex}`} style={{ flexDirection: "row", gap }}>
            {rowLabels?.[rowIndex] ? (
              <Text
                style={{
                  position: "absolute",
                  left: -ROW_LABEL_WIDTH,
                  width: ROW_LABEL_WIDTH - 6,
                  lineHeight: cellSize,
                  color: theme.colors.textSecondary,
                  fontFamily: theme.typography.label.fontFamily,
                  fontSize: 13,
                  textAlign: "right",
                }}
              >
                {rowLabels[rowIndex]}
              </Text>
            ) : null}
            {row.map((cell, colIndex) => {
              const colors = cellColors(cell, palette);
              const lit = isLitCell(cell);
              const treatment = lit ? litPixelTreatment(colors.fill) : undefined;
              const outerGlow = lit && treatment ? withAlpha(colors.fill, treatment.outerGlowOpacity) : "transparent";
              const isToday = highlightToday?.row === rowIndex && highlightToday?.col === colIndex;
              const disabled = readOnly || mode === "display" || mode === "shared" || (statusRow && rowIndex === 7);
              const locked = !disabled && mode === "edit" && (isCellLocked?.(rowIndex, colIndex) ?? false);
              const cellStyle = {
                alignItems: "center" as const,
                justifyContent: "center" as const,
                height: cellSize,
                width: cellSize,
                borderRadius: Math.max(4, Math.floor(cellSize * 0.28)),
                backgroundColor: locked ? shadeHex(palette.socketEdge, 0.56) : lit && treatment ? treatment.edgeFill : colors.fill,
                overflow: "hidden" as const,
                borderWidth: locked ? 1 : 0,
                borderColor: locked ? withAlpha(theme.colors.textTertiary, 0.16) : undefined,
                boxShadow: lit ? `0px 0px ${Math.max(10, Math.floor(cellSize * 0.55))}px ${outerGlow}` : undefined,
              };
              const ledGlow = lit && treatment ? <LitPixelDiffuser cellSize={cellSize} fill={treatment.centerFill} /> : null;

              const showHighlight = mode === "edit" && isToday;
              const showPendingPulse = pendingPulse?.row === rowIndex && pendingPulse?.col === colIndex;
              const showWeekNumber = showWeekNumbers && statusRow && rowIndex === 7;
              const highlight = showHighlight ? (
                <View
                  style={{
                    position: "absolute",
                    top: -2,
                    right: -2,
                    bottom: -2,
                    left: -2,
                    borderRadius: Math.max(6, Math.floor(cellSize * 0.34)),
                    borderWidth: 1,
                    borderColor: withAlpha(theme.colors.accent, 0.88),
                  }}
                />
              ) : null;

              if (disabled) {
                return (
                  <View key={`cell-${rowIndex}-${colIndex}`} style={cellStyle}>
                    {ledGlow}
                    {showWeekNumber ? (
                      <Text
                        selectable={false}
                        style={{
                          color: weekNumberTreatment(lit && treatment ? treatment.centerFill : colors.fill).textColor,
                          fontFamily: theme.typography.label.fontFamily,
                          fontSize: Math.max(8, Math.min(13, Math.floor(cellSize * 0.42))),
                          fontVariant: ["tabular-nums"],
                          lineHeight: Math.max(8, Math.min(13, Math.floor(cellSize * 0.42))),
                          textAlign: "center",
                          textShadowColor: weekNumberTreatment(lit && treatment ? treatment.centerFill : colors.fill).shadowColor,
                          textShadowOffset: { width: 0, height: 0 },
                          textShadowRadius: 3,
                        }}
                      >
                        {colIndex + 1}
                      </Text>
                    ) : null}
                    {showPendingPulse ? <PendingPulse cellSize={cellSize} /> : null}
                    {highlight}
                  </View>
                );
              }

              const dayName = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][rowIndex] ?? `Row ${rowIndex + 1}`;
              const status = lit ? "completed" : "empty";
              const lockedSuffix = locked ? ", before your habit started" : "";
              const name = cellName?.(rowIndex, colIndex);
              // A Simple board has no weekdays per row: name the cell by its place.
              const cellAccessibilityLabel = name
                ? `${name}, ${status}${lockedSuffix}`
                : statusRow
                ? `${dayName}, week ${colIndex + 1}, ${status}${lockedSuffix}`
                : `Column ${colIndex + 1}, day ${rowIndex + 1}, ${status}${lockedSuffix}`;

              return (
                <Pressable
                  {...(oneStop
                    ? {
                        dataSet: { cell: `${rowIndex}-${colIndex}` },
                        onFocus: () => {
                          setTabStop({ row: rowIndex, col: colIndex });
                          onColumn?.(colIndex);
                        },
                        onHoverIn: () => onColumn?.(colIndex),
                        tabIndex: tabStop.row === rowIndex && tabStop.col === colIndex ? (0 as const) : (-1 as const),
                      }
                    : null)}
                  key={`cell-${rowIndex}-${colIndex}`}
                  accessibilityRole="button"
                  accessibilityLabel={cellAccessibilityLabel}
                  accessibilityState={{ disabled: locked && !onLockedCellPress, selected: lit }}
                  onPress={() => {
                    onColumn?.(colIndex);
                    if (locked) {
                      onLockedCellPress?.(rowIndex, colIndex);
                      return;
                    }

                    onCellPress?.(rowIndex, colIndex);
                  }}
                  style={cellStyle}
                >
                  {ledGlow}
                  {showWeekNumber ? (
                    <Text
                      selectable={false}
                      style={{
                        color: weekNumberTreatment(lit && treatment ? treatment.centerFill : colors.fill).textColor,
                        fontFamily: theme.typography.label.fontFamily,
                        fontSize: Math.max(8, Math.min(13, Math.floor(cellSize * 0.42))),
                        fontVariant: ["tabular-nums"],
                        lineHeight: Math.max(8, Math.min(13, Math.floor(cellSize * 0.42))),
                        textAlign: "center",
                        textShadowColor: weekNumberTreatment(lit && treatment ? treatment.centerFill : colors.fill).shadowColor,
                        textShadowOffset: { width: 0, height: 0 },
                        textShadowRadius: 3,
                      }}
                    >
                      {colIndex + 1}
                    </Text>
                  ) : null}
                  {showPendingPulse ? <PendingPulse cellSize={cellSize} /> : null}
                  {locked && !lit ? (
                    <View
                      pointerEvents="none"
                      style={{
                        position: "absolute",
                        top: 0,
                        right: 0,
                        bottom: 0,
                        left: 0,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <View
                        style={{
                          position: "absolute",
                          width: Math.max(8, Math.floor(cellSize * 0.54)),
                          height: 1.5,
                          borderRadius: theme.radius.full,
                          backgroundColor: withAlpha(theme.colors.textTertiary, 0.42),
                          transform: [{ rotate: "45deg" }],
                        }}
                      />
                      <View
                        style={{
                          position: "absolute",
                          width: Math.max(8, Math.floor(cellSize * 0.54)),
                          height: 1.5,
                          borderRadius: theme.radius.full,
                          backgroundColor: withAlpha(theme.colors.textTertiary, 0.42),
                          transform: [{ rotate: "-45deg" }],
                        }}
                      />
                    </View>
                  ) : null}
                  {highlight}
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
      {hasFooterHint ? (
        <Text
          style={{
            marginTop: 12,
            color: theme.colors.textTertiary,
            fontFamily: theme.typography.micro.fontFamily,
            fontSize: theme.typography.micro.fontSize,
            lineHeight: theme.typography.micro.lineHeight,
            letterSpacing: theme.typography.micro.letterSpacing,
            textTransform: "uppercase",
          }}
        >
          {footerHint ?? "Bottom row is automatic. Tap day cells to correct history."}
        </Text>
      ) : null}
    </Animated.View>
  );
}
