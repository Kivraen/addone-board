// The two ways on from People: to my followers, and to people I could follow.

import { Text, View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";

import { Avatar } from "./community-ui";
import { CARD } from "./people-cards";

interface Face {
  avatarUrl: string | null;
  displayName: string;
}

const FACES = 3;
const c = theme.colors;

/** A few faces, one lying over the next. `on`: the color behind them, which cuts each one out. */
function Faces({ on, people, size }: { on: string; people: Face[]; size: number }) {
  return (
    <View style={{ flexDirection: "row" }}>
      {people.slice(0, FACES).map((person, index) => (
        <View key={index} style={{ marginLeft: index ? -size * 0.36 : 0, borderRadius: size, padding: 2, backgroundColor: on }}>
          {/* Solid under the initials, or the face below shows through. */}
          <View style={{ borderRadius: size, backgroundColor: c.bgElevated }}>
            <Avatar name={person.displayName} size={size} url={person.avatarUrl} />
          </View>
        </View>
      ))}
    </View>
  );
}

/** Under the title: how many follow me, and brighter with who is new. */
export function FollowersLine({ newCount, onPress, people }: { newCount: number; onPress: () => void; /** The newest first. */ people: Face[] }) {
  const text = newCount > 0 ? `${newCount} new ${newCount === 1 ? "follower" : "followers"}` : `${people.length} ${people.length === 1 ? "follower" : "followers"}`;
  return (
    <Press
      accessibilityHint="Shows your followers"
      accessibilityLabel={newCount > 0 ? `${people.length} ${people.length === 1 ? "follower" : "followers"}, ${newCount} new` : text}
      accessibilityRole="button"
      hitSlop={{ bottom: 6, right: 12, top: 6 }}
      onPress={onPress}
      style={{ alignSelf: "flex-start", minHeight: FOLLOWERS_LINE, flexDirection: "row", alignItems: "center", gap: 8, marginLeft: -2 }}
    >
      <Faces on={c.bgBase} people={newCount > 0 ? people.slice(0, newCount) : people} size={26} />
      <Text maxFontSizeMultiplier={1.6} style={{ color: newCount > 0 ? c.textPrimary : c.textSecondary, fontSize: 15, lineHeight: 20, fontWeight: "500", letterSpacing: -0.2 }}>{text}</Text>
      <Icon color={c.textTertiary} name="chevron" size={12} />
    </Press>
  );
}
export const FOLLOWERS_LINE = 32;

/** On the title's line. */
export function FindButton({ onPress }: { onPress: () => void }) {
  return (
    <Press
      accessibilityLabel="Find people"
      accessibilityRole="button"
      feedback="push"
      hitSlop={6}
      onPress={onPress}
      style={{ minHeight: 40, flexDirection: "row", alignItems: "center", gap: 7, borderRadius: 20, paddingHorizontal: 15, backgroundColor: withAlpha(c.textPrimary, 0.1) }}
    >
      <Icon color={c.textPrimary} name="search" size={16} />
      <Text maxFontSizeMultiplier={1.4} style={{ color: c.textPrimary, fontSize: 15, lineHeight: 20, fontWeight: "600", letterSpacing: -0.2 }}>Find people</Text>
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
