import { type Href, useRouter } from "expo-router";
import { Pressable, Text, View } from "react-native";

import { theme } from "@/constants/theme";
import { personRoute } from "@/lib/community/links";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { SECTION_HEADING } from "@/lib/web-a11y";

import { PersonRow } from "./community-ui";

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
        <Text {...SECTION_HEADING} accessibilityRole="header" style={{ color: theme.colors.textPrimary, fontSize: 17, fontWeight: "600", letterSpacing: -0.35 }}>
          {title} <Text style={{ color: theme.colors.textTertiary, fontWeight: "500" }}>{people.length}</Text>
        </Text>
        <Pressable
          accessibilityLabel={`See all ${title.toLowerCase()}`}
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

/** Beside the boards on a computer: who is who. */
export function PeopleSide({ followers, following }: { followers: SidePerson[]; following: SidePerson[] }) {
  return (
    <View style={{ gap: 36 }}>
      <PeopleList list="followers" people={followers} title="Followers" />
      {/* Only beside Everyone, so it comes last: the rest stays in place when the tab changes. */}
      <PeopleList list="following" people={following} title="Following" />
    </View>
  );
}
