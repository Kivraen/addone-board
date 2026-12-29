import { HStack, Image, RoundedRectangle, Circle, Spacer, Text, VStack, ZStack } from "@expo/ui/swift-ui";
import {
  accessibilityElement,
  accessibilityLabel,
  aspectRatio,
  background,
  clipShape,
  containerBackground,
  font,
  foregroundStyle,
  frame,
  kerning,
  lineLimit,
  minimumScaleFactor,
  monospacedDigit,
  offset,
  opacity,
  padding,
  rotationEffect,
  shadow,
  shapes,
  strokeBorder,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
import { createWidget, type WidgetEnvironment } from "expo-widgets";

import type { WidgetContent } from "../lib/home-widget";

export type AddOneWidgetProps = Partial<WidgetContent> & { style: "board" | "lock" | "number" | "week" };
export type AddOneWidgetConfiguration = { habit: string };

/**
 * All four widgets. iOS runs this function on its own, outside the app: it can't use anything from this
 * file or an import other than @expo/ui, so everything it needs is inside it.
 */
function AddOneWidget(props: AddOneWidgetProps, environment: WidgetEnvironment<AddOneWidgetConfiguration>) {
  "widget";

  const boards = props.boards ?? [];
  const board = boards.find((candidate) => candidate.id === environment.configuration?.habit) ?? boards[0];
  const small = environment.widgetFamily === "systemSmall";
  // A tinted or clear Home Screen and the Lock Screen keep only how see-through a color is.
  const plain = (environment.widgetRenderingMode ?? "fullColor") !== "fullColor";
  // StandBy and the tinted styles take the background away, and the case with it.
  const bare = plain || (environment as { showsContainerBackground?: boolean }).showsContainerBackground === false;
  const white = "#F8F9FA";
  const gray = "#A6A9AE";
  const accent = board?.accent ?? white;
  const fill = { maxHeight: Infinity, maxWidth: Infinity };
  // A tap opens Home on this board (app/(app)/(tabs)/index.tsx).
  const link = (props.link ?? "addone://") + (board ? "?board=" + encodeURIComponent(board.id) : "");

  const lighter = (hex: string, share: number) =>
    "#" +
    [1, 3, 5]
      .map((at) => {
        const channel = parseInt(hex.slice(at, at + 2), 16);
        return Math.round(channel + (255 - channel) * share).toString(16).padStart(2, "0");
      })
      .join("");
  const darker = (hex: string, share: number) =>
    "#" +
    [1, 3, 5]
      .map((at) => Math.round(parseInt(hex.slice(at, at + 2), 16) * share).toString(16).padStart(2, "0"))
      .join("");

  // A nudge fills today's light in the friend's color. A cheer leaves it as it is, with a thin ring in the friend's color.
  const friends = board?.friends;
  const light = (mark: string, key: string, radius: number, glow: number, large = false, isToday = false): React.ReactElement => {
    const [day, goal, missed] = board?.colors ?? [white, white, white];
    const friend = isToday ? friends : undefined;
    if (friend && plain && friend.kind === "nudge") {
      return (
        <ZStack key={key} modifiers={[aspectRatio({ contentMode: "fit", ratio: 1 })]}>
          <RoundedRectangle
            cornerRadius={radius}
            modifiers={[
              foregroundStyle("#FFFFFF0D"),
              strokeBorder({ content: "#FFFFFF", cornerRadius: radius, shape: "roundedRectangle", style: { lineWidth: large ? 1.8 : 1 } }),
            ]}
          />
          <RoundedRectangle cornerRadius={radius * 0.5} modifiers={[foregroundStyle("#FFFFFF"), padding({ all: radius * 1.2 })]} />
        </ZStack>
      );
    }
    if (friend && !plain && friend.kind === "cheer") {
      const out = large ? 3.2 : 1.7;
      return (
        <ZStack key={key} modifiers={[aspectRatio({ contentMode: "fit", ratio: 1 })]}>
          {light(mark, "l", radius, glow, large)}
          <RoundedRectangle
            cornerRadius={radius + out}
            modifiers={[
              foregroundStyle("#FFFFFF00"),
              strokeBorder({ content: friend.colors[0], cornerRadius: radius + out, shape: "roundedRectangle", style: { lineWidth: large ? 2 : 1.3 } }),
              padding({ all: -out }),
              shadow({ color: friend.colors[0] + "70", radius: glow }),
            ]}
          />
        </ZStack>
      );
    }
    const color = friend?.kind === "nudge" ? friend.colors[0] : mark === "d" ? day : mark === "g" ? goal : mark === "m" ? missed : null;
    const square = [aspectRatio({ contentMode: "fit", ratio: 1 })];
    if (color) {
      return (
        <RoundedRectangle
          cornerRadius={radius}
          key={key}
          modifiers={
            plain
              ? [foregroundStyle(mark === "m" ? "#FFFFFF73" : "#FFFFFF"), ...square]
              : [
                  foregroundStyle({
                    center: { x: 0.5, y: 0.5 },
                    colors: [lighter(color, 0.42), color],
                    endRadius: glow * (large ? 3 : 1.5),
                    startRadius: 0,
                    type: "radialGradient",
                  }),
                  ...square,
                  shadow({ color: color + "70", radius: glow }),
                ]
          }
        />
      );
    }
    const open = mark === "t" || mark === "u";
    const base = plain ? (mark === "." ? "#FFFFFF14" : "#FFFFFF2B") : large ? (mark === "." ? "#FFFFFF0B" : "#FFFFFF17") : mark === "." ? "#0F1012" : "#191B1E";
    return (
      <RoundedRectangle
        cornerRadius={radius}
        key={key}
        modifiers={[
          foregroundStyle(open ? "#FFFFFF0D" : base),
          ...(open
            ? [
                strokeBorder({
                  content: mark === "t" ? "#FFFFFFA6" : "#FFFFFF40",
                  cornerRadius: radius,
                  shape: "roundedRectangle",
                  style: { lineWidth: large ? 1.6 : 0.9 },
                }),
              ]
            : []),
          ...square,
        ]}
      />
    );
  };

  const grid = (rows: string[], columns: number, look: { fade?: boolean; gap: number; glow: number; radius: number }) => (
    <HStack spacing={look.gap}>
      {Array.from({ length: columns }, (_, col) => (
        <VStack
          key={"c" + col}
          modifiers={look.fade ? [opacity(Math.max(0, Math.min(1, (columns - 0.5 - col) / (columns * 0.55))))] : []}
          spacing={look.gap}
        >
          {rows.map((row, index) => light(row[col], "r" + index, look.radius, look.glow, false, friends?.at.row === index && friends.at.col === col))}
        </VStack>
      ))}
    </HStack>
  );

  const tail = [accessibilityElement("ignore"), widgetURL(link)];
  // The board's front: a black pane with a rounded edge that catches the light and one soft reflection across its
  // corner. iOS shows a widget no picture of the wallpaper behind it, so the glass is drawn.
  const clear = (share: number) => "#FFFFFF" + Math.round(share * 255).toString(16).padStart(2, "0");
  const pane = [
    background({
      // SwiftUI spreads the colors evenly, so the reflection's clean edge is a jump between two of many.
      colors: Array.from({ length: 48 }, (_, at) => clear(at < 29 ? 0.16 - 0.11 * (at / 28) : 0)),
      endPoint: { x: 0.62, y: 1 },
      startPoint: { x: 0, y: 0 },
      type: "linearGradient",
    }),
    background({ colors: ["#1E1F22", "#0A0A0B", "#040405", "#070708"], endPoint: { x: 0.6, y: 1 }, startPoint: { x: 0, y: 0 }, type: "linearGradient" }),
    clipShape("containerRelativeShape"),
    strokeBorder({
      content: { colors: [0.42, 0.12, 0.05, 0.05, 0.17].map(clear), endPoint: { x: 1, y: 1 }, startPoint: { x: 0, y: 0 }, type: "linearGradient" },
      shape: "containerRelativeShape",
      style: { lineWidth: 1 },
    }),
  ];
  // The case catches the light at the top left.
  const printed = board?.caseColor;
  const caseShades = printed ? [lighter(printed, 0.1), darker(printed, 0.86), darker(printed, 0.66)] : ["#E8E5E0", "#C9C6C1", "#A5A29D"];
  // The Board style has the case around the glass.
  const cased = props.style === "board";
  const body = (inside: React.ReactElement) =>
    bare ? (
      <ZStack modifiers={[containerBackground("#050506", "widget"), accessibilityLabel(spoken), ...tail]}>{inside}</ZStack>
    ) : cased ? (
      <ZStack
        modifiers={[
          containerBackground(
            {
              colors: caseShades,
              endPoint: { x: 0.75, y: 1 },
              startPoint: { x: 0.2, y: 0 },
              type: "linearGradient",
            },
            "widget",
          ),
          accessibilityLabel(spoken),
          ...tail,
        ]}
      >
        <ZStack modifiers={[...pane, strokeBorder({ content: "#000000", shape: "containerRelativeShape", style: { lineWidth: 0.5 } }), padding({ all: 6.5 })]}>{inside}</ZStack>
      </ZStack>
    ) : (
      <ZStack modifiers={[...pane, containerBackground("#050506", "widget"), accessibilityLabel(spoken), ...tail]}>{inside}</ZStack>
    );
  const spoken = board
    ? [
        board.name,
        board.doneToday ? "done today" : "today is open",
        board.goal ? board.count + " of " + board.goal + " this week" : "streak " + board.count,
        friends ? friends.text : "",
        board.asOf ? board.asOf.long : "",
      ]
        .filter(Boolean)
        .join(", ")
    : "Open AddOne";

  // Who nudged or cheered, behind a small light for each or the AddOne plus. Takes the place of a quiet line.
  const notice = (size: number) => {
    if (!friends) return null;
    const dot = size * 0.56;
    const plus = size * 1.12;
    const tone = (color: string) => foregroundStyle(plain ? "#FFFFFF" : color);
    return (
      <HStack spacing={size * 0.4}>
        {friends.kind === "nudge" ? (
          <HStack spacing={size * 0.14}>
            {friends.colors.map((color, index) => (
              <RoundedRectangle
                cornerRadius={dot * 0.26}
                key={"f" + index}
                modifiers={[tone(color), frame({ height: dot, width: dot }), ...(plain ? [] : [shadow({ color: color + "90", radius: dot * 0.4 })])]}
              />
            ))}
          </HStack>
        ) : (
          <ZStack modifiers={[frame({ height: plus, width: plus })]}>
            {[
              { color: "#FFFFFF", x: 0, y: 0 },
              { color: "#FF3296", x: 0, y: -1 },
              { color: "#FF9632", x: 1, y: 0 },
              { color: "#C8FF32", x: 0, y: 1 },
              { color: "#32FFC8", x: -1, y: 0 },
            ].map(({ color, x, y }, index) => (
              <RoundedRectangle
                cornerRadius={plus * 0.067}
                key={"p" + index}
                modifiers={[tone(color), frame({ height: plus * 0.28, width: plus * 0.28 }), offset({ x: x * plus * 0.32, y: y * plus * 0.32 })]}
              />
            ))}
          </ZStack>
        )}
        <Text modifiers={[font({ size, weight: "medium" }), tone(white), lineLimit(1), minimumScaleFactor(0.8)]}>{friends.text}</Text>
      </HStack>
    );
  };

  // Signed out, or no board yet: the AddOne mark as a board shows it when it starts.
  if (!board) {
    const mark = (row: number, col: number) => [[4, 0], [5, 1], [4, 2], [3, 3]].some(([y, x]) => y === row && x === col);
    const logo = (
      <HStack modifiers={[frame({ height: 30, width: 42 })]} spacing={3.5}>
        {[0, 1, 2, 3].map((col) => (
          <VStack key={"c" + col} spacing={3.5}>
            {[3, 4, 5].map((row) => (
              <RoundedRectangle cornerRadius={1.8} key={"r" + row} modifiers={[foregroundStyle(mark(row, col) ? "#F2F4F7" : "#FFFFFF00")]} />
            ))}
          </VStack>
        ))}
      </HStack>
    );
    if (props.style === "lock") {
      return <ZStack modifiers={[frame(fill), containerBackground("#FFFFFF00", "widget"), accessibilityLabel(spoken), ...tail]}>{logo}</ZStack>;
    }
    return body(
      <VStack modifiers={[frame(fill)]} spacing={16}>
        {logo}
        <Text modifiers={[font({ size: 13, weight: "medium" }), foregroundStyle(gray)]}>Open AddOne</Text>
      </VStack>,
    );
  }

  if (props.style === "lock") {
    if (environment.widgetFamily === "accessoryCircular") {
      // The week's goal as a ring of parts; without a goal, the last seven days.
      const parts = board.goal ?? 7;
      const on = Math.min(parts, board.count);
      // One dashed circle per tone, so the parts bend with the ring. The round ends take the line's width out of each gap.
      // With a date the ring is wider and thinner, so that the small text stays clear of it.
      const size = board.asOf ? 56 : 54;
      const line = board.asOf ? 4 : 5;
      const around = Math.PI * (size - line);
      const gap = parts > 1 ? line + 4 : 0;
      const part = around / parts - gap;
      const ring = (color: string, dash: number[]) => (
        <Circle
          modifiers={[
            foregroundStyle("#FFFFFF00"),
            strokeBorder({ content: color, shape: "circle", style: { dash, lineCap: "round", lineWidth: line } }),
            frame({ height: size, width: size }),
            rotationEffect(-90 + (gap / 2 / around) * 360),
          ]}
        />
      );
      return (
        <ZStack modifiers={[frame(fill), containerBackground("#FFFFFF00", "widget"), accessibilityLabel(spoken), ...tail]}>
          <Circle modifiers={[foregroundStyle("#FFFFFF1F")]} />
          {ring("#FFFFFF47", gap ? [part, gap] : [])}
          {on > 0 ? ring("#FFFFFF", gap ? Array.from({ length: on * 2 }, (_, index) => (index % 2 === 0 ? part : index === on * 2 - 1 ? around : gap)) : []) : null}
          <VStack modifiers={[padding({ horizontal: board.asOf ? 10 : 14 })]} spacing={-2}>
            <Text modifiers={[font({ size: board.asOf ? 18 : 23, weight: "semibold" }), monospacedDigit(), minimumScaleFactor(0.6), lineLimit(1)]}>
              {String(board.count)}
            </Text>
            {board.asOf ? <Text modifiers={[font({ size: 8, weight: "medium" }), minimumScaleFactor(0.6), lineLimit(1)]}>{board.asOf.short}</Text> : null}
          </VStack>
        </ZStack>
      );
    }
    return (
      <VStack
        alignment="leading"
        modifiers={[frame({ ...fill, alignment: "leading" }), containerBackground("#FFFFFF00", "widget"), accessibilityLabel(spoken), ...tail]}
        spacing={2}
      >
        {grid(board.rows, 21, { gap: 2.2, glow: 0, radius: 1.4 })}
        {friends ? notice(10) : board.asOf ? <Text modifiers={[font({ size: 9.5, weight: "medium" }), lineLimit(1)]}>{board.asOf.long}</Text> : null}
      </VStack>
    );
  }

  if (props.style === "board") {
    // On the small widget the lights make room for the line below them.
    const raised = small && board.asOf ? 3 : 0;
    const lights = (
      <ZStack modifiers={[frame(fill), padding({ bottom: 13 + raised, horizontal: small ? 11 : 11.5, top: 13 - raised })]}>
        {small ? grid(board.rows, 8, { gap: 4.6, glow: 4, radius: 2.6 }) : grid(board.rows, 21, { gap: 4.2, glow: 4, radius: 2.4 })}
      </ZStack>
    );
    const date = board.asOf ? (
      <VStack modifiers={[frame({ ...fill, alignment: "bottom" }), padding({ bottom: 2 })]}>
        <Text modifiers={[font({ size: 8.5, weight: "medium" }), foregroundStyle(plain ? "#FFFFFF" : gray), lineLimit(1)]}>{board.asOf.long}</Text>
      </VStack>
    ) : null;
    return body(
      <ZStack>
        {lights}
        {date}
      </ZStack>,
    );
  }

  const name = (size: number) => (
    <Text
      modifiers={[
        font({ size, weight: "semibold" }),
        kerning(size > 18 ? -0.5 : -0.2),
        foregroundStyle(white),
        lineLimit(1),
        minimumScaleFactor(0.8),
      ]}
    >
      {board.name}
    </Text>
  );
  const quiet = (text: string, size: number, color = gray) => (
    <Text modifiers={[font({ size, weight: "medium" }), foregroundStyle(plain && color === gray ? "#FFFFFFB3" : color), lineLimit(1), minimumScaleFactor(0.8)]}>{text}</Text>
  );

  if (props.style === "week") {
    const lamp = (index: number) => (
      <VStack key={"d" + index} spacing={small ? 4 : 8}>
        {light(board.week.lights[index], "l", small ? 7 : 8.5, small ? 6 : 8, true, index === board.week.today)}
        <Text
          modifiers={[
            font({ size: 10.5, weight: "semibold" }),
            foregroundStyle(index === board.week.today ? white : plain ? "#FFFFFF99" : "#8A8E94"),
            lineLimit(1),
            minimumScaleFactor(0.7),
          ]}
        >
          {board.week.labels[index]}
        </Text>
      </VStack>
    );
    const inWords = board.goal ? board.count + " of " + board.goal + " this week" : board.count === 1 ? "1 day in a row" : board.count + " days in a row";
    const edge = cased && !bare ? 5 : 0;
    return body(
      <VStack alignment="leading" modifiers={[frame(fill), padding({ horizontal: 16 - edge, vertical: (small ? (board.asOf || friends ? 12 : 14) : 16) - edge })]} spacing={0}>
        {small ? (
          <VStack alignment="leading" spacing={0}>
            {name(15)}
            {friends ? notice(10.5) : board.asOf ? quiet(board.asOf.long, 10) : null}
          </VStack>
        ) : (
          <VStack alignment="leading" spacing={2}>
            {name(21)}
            <HStack spacing={0}>
              {friends ? notice(13.5) : board.doneToday ? quiet("Done today", 13.5, accent) : quiet(inWords, 13.5)}
              <Spacer minLength={8} />
              {board.asOf ? quiet(board.asOf.long, 11.5) : friends || board.doneToday ? quiet(inWords, 13.5) : null}
            </HStack>
          </VStack>
        )}
        <Spacer minLength={small ? 4 : 10} />
        {small ? (
          <VStack spacing={7}>
            <HStack spacing={7}>{[0, 1, 2, 3].map(lamp)}</HStack>
            <HStack spacing={7}>{[4, 5, 6, 7].map(lamp)}</HStack>
          </VStack>
        ) : (
          <HStack spacing={7}>{[0, 1, 2, 3, 4, 5, 6, 7].map(lamp)}</HStack>
        )}
      </VStack>,
    );
  }

  const bars = Math.max(1, Math.min(7, board.goal ?? 7));
  const figures = (
    <VStack alignment="leading" modifiers={[frame({ ...fill, alignment: "leading" })]} spacing={0}>
      {name(15)}
      <Spacer minLength={0} />
      <HStack alignment="lastTextBaseline" spacing={5}>
        <Text modifiers={[font({ size: 66, weight: "semibold" }), kerning(-3), monospacedDigit(), foregroundStyle(white), lineLimit(1), minimumScaleFactor(0.5)]}>
          {String(board.count)}
        </Text>
        {board.goal ? (
          <Text modifiers={[font({ size: 27, weight: "medium" }), foregroundStyle(plain ? "#FFFFFF99" : "#8D9197"), lineLimit(1)]}>{"/ " + board.goal}</Text>
        ) : null}
      </HStack>
      <Spacer minLength={0} />
      <HStack modifiers={[frame({ height: 6 })]} spacing={4}>
        {Array.from({ length: bars }, (_, index) => {
          // As on Home: a goal fills from the left, a streak runs up to today.
          const on = board.goal ? index < board.count : index >= bars - board.count;
          return (
            <RoundedRectangle
              cornerRadius={3}
              key={"b" + index}
              modifiers={
                plain
                  ? [foregroundStyle(on ? "#FFFFFF" : "#FFFFFF38")]
                  : on
                    ? [foregroundStyle(accent), shadow({ color: accent + "50", radius: 4 })]
                    : [foregroundStyle("#FFFFFF29")]
              }
            />
          );
        })}
      </HStack>
      <HStack modifiers={[padding({ top: 8 })]} spacing={4}>
        {friends
          ? notice(11.5)
          : board.doneToday && !board.asOf
            ? quiet("Done today", 11.5, accent)
            : quiet((board.goal ? "This week" : "Day streak") + (board.asOf ? " · " + board.asOf.short : ""), 11.5)}
      </HStack>
    </VStack>
  );
  const edge = cased && !bare ? 5 : 0;
  return body(
    <HStack modifiers={[frame(fill), padding({ bottom: 14 - edge, leading: 16 - edge, top: 14 - edge, trailing: (small ? 16 : 10) - edge })]} spacing={18}>
      {figures}
      {small ? null : grid(board.rows, 11, { fade: true, gap: 4.6, glow: 4.5, radius: 2.8 })}
    </HStack>,
  );
}

/** One per style, so that each stands on its own page when someone adds a widget. The names are in app.config.js too. */
export const addOneWidgets = [
  createWidget<AddOneWidgetProps, AddOneWidgetConfiguration>("AddOneBoard", AddOneWidget, { style: "board" }),
  createWidget<AddOneWidgetProps, AddOneWidgetConfiguration>("AddOneNumber", AddOneWidget, { style: "number" }),
  createWidget<AddOneWidgetProps, AddOneWidgetConfiguration>("AddOneWeek", AddOneWidget, { style: "week" }),
  createWidget<AddOneWidgetProps, AddOneWidgetConfiguration>("AddOneLock", AddOneWidget, { style: "lock" }),
].map((widget, index) => ({ style: (["board", "number", "week", "lock"] as const)[index], widget }));
