import { Pressable, Text, View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { followsYou } from "@/lib/community/rules";
import { HOLDS_A_NAME } from "@/lib/measure";

import { Avatar } from "./community-ui";

const FACES = 3;

/** On People: who started following me and isn't followed back. Nothing without one. */
export function NewFollowersLine({ onPress, people }: { onPress: () => void; people: { avatarUrl: string | null; displayName: string; userId: string }[] }) {
  if (people.length === 0) return null;
  const text = followsYou(people.map((person) => person.displayName));
  return (
    <Pressable
      {...HOLDS_A_NAME}
      accessibilityHint="Shows your followers"
      accessibilityLabel={text}
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 56,
        flexDirection: "row",
        alignItems: "center",
        gap: 11,
        borderRadius: 18,
        borderCurve: "continuous",
        paddingHorizontal: 14,
        paddingVertical: 10,
        backgroundColor: withAlpha(theme.colors.textPrimary, pressed ? 0.12 : 0.07),
      })}
    >
      <View style={{ flexDirection: "row" }}>
        {people.slice(0, FACES).map((person, index) => (
          <View key={person.userId} style={{ marginLeft: index ? -8 : 0, borderRadius: 18, padding: 2, backgroundColor: theme.colors.bgElevated, zIndex: FACES - index }}>
            <Avatar name={person.displayName} size={30} url={person.avatarUrl} />
          </View>
        ))}
      </View>
      <Text maxFontSizeMultiplier={1.6} style={{ flex: 1, color: theme.colors.textPrimary, fontSize: 15, lineHeight: 20, fontWeight: "500", letterSpacing: -0.2 }}>{text}</Text>
      <Icon color={theme.colors.textSecondary} name="chevron" size={14} />
    </Pressable>
  );
}
