// The two ways on from People: to my followers, and to people I could follow.

import { type ComponentRef, useRef, useState } from "react";
import { Text, useWindowDimensions, View } from "react-native";

import { BarButton } from "@/components/app/studio-controls";
import { FloatingMenu } from "@/components/ui/floating-menu";
import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { Swap } from "@/components/ui/swap";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";

import { Avatar } from "./community-ui";
import { CARD } from "./people-cards";

interface Face {
  avatarUrl: string | null;
  displayName: string;
}

const FACES = 3;
/** In the followers line. */
const FACE = 34;
const MOST_FACES = 8;
const OVERLAP = 0.2;
const c = theme.colors;

/** A few faces, one lying over the next. `on`: the color behind them, which cuts each one out. */
function Faces({ most = FACES, on, people, size }: { most?: number; on: string; people: Face[]; size: number }) {
  return (
    <View style={{ flexDirection: "row" }}>
      {people.slice(0, most).map((person, index) => (
        <View key={index} style={{ marginLeft: index ? -size * OVERLAP : 0, borderRadius: size, padding: 2, backgroundColor: on }}>
          {/* Solid under the initials, or the face below shows through. */}
          <View style={{ borderRadius: size, backgroundColor: c.bgElevated }}>
            <Avatar name={person.displayName} size={size} url={person.avatarUrl} />
          </View>
        </View>
      ))}
    </View>
  );
}

/** Under the title: how many follow me, with as many of their faces as fit in the row, and brighter with who is new. */
export function FollowersLine({ newCount, onPress, people }: { newCount: number; onPress: () => void; /** The newest first. */ people: Face[] }) {
  const text = newCount > 0 ? `${newCount} new ${newCount === 1 ? "follower" : "followers"}` : `${people.length} ${people.length === 1 ? "follower" : "followers"}`;
  const { fontScale, width } = useWindowDimensions();
  // What the words, the arrow and the sort button leave, at about 8.4 points a letter.
  const room = width - 2 * theme.layout.pagePadding - 2 * (FOLLOWERS_LINE + 10) - text.length * 8.4 * Math.min(fontScale, 1.6) - 31;
  const step = FACE * (1 - OVERLAP) + 4;
  const most = Math.min(MOST_FACES, Math.max(0, 1 + Math.floor((room - FACE - 4) / step)));
  return (
    <Press
      accessibilityHint="Shows your followers"
      accessibilityLabel={newCount > 0 ? `${people.length} ${people.length === 1 ? "follower" : "followers"}, ${newCount} new` : text}
      accessibilityRole="button"
      hitSlop={{ bottom: 6, right: 12, top: 6 }}
      onPress={onPress}
      style={{ alignSelf: "flex-start", minHeight: FOLLOWERS_LINE, flexDirection: "row", alignItems: "center", gap: 9, marginLeft: -2 }}
    >
      {most > 0 ? <Faces most={most} on={c.bgBase} people={newCount > 0 ? people.slice(0, newCount) : people} size={FACE} /> : null}
      <Text maxFontSizeMultiplier={1.6} style={{ color: newCount > 0 ? c.textPrimary : c.textSecondary, fontSize: 16, lineHeight: 21, fontWeight: "500", letterSpacing: -0.2 }}>{text}</Text>
      <Icon color={c.textTertiary} name="chevron" size={13} />
    </Press>
  );
}
export const FOLLOWERS_LINE = 40;

/** Top right. The title beside it already says "People", so the button doesn't; it is read out as "Find new people". With large text the word would lie on the title. */
export function FindButton({ onPress }: { onPress: () => void }) {
  const { fontScale, width } = useWindowDimensions();
  return <BarButton icon="search" label="Find new people" onPress={onPress} text={fontScale > 1.2 || width < 340 ? undefined : "Find new"} />;
}

/** How the people I follow are sorted here. Home has its own order. */
export function SortButton({ isMine, onArrange, onSort }: { isMine: boolean; onArrange: () => void; onSort: (isMine: boolean) => void }) {
  const anchor = useRef<ComponentRef<typeof View>>(null);
  const [isOpen, setIsOpen] = useState(false);
  return (
    <View collapsable={false} ref={anchor}>
      <Press
        accessibilityLabel={`Sort people, now ${isMine ? "in my order" : "automatic"}`}
        accessibilityRole="button"
        feedback="push"
        hitSlop={4}
        onPress={() => setIsOpen(true)}
        style={{ width: FOLLOWERS_LINE, height: FOLLOWERS_LINE, alignItems: "center", justifyContent: "center", borderRadius: FOLLOWERS_LINE / 2, backgroundColor: withAlpha(c.textPrimary, 0.09) }}
      >
        <Icon color={c.textPrimary} name="sort" size={16} weight="semibold" />
      </Press>
      {isOpen ? (
        <FloatingMenu
          anchor={anchor}
          choices={[{ id: "auto", label: "Automatic" }, { id: "mine", label: "My order" }, { icon: "drag", id: "arrange", label: "Arrange…" }]}
          currentId={isMine ? "mine" : "auto"}
          end
          onChoose={(id) => {
            setIsOpen(false);
            if (id === "arrange") onArrange();
            else onSort(id === "mine");
          }}
          onClose={() => setIsOpen(false)}
          wide={220}
        />
      ) : null}
    </View>
  );
}

/** One large board under the other, or two small ones beside each other. */
export function ViewButton({ isSmall, onChange }: { isSmall: boolean; onChange: (isSmall: boolean) => void }) {
  return (
    <Press
      accessibilityLabel={isSmall ? "Show large boards" : "Show small boards"}
      accessibilityRole="button"
      feedback="push"
      hitSlop={4}
      onPress={() => onChange(!isSmall)}
      style={{ width: FOLLOWERS_LINE, height: FOLLOWERS_LINE, alignItems: "center", justifyContent: "center", borderRadius: FOLLOWERS_LINE / 2, backgroundColor: withAlpha(c.textPrimary, 0.09) }}
    >
      <Swap id={isSmall ? "large" : "small"}>
        <Icon color={c.textPrimary} name={isSmall ? "viewLarge" : "viewSmall"} size={16} weight="semibold" />
      </Swap>
    </Press>
  );
}

/** After the last of those I follow. */
export function FindCard({ onPress, people }: { onPress: () => void; /** Some of who is there. */ people: Face[] }) {
  return (
    <Press
      accessibilityLabel="Find more people. See boards from everyone"
      accessibilityRole="button"
      onPress={onPress}
      style={[CARD, { minHeight: 76, flexDirection: "row", alignItems: "center", gap: 13, borderRadius: 24, paddingHorizontal: 18, paddingVertical: 14 }]}
    >
      {people.length > 0 ? <Faces on={CARD.backgroundColor} people={people} size={32} /> : <Icon color={c.textSecondary} name="people" size={24} />}
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text style={{ color: c.textPrimary, fontSize: 17, lineHeight: 22, fontWeight: "600", letterSpacing: -0.4 }}>Find more people</Text>
        <Text style={{ color: c.textSecondary, fontSize: 14, lineHeight: 19, letterSpacing: -0.1 }}>Everyone’s boards</Text>
      </View>
      <Icon color={c.textTertiary} name="chevron" size={14} />
    </Press>
  );
}
