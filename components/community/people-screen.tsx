// Who I follow and who follows me. A tap opens the person; the rest (remove,
// block, report) is in the row's menu.

import { type Href, useLocalSearchParams, useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { ActivityIndicator, Pressable, useWindowDimensions, View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useCommunityActions, useCommunityMe, useFollowerBoards, useFollowers, useFollowing } from "@/hooks/use-community";
import { personRoute } from "@/lib/community/links";
import { openReportFor } from "@/lib/community/report-target";
import { BLOCK_COPY, classifyCommunityError, nameWithHandle, onePerPerson, removeFollowerCopy } from "@/lib/community/rules";
import type { CommunityBoard } from "@/lib/community/types";
import { askFirst, showMenu, showSheet, showToast } from "@/lib/dialog";
import { triggerNavigationHaptic, triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { isWideWebLayout } from "@/lib/web-layout";

import { BOARD_GAP } from "./board-grid";
import { CommunityBoardCard } from "./community-board-card";
import { CommunityClosedCard, CommunityScreen, LoadingCard, PersonRow, ProblemCard, StateCard } from "./community-ui";
import { FollowButton } from "./follow-button";

type List = "following" | "followers";

export function CommunityPeopleScreen() {
  const router = useRouter();
  const wide = isWideWebLayout(useWindowDimensions().width);
  const params = useLocalSearchParams<{ list?: string }>();
  const list: List = params.list === "followers" ? "followers" : "following";
  const community = useCommunityMe();
  const { me } = community;
  const available = me?.available === true;
  const following = useFollowing(available);
  const followers = useFollowers(available);
  const followerBoards = useFollowerBoards(available && list === "followers");
  const { block, removeFollower } = useCommunityActions();
  const [busy, setBusy] = useState<string | null>(null);

  // The server's list also holds requests nobody has answered yet.
  const followed = useMemo(() => following.entries.filter((entry) => entry.status === "following"), [following.entries]);
  const followingIds = useMemo(() => new Set(followed.map((entry) => entry.ownerUserId)), [followed]);
  const people = useMemo(
    () =>
      list === "following"
        ? onePerPerson(followed.map((entry) => ({ ...entry, userId: entry.ownerUserId })))
        : onePerPerson(followers.followers.map((entry) => ({ ...entry, userId: entry.followerUserId }))),
    [followed, followers.followers, list],
  );
  const read = list === "following" ? following : followers;
  type Person = (typeof people)[number];

  async function run(userId: string, action: () => Promise<unknown>) {
    setBusy(userId);
    try {
      await action();
      triggerPrimaryActionSuccessHaptic();
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      showToast(classifyCommunityError(error).title, "error");
    } finally {
      setBusy(null);
    }
  }

  async function remove(person: Person) {
    if (await askFirst({ title: `Remove ${nameWithHandle(person.displayName, person.handle)}?`, body: removeFollowerCopy(followingIds.has(person.userId)), confirm: "Remove", destructive: true })) {
      await run(person.userId, () => removeFollower.mutateAsync(person.userId));
    }
  }

  async function blockPerson(person: Person) {
    if (await askFirst({ title: `Block ${nameWithHandle(person.displayName, person.handle)}?`, body: BLOCK_COPY, confirm: "Block", destructive: true })) {
      await run(person.userId, () => block.mutateAsync(person.userId));
    }
  }

  function openMenu(person: Person) {
    triggerNavigationHaptic();
    showMenu(person.displayName, [
      ...(list === "followers" ? [{ label: "Remove follower", onPress: () => void remove(person) }] : []),
      { label: "Report", onPress: () => router.push(openReportFor({ userId: person.userId, displayName: person.displayName, handle: person.handle }) as Href) },
      { destructive: true, label: "Block", onPress: () => void blockPerson(person) },
    ]);
  }

  /** Whoever follows me shows me their boards, hidden ones too. Their page has them; without a page they open here. */
  function opener(person: Person, boards: CommunityBoard[]) {
    if (person.handle && (list === "following" || boards.length > 0)) return () => router.push(personRoute(person.handle!) as Href);
    if (boards.length === 0) return undefined;
    return () =>
      showSheet(person.displayName, () => (
        <View style={{ gap: BOARD_GAP }}>
          {boards.map((board) => (
            <CommunityBoardCard board={board} key={board.boardId} />
          ))}
        </View>
      ));
  }

  if (me && !me.available) {
    return (
      <CommunityScreen title="People">
        <CommunityClosedCard />
      </CommunityScreen>
    );
  }

  return (
    <CommunityScreen fill title={list === "following" ? "Following" : "Followers"}>
      {community.isLoading || read.isLoading ? (
        <LoadingCard label="Loading…" />
      ) : !me && community.problem ? (
        <ProblemCard onRetry={() => void community.refetch()} problem={community.problem} />
      ) : read.problem ? (
        <ProblemCard onRetry={() => void read.refetch()} problem={read.problem} />
      ) : people.length === 0 ? (
        list === "following" ? (
          <StateCard actionLabel="See everyone" icon="people" onAction={() => router.navigate("/friends?tab=everyone" as Href)} title="You don’t follow anyone yet" />
        ) : (
          <StateCard icon="people" title="Nobody follows you yet" />
        )
      ) : (
        <View style={wide ? { flexDirection: "row", flexWrap: "wrap", columnGap: 72, rowGap: 8 } : { gap: 4 }}>
          {people.map((person) => {
            const boards = list === "followers" ? followerBoards.boards.filter((board) => board.ownerUserId === person.userId) : [];
            const isFollowing = followingIds.has(person.userId);
            const habit = boards.map((board) => board.habitName).filter(Boolean).join(", ");
            return (
              // The buttons sit beside the row's own press area: inside it, VoiceOver could not reach them.
              <View key={person.userId} style={[{ flexDirection: "row", alignItems: "center" }, wide && { flexBasis: 420, flexGrow: 1, maxWidth: 640 }]}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <PersonRow
                    avatarUrl={person.avatarUrl}
                    displayName={person.displayName}
                    handle={person.handle}
                    onPress={opener(person, boards)}
                    subtitle={list === "followers" && !followerBoards.isLoading ? habit || (followerBoards.failed ? "Couldn’t load their board" : "No board to see") : null}
                    trailing={<View />}
                  />
                </View>
                {isFollowing || boards.length > 0 ? (
                  <FollowButton boardCount={boards.length} compact isFollowing={isFollowing} name={person.displayName} userId={person.userId} />
                ) : null}
                <Pressable
                  accessibilityLabel={`More for ${person.displayName}`}
                  accessibilityRole="button"
                  disabled={busy !== null}
                  onPress={() => openMenu(person)}
                  style={({ pressed }) => ({ alignItems: "center", justifyContent: "center", width: 44, height: 44, marginRight: -12, opacity: pressed ? 0.5 : 1 })}
                >
                  {busy === person.userId ? <ActivityIndicator color={theme.colors.textSecondary} size="small" /> : <Icon color={theme.colors.textSecondary} name="more" size={18} />}
                </Pressable>
              </View>
            );
          })}
        </View>
      )}
    </CommunityScreen>
  );
}
