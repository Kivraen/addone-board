// Who follows me. A tap opens the person; the rest (remove, block, report) is
// in the row's menu.

import { type Href, useRouter } from "expo-router";
import { useMemo } from "react";
import { ActivityIndicator, Text, useWindowDimensions, View } from "react-native";

import { FoldList } from "@/components/ui/fold";
import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { Said } from "@/components/ui/said";
import { theme } from "@/constants/theme";
import { useCommunityMe, useFollowerBoards, useFollowers, useFollowing } from "@/hooks/use-community";
import { useDevices } from "@/hooks/use-devices";
import { useFriends } from "@/hooks/use-friends";
import { personRoute } from "@/lib/community/links";
import { followsOnly, onePerPerson } from "@/lib/community/rules";
import { byHabit } from "@/lib/community/today";
import type { CommunityBoard } from "@/lib/community/types";
import { showSheet } from "@/lib/dialog";
import { isWideWebLayout } from "@/lib/web-layout";

import { BOARD_GAP } from "./board-grid";
import { CommunityBoardCard } from "./community-board-card";
import { CommunityClosedCard, CommunityScreen, LoadingCard, PersonRow, ProblemCard, StateCard } from "./community-ui";
import { asFollowable, FollowButton, followPlace } from "./follow-button";
import { followable } from "./followed-board-card";
import { followerPlace, useFollowerActions } from "./follower-actions";
import { useStacked } from "./people-cards";

export function CommunityPeopleScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const wide = isWideWebLayout(width);
  const stacked = useStacked();
  const community = useCommunityMe();
  const { me } = community;
  const available = me?.available === true;
  const following = useFollowing(available);
  const followers = useFollowers(available);
  const followerBoards = useFollowerBoards(available);
  const { busy, openMenu } = useFollowerActions();
  const { sharedBoards } = useFriends({ live: false });
  // My boards by name, to say who follows only some of them.
  const { devices } = useDevices();
  const myBoards = devices.map((device) => ({ boardId: device.boardId, habit: device.name }));

  // The server's list also holds requests nobody has answered yet.
  const followed = useMemo(() => following.entries.filter((entry) => entry.status === "following"), [following.entries]);
  const followingIds = useMemo(() => new Set(followed.map((entry) => entry.ownerUserId)), [followed]);
  const people = useMemo(() => {
    const all = onePerPerson(followers.followers.map((entry) => ({ ...entry, userId: entry.followerUserId })));
    // Those with nothing to follow come last.
    const last = (userId: string) => (followingIds.has(userId) || followerBoards.boards.some((board) => board.ownerUserId === userId) ? 0 : 1);
    return [...all].sort((a, b) => last(a.userId) - last(b.userId));
  }, [followerBoards.boards, followers.followers, followingIds]);
  type Person = (typeof people)[number];

  /** Whoever follows me shows me their boards, hidden ones too. Their page has them; without a page they open here. */
  function opener(person: Person, boards: CommunityBoard[]) {
    if (person.handle && boards.length > 0) return () => router.push(personRoute(person.handle!) as Href);
    if (boards.length === 0) return undefined;
    return () =>
      showSheet(person.displayName, () => (
        <View style={{ gap: BOARD_GAP }}>
          {boards.map((board) => (
            <CommunityBoardCard boards={[board]} first={board} key={board.boardId} />
          ))}
        </View>
      ));
  }

  if (me && !me.available) {
    return (
      <CommunityScreen title="Followers">
        <CommunityClosedCard />
      </CommunityScreen>
    );
  }

  const renderRow = (person: Person) => {
    const boards = byHabit(followerBoards.boards.filter((board) => board.ownerUserId === person.userId), (board) => board.habitName);
    const isFollowing = followingIds.has(person.userId);
    const habits = boards.map((board) => board.habitName).filter(Boolean).join(", ");
    const failed = followerBoards.failed;
    const canFollow = isFollowing || boards.length > 0;
    // Said where the button would be, so that its absence explains itself.
    const none = failed ? "Couldn’t load their board" : canFollow ? "No board right now" : null;
    const only = person.onlyThese ? followsOnly(myBoards, followers.followers.filter((entry) => entry.followerUserId === person.userId).map((entry) => entry.boardId)) : null;
    const action = canFollow ? (
      <FollowButton
        handle={person.handle}
        isFollowing={isFollowing}
        known={() => [...boards.map(asFollowable), ...sharedBoards.filter((board) => board.ownerUserId === person.userId).flatMap(followable)]}
        name={person.displayName}
        userId={person.userId}
      />
    ) : failed ? null : (
      <Text maxFontSizeMultiplier={1.6} numberOfLines={2} style={[{ color: theme.colors.textTertiary, fontSize: 13 }, stacked ? null : { maxWidth: width < 360 ? 64 : "40%", textAlign: "right" }]}>
        No board to see
      </Text>
    );
    const row = (
      // The buttons sit beside the row's own press area: inside it, VoiceOver could not reach them.
      <View key={person.userId} style={[{ flexDirection: "row", alignItems: "center" }, wide && { flexBasis: 420, flexGrow: 1, maxWidth: 640 }]}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <PersonRow
            avatarUrl={person.avatarUrl}
            displayName={person.displayName}
            handle={person.handle}
            onPress={opener(person, boards)}
            subtitle={only ?? (habits || none)}
            trailing={<View />}
          />
          <Said of={[followPlace(person.userId), followerPlace(person.userId)]} />
        </View>
        {stacked ? null : action}
        <Press
          accessibilityLabel={`More for ${person.displayName}`}
          accessibilityRole="button"
          disabled={busy !== null}
          onPress={() => openMenu(person, { isFollower: true, isFollowing })}
          style={{ alignItems: "center", justifyContent: "center", width: 44, height: 44, marginRight: -12 }}
        >
          {busy === person.userId ? <ActivityIndicator color={theme.colors.textSecondary} size="small" /> : <Icon color={theme.colors.textSecondary} name="more" size={18} />}
        </Press>
      </View>
    );
    if (!stacked || !action) return row;
    return (
      <View key={person.userId} style={wide && { flexBasis: 420, flexGrow: 1, maxWidth: 640 }}>
        {row}
        <View style={{ flexDirection: "row", paddingBottom: 12 }}>{action}</View>
      </View>
    );
  };

  return (
    <CommunityScreen fill title="Followers">
      <>
        {community.isLoading || followers.isLoading || followerBoards.isLoading ? (
          <LoadingCard label="Loading…" />
        ) : !me && community.problem ? (
          <ProblemCard onRetry={() => void community.refetch()} problem={community.problem} />
        ) : followers.problem ? (
          <ProblemCard onRetry={() => void followers.refetch()} problem={followers.problem} />
        ) : people.length === 0 ? (
          <StateCard icon="people" title="Nobody follows you yet" />
        ) : (
          wide ? (
            <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 72, rowGap: 8 }}>{people.map(renderRow)}</View>
          ) : (
            <FoldList gap={4} items={people} keyOf={(person) => person.userId} render={renderRow} />
          )
        )}
      </>
    </CommunityScreen>
  );
}
