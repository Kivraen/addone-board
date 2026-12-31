// People as a short list, to put them in my order. In place of the cards until "Done".

import { useEffect, useMemo, useRef } from "react";
import { Text, useWindowDimensions, View, type ViewProps } from "react-native";

import { Lights } from "@/components/board/small-boards";
import { HoldList } from "@/components/ui/hold-list";
import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { announce } from "@/lib/announce";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import type { FollowedPerson } from "@/lib/community/today";
import type { SharedBoard } from "@/types/addone";

import { Avatar } from "./community-ui";

const GRIP = 48;
const c = theme.colors;
type Person = FollowedPerson<SharedBoard>;
const frontFirst = ({ boards, front }: Person) => [...boards].sort((a, b) => Number(b.id === front) - Number(a.id === front));

const BOARD = 92;
/** So much of the next board looks out from behind the first. */
const BEHIND = 7;

function BoardLights({ board, width }: { board: SharedBoard; width: number }) {
  const cells = useMemo(() => buildBoardCells(board), [board]);
  const palette = useMemo(() => getMergedPalette(board.paletteId, board.customPalette), [board.customPalette, board.paletteId]);
  return <Lights cells={cells} palette={palette} width={width} />;
}

/** Their board as on their card, and with several the next one behind it. */
function Boards({ boards }: { /** The one that stands for them first. */ boards: SharedBoard[] }) {
  const { fontScale, width: screen } = useWindowDimensions();
  const [first, next] = boards;
  // The name needs the room more.
  if (fontScale >= 1.5 || screen < 340) return null;
  const width = screen < 375 || fontScale > 1.2 ? 64 : BOARD;
  return (
    <View accessibilityElementsHidden aria-hidden importantForAccessibility="no-hide-descendants" style={next ? { paddingTop: BEHIND, paddingRight: BEHIND } : { paddingRight: BEHIND }}>
      {next ? <View style={{ position: "absolute", top: 0, right: 0, opacity: 0.7 }}><BoardLights board={next} width={width} /></View> : null}
      <BoardLights board={first} width={width} />
    </View>
  );
}

/** Taken here a row moves at once. In a browser the arrow keys move it too. */
function Grip({ id, label, onMove }: { id: string; label: string; onMove: (by: number) => void }) {
  const keys =
    process.env.EXPO_OS === "web"
      ? ({
          id: `move ${id}`,
          onKeyDown: (event: { key: string; preventDefault: () => void }) => {
            const by = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
            if (by === 0) return;
            event.preventDefault();
            onMove(by);
          },
          tabIndex: 0,
        } as unknown as ViewProps)
      : null;
  return (
    <View
      accessibilityActions={[{ name: "increment", label: "Move up" }, { name: "decrement", label: "Move down" }]}
      accessibilityLabel={label}
      accessibilityRole={process.env.EXPO_OS === "web" ? "button" : "adjustable"}
      accessible
      onAccessibilityAction={(event) => onMove(event.nativeEvent.actionName === "increment" ? -1 : 1)}
      style={[{ width: GRIP, height: 52, alignItems: "flex-end", justifyContent: "center", paddingRight: 6, borderRadius: 12 }, process.env.EXPO_OS === "web" ? ({ cursor: "grab", touchAction: "none" } as object) : null]}
      {...keys}
    >
      <Icon color={c.textSecondary} name="drag" size={18} />
    </View>
  );
}

export function ArrangePeople({ covered, handleOf, onSort, people }: { /** So much of the page lies under the tabs. */ covered: number; /** Only where two have the same name. */ handleOf: (person: Person) => string | null; onSort: (ids: string[]) => void; people: Person[] }) {
  const heldAt = useRef(0);
  // A row that took another place has lost the keys.
  const keyed = useRef<string | null>(null);
  useEffect(() => {
    if (keyed.current) document.getElementById(`move ${keyed.current}`)?.focus();
    keyed.current = null;
  }, [people]);
  const nameOf = (person: Person) => person.boards[0].ownerName;
  const spoken = (person: Person) => [nameOf(person), handleOf(person)].filter(Boolean).join(", @");
  return (
    <View style={{ maxWidth: 640 }}>
      <HoldList
        covered={covered}
        grip={GRIP}
        heldAt={heldAt}
        items={people}
        keyOf={({ key }) => key}
        onSort={onSort}
        render={(person, isFirst, move) => (
          <View style={{ minHeight: 68, paddingVertical: 7, flexDirection: "row", alignItems: "center", gap: 12, borderTopWidth: 1, borderColor: isFirst ? "transparent" : "#FFFFFF14" }}>
            <Avatar name={nameOf(person)} size={40} url={person.boards[0].ownerAvatarUrl} />
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <Text numberOfLines={2} style={{ color: c.textPrimary, fontSize: 17, lineHeight: 22, fontWeight: "600", letterSpacing: -0.35 }}>{nameOf(person)}</Text>
              {handleOf(person) ? <Text numberOfLines={1} style={{ color: c.textTertiary, fontSize: 13, lineHeight: 18, letterSpacing: -0.1 }}>{`@${handleOf(person)}`}</Text> : null}
              <Text numberOfLines={1} style={{ color: c.textSecondary, fontSize: 14, lineHeight: 19, letterSpacing: -0.1 }}>{frontFirst(person).map(({ habitName }) => habitName).filter(Boolean).join(", ")}</Text>
            </View>
            <Boards boards={frontFirst(person)} />
            <Grip
              id={person.key}
              label={`Move ${spoken(person)}`}
              onMove={(by) => {
                if (process.env.EXPO_OS === "web") keyed.current = person.key;
                move(by);
                announce(`${spoken(person)} moved ${by < 0 ? "up" : "down"}`);
              }}
            />
          </View>
        )}
        surface={c.bgElevated}
      />
    </View>
  );
}
