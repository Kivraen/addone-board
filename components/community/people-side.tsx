import { type Href, useRouter } from "expo-router";
import { Text, View } from "react-native";

import { Press } from "@/components/ui/press";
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

/** Beside the boards on a computer: who follows me. */
export function PeopleSide({ followers: people }: { followers: SidePerson[] }) {
  const router = useRouter();
  if (people.length === 0) return null;
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" }}>
        <Text {...SECTION_HEADING} accessibilityRole="header" style={{ color: theme.colors.textPrimary, fontSize: 17, fontWeight: "600", letterSpacing: -0.35 }}>
          Followers <Text style={{ color: theme.colors.textTertiary, fontWeight: "500" }}>{people.length}</Text>
        </Text>
        <Press
          accessibilityLabel="See all followers"
          accessibilityRole="button"
          hitSlop={10}
          onPress={() => {
            triggerNavigationHaptic();
            router.push("/community/people" as Href);
          }}
        >
          <Text style={{ color: theme.colors.textSecondary, fontSize: 15 }}>See all</Text>
        </Press>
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
