import { useLocalSearchParams } from "expo-router";

import { PeopleGate } from "@/components/community/people-gate";
import { CommunityPersonScreen } from "@/components/community/person-screen";

// A person link: addone://community/u/<handle> or <web>/community/u/<handle>[?board=<id>].
// Keyed by handle: opening another person's link can reuse this screen, and their page must not
// inherit the last person's messages or open prompts.
export default function CommunityPersonRoute() {
  const { handle } = useLocalSearchParams<{ handle?: string | string[] }>();
  const key = (Array.isArray(handle) ? handle[0] : handle) ?? "";
  return (
    <PeopleGate title="">
      <CommunityPersonScreen key={key.toLowerCase()} />
    </PeopleGate>
  );
}
