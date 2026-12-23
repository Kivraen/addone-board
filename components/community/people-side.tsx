import { type Href, useRouter } from "expo-router";
import { Pressable, Text, View } from "react-native";

import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { personRoute } from "@/lib/community/links";
import type { BoardChoice } from "@/lib/community/types";
import { triggerNavigationHaptic } from "@/lib/haptics";

import { PersonRow } from "./community-ui";
import { ShowBoardQuestion } from "./show-board-card";

const SHOWN = 5;

interface SidePerson {
  avatarUrl: string | null;
  displayName: string;
  handle: string | null;
  userId: string;
}

function PeopleList({ list, people, title }: { list: "followers" | "following"; people: SidePerson[]; title: string }) {
  const router = useRouter();
  if (people.length === 0) return null;
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" }}>
        <Text accessibilityRole="header" style={{ color: theme.colors.textPrimary, fontSize: 17, fontWeight: "600", letterSpacing: -0.35 }}>
          {title} <Text style={{ color: theme.colors.textTertiary, fontWeight: "500" }}>{people.length}</Text>
        </Text>
        <Pressable
          accessibilityLabel={`All ${title.toLowerCase()}`}
          accessibilityRole="button"
          hitSlop={10}
          onPress={() => {
            triggerNavigationHaptic();
            router.push(`/community/people?list=${list}` as Href);
          }}
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          <Text style={{ color: theme.colors.textSecondary, fontSize: 15 }}>See all</Text>
        </Pressable>
      </View>
      <View>
        {people.slice(0, SHOWN).map((person) => (
          <PersonRow
            avatarUrl={person.avatarUrl}
            displayName={person.displayName}
            handle={person.handle}
            key={person.userId}
            onPress={person.handle ? () => router.push(personRoute(person.handle!) as Href) : undefined}
          />
        ))}
      </View>
    </View>
  );
}

/** Beside the boards on a computer: the open question about my own board, and who is who. */
export function PeopleSide({ choice, followers, following }: { choice: BoardChoice | null; followers: SidePerson[]; following: SidePerson[] }) {
  return (
    <View style={{ gap: 36 }}>
      {choice ? (
        <View style={{ padding: 22, borderRadius: 24, borderCurve: "continuous", backgroundColor: withAlpha(theme.colors.textPrimary, 0.05) }}>
          <ShowBoardQuestion choice={choice} />
        </View>
      ) : null}
      <PeopleList list="following" people={following} title="Following" />
      <PeopleList list="followers" people={followers} title="Followers" />
    </View>
  );
}
