import { useState } from "react";
import { Pressable, Text, View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useMeasuredWidth } from "@/hooks/use-measured-width";
import { withAlpha } from "@/lib/color";
import { byCheckIn, checkedInToday, onePerOwner, shortName } from "@/lib/community/today";
import { boardAccent } from "@/lib/device-accent";
import { HOLDS_A_NAME } from "@/lib/measure";
import { SECTION_HEADING } from "@/lib/web-a11y";
import type { SharedBoard } from "@/types/addone";

import { Avatar } from "./community-ui";
import { DoneBadge, PeopleHeading } from "./people-cards";

/** Places on a phone while it is closed, and in a row of the open list. */
export const PLACES = 4;
export const FACE = 70;
/** The ring around a face. */
export const FACE_RING = 68;

/** How many faces stand beside each other, and the space between them. */
export function placesIn(width: number, wide: boolean) {
  const columns = wide ? Math.max(PLACES, Math.floor(width / 92)) : PLACES;
  return { columns, gap: width > 0 ? Math.max(0, Math.floor((width - FACE * columns) / (columns - 1))) : 20 };
}

/**
 * The top of Following: who has checked in today. Four faces, and everyone
 * after a tap. From four people on: below that the cards under it are all in
 * view and say the same.
 */
export function TodayStrip(props: { boards: SharedBoard[]; handleFor: (board: SharedBoard) => string | null; onOpen: (handle: string) => void; wide: boolean }) {
  const [open, setOpen] = useState(false);
  const { width, ...measured } = useMeasuredWidth();
  const sorted = onePerOwner(byCheckIn(props.boards));
  if (sorted.length < PLACES) return null;

  const done = sorted.filter((board) => checkedInToday(board));
  const rest = sorted.filter((board) => !checkedInToday(board));
  const { columns, gap } = placesIn(width, props.wide);
  const hasMore = sorted.length > columns;
  const names = sorted.map((board) => board.ownerName);

  const face = (board: SharedBoard) => {
    const isDone = checkedInToday(board);
    const handle = props.handleFor(board);
    const accent = boardAccent(board);
    return (
      <Pressable
        {...HOLDS_A_NAME}
        accessibilityLabel={[board.ownerName, handle ? `@${handle}` : null, board.habitName, isDone ? "checked in today" : "not yet today"].filter(Boolean).join(", ")}
        accessibilityRole="button"
        disabled={!handle}
        key={board.id}
        onPress={() => handle && props.onOpen(handle)}
        style={({ pressed }) => ({ width: FACE, alignItems: "center", gap: 7, opacity: pressed ? 0.6 : 1 })}
      >
        <View style={{ width: FACE_RING, height: FACE_RING, borderRadius: FACE_RING / 2, borderWidth: 2.5, borderColor: isDone ? accent : withAlpha(theme.colors.textPrimary, 0.12), alignItems: "center", justifyContent: "center" }}>
          <View style={{ opacity: isDone ? 1 : 0.5 }}>
            <Avatar name={board.ownerName} size={56} url={board.ownerAvatarUrl} />
          </View>
          {isDone ? <DoneBadge color={accent} size={22} /> : null}
        </View>
        <Text numberOfLines={1} style={{ maxWidth: FACE + 8, color: isDone ? theme.colors.textPrimary : theme.colors.textTertiary, fontSize: 13, lineHeight: 17, letterSpacing: -0.1 }}>
          {shortName({ handle, name: board.ownerName }, names)}
        </Text>
      </Pressable>
    );
  };
  const group = (title: string, boards: SharedBoard[]) =>
    boards.length > 0 ? (
      <View style={{ gap: 14 }}>
        <Text {...SECTION_HEADING} accessibilityRole="header" style={{ color: theme.colors.textSecondary, fontSize: 15, lineHeight: 20, fontWeight: "500", letterSpacing: -0.15 }}>
          {title} <Text style={{ color: theme.colors.textTertiary }}>{boards.length}</Text>
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: gap, rowGap: 18 }}>{boards.map(face)}</View>
      </View>
    ) : null;

  return (
    <View {...measured} style={{ gap: 16 }}>
      <Pressable
        accessibilityHint={hasMore ? (open ? "Shows fewer people" : "Shows everyone you follow") : undefined}
        accessibilityRole={hasMore ? "button" : undefined}
        accessibilityState={hasMore ? { expanded: open } : undefined}
        aria-expanded={hasMore ? open : undefined}
        disabled={!hasMore}
        hitSlop={8}
        onPress={() => setOpen(!open)}
        style={{ minHeight: 32, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}
      >
        <PeopleHeading>{rest.length === 0 && sorted.length > 1 ? "Everyone checked in today" : `${done.length} of ${sorted.length} checked in today`}</PeopleHeading>
        {hasMore ? (
          <View style={{ width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: withAlpha(theme.colors.textPrimary, 0.08) }}>
            <Icon color={theme.colors.textSecondary} name={open ? "chevronUp" : "chevronDown"} size={14} weight="semibold" />
          </View>
        ) : null}
      </Pressable>
      {open && hasMore ? (
        <View style={{ gap: 26 }}>
          {group("Checked in", done)}
          {group("Not yet", rest)}
        </View>
      ) : (
        <View style={{ flexDirection: "row", gap, opacity: width > 0 ? 1 : 0 }}>{sorted.slice(0, columns).map(face)}</View>
      )}
    </View>
  );
}
