// Everyone I could follow, on its own page: People itself is for who I follow.

import { useState } from "react";
import { useWindowDimensions, View } from "react-native";

import { useCommunityMe } from "@/hooks/use-community";
import { isWideWebLayout } from "@/lib/web-layout";

import { CommunityClosedCard, CommunityScreen, ProblemCard } from "./community-ui";
import { EveryonePanel, SearchField } from "./everyone-panel";
import { EveryoneLoading } from "./people-loading";

export function FindPeopleScreen() {
  const wide = isWideWebLayout(useWindowDimensions().width);
  const [search, setSearch] = useState("");
  const { me, problem, refetch } = useCommunityMe();
  if (me && !me.available) {
    return (
      <CommunityScreen title="Find people">
        <CommunityClosedCard />
      </CommunityScreen>
    );
  }
  return (
    <CommunityScreen fill title="Find people">
      <View style={wide ? { maxWidth: 480 } : undefined}>
        <SearchField onChange={setSearch} value={search} />
      </View>
      {me ? <EveryonePanel search={search} /> : problem ? <ProblemCard onRetry={() => void refetch()} problem={problem} /> : <EveryoneLoading />}
    </CommunityScreen>
  );
}
