import { useMemo } from "react";
import { Text, useWindowDimensions, View } from "react-native";

import { Lights } from "@/components/board/small-boards";
import { theme } from "@/constants/theme";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import { withAlpha } from "@/lib/color";
import { SHARING } from "@/lib/community/rules";
import type { AddOneDevice } from "@/types/addone";

import { Avatar } from "./community-ui";

/** A new board has no light yet: today's is on, as it will be. */
function cellsOf(device: AddOneDevice) {
  const cells = buildBoardCells(device);
  if (cells.some((row) => row.includes("done"))) return cells;
  const { dayIndex, weekIndex } = device.today;
  return cells.map((row, at) => (at === dayIndex ? row.map((cell, col) => (col === weekIndex ? ("done" as const) : cell)) : row));
}

/** What others see once a board is shared, with the name and @username as they are typed. */
export function SharingCard({ avatarUrl, device, name, username }: { avatarUrl?: string | null; device: AddOneDevice; name: string; username: string }) {
  const cells = useMemo(() => cellsOf(device), [device]);
  const palette = useMemo(() => getMergedPalette(device.paletteId, device.customPalette), [device]);
  const { fontScale, width } = useWindowDimensions();
  // Name and username are what goes public, so very large text gets the whole width.
  const stacked = fontScale >= 1.5;
  const text = { numberOfLines: stacked ? 3 : 1 } as const;
  return (
    <View
      style={{
        flexDirection: stacked ? "column" : "row",
        alignItems: stacked ? "flex-start" : "center",
        gap: 12,
        padding: 14,
        borderRadius: 22,
        borderCurve: "continuous",
        backgroundColor: withAlpha(theme.colors.textPrimary, 0.07),
      }}
    >
      {!stacked && width < 360 ? null : <Avatar name={name || null} size={44} url={avatarUrl} />}
      <View style={stacked ? { alignSelf: "stretch" } : { flex: 1, minWidth: 0 }}>
        <Text {...text} style={{ color: theme.colors.textPrimary, fontSize: 16, lineHeight: 21, fontWeight: "600", letterSpacing: -0.3 }}>{name || SHARING.noName}</Text>
        {username ? <Text {...text} style={{ color: theme.colors.textTertiary, fontSize: 14, lineHeight: 19, letterSpacing: -0.1 }}>{`@${username}`}</Text> : null}
        <Text {...text} style={{ color: theme.colors.textSecondary, fontSize: 14, lineHeight: 19, letterSpacing: -0.1 }}>{device.name}</Text>
      </View>
      <Lights cells={cells} palette={palette} />
    </View>
  );
}
