// Who I follow and who follows me. A row opens to Block and Report, and for
// a follower to Remove and their boards: whoever follows me shows me theirs, hidden ones too.

import { Ionicons } from "@expo/vector-icons";
import { type Href, useLocalSearchParams, useRouter } from "expo-router";
import { Fragment, useMemo, useState } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";

import { theme } from "@/constants/theme";
import { useCommunityActions, useCommunityMe, useFollowerBoards, useFollowers, useFollowing } from "@/hooks/use-community";
import { openReportFor } from "@/lib/community/report-target";
import { classifyCommunityError, onePerPerson, removeFollowerCopy } from "@/lib/community/rules";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";

import { CommunityBoardCard } from "./community-board-card";
import {
  Button,
  CommunityClosedCard,
  CommunityScreen,
  Divider,
  ListCard,
  LoadingCard,
  Notice,
  PersonRow,
  ProblemCard,
  Segmented,
  StateCard,
} from "./community-ui";
import { askFirst, FollowButton } from "./follow-button";

type List = "following" | "followers";

export function CommunityPeopleScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ list?: string }>();
  const [list, setList] = useState<List>(params.list === "followers" ? "followers" : "following");
  const { width } = useWindowDimensions();
  const { me } = useCommunityMe();
  const available = me?.available === true;
  const following = useFollowing(available);
  const followers = useFollowers(available);
  const followerBoards = useFollowerBoards(available && list === "followers");
  const { block, removeFollower } = useCommunityActions();
  const [open, setOpen] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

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

  async function run(action: () => Promise<unknown>) {
    setProblem(null);
    try {
      await action();
      triggerPrimaryActionSuccessHaptic();
      setOpen(null);
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      setProblem(classifyCommunityError(error).title);
    }
  }

  if (me && !me.available) {
    return (
      <CommunityScreen title="People">
        <CommunityClosedCard />
      </CommunityScreen>
    );
  }

  return (
    <CommunityScreen title="People">
      <Segmented
        onChange={(next) => {
          setList(next);
          setOpen(null);
        }}
        options={[
          { value: "following", label: "Following" },
          { value: "followers", label: "Followers" },
        ]}
        value={list}
      />
      {problem ? <Notice text={problem} tone="error" /> : null}
      {read.isLoading ? (
        <LoadingCard label="Loading…" />
      ) : read.problem ? (
        <ProblemCard onRetry={() => void read.refetch()} problem={read.problem} />
      ) : people.length === 0 ? (
        <StateCard icon="people-outline" title={list === "following" ? "You don’t follow anyone yet" : "Nobody follows you yet"} />
      ) : (
        <ListCard>
          {people.map((person, index) => {
            const boards = list === "followers" ? followerBoards.boards.filter((board) => board.ownerUserId === person.userId) : [];
            const isFollowing = followingIds.has(person.userId);
            const isOpen = open === person.userId;
            const habit = boards.map((board) => board.habitName).filter(Boolean).join(", ");
            return (
              <Fragment key={person.userId}>
                {index > 0 ? <Divider /> : null}
                {/* The button sits beside the row's own press area: inside it, VoiceOver could not reach it. */}
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <Pressable
                    accessibilityLabel={`${person.displayName}, ${isOpen ? "close" : "open"}`}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: isOpen }}
                    onPress={() => setOpen(isOpen ? null : person.userId)}
                    style={{ flex: 1, minWidth: 0 }}
                  >
                    <PersonRow
                      avatarUrl={person.avatarUrl}
                      displayName={person.displayName}
                      handle={null}
                      subtitle={list === "followers" && !followerBoards.isLoading ? habit || (followerBoards.failed ? "Couldn’t load their board" : "No board to see") : null}
                    />
                  </Pressable>
                  {isFollowing || boards.length > 0 ? (
                    <FollowButton boardCount={boards.length} compact isFollowing={isFollowing} name={person.displayName} userId={person.userId} />
                  ) : null}
                  <Pressable accessible={false} focusable={false} hitSlop={10} onPress={() => setOpen(isOpen ? null : person.userId)} tabIndex={-1}>
                    <Ionicons color={theme.colors.textTertiary} name={isOpen ? "chevron-up" : "chevron-down"} size={18} />
                  </Pressable>
                </View>
                {isOpen ? (
                  <View style={{ gap: 12, paddingBottom: 14, paddingTop: 4 }}>
                    {boards.map((board) => (
                      // The grid needs nearly the full width on a phone, so the card goes past the row's padding.
                      <View key={board.boardId} style={{ marginHorizontal: -12 }}>
                        <CommunityBoardCard board={board} onlyHabit width={Math.min(width - 50, 500)} />
                      </View>
                    ))}
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      {list === "followers" ? (
                        <Button
                          compact
                          label="Remove"
                          onPress={() =>
                            void askFirst({ title: `Remove ${person.displayName}?`, body: removeFollowerCopy(isFollowing), confirm: "Remove", destructive: true }).then(
                              (yes) => (yes ? run(() => removeFollower.mutateAsync(person.userId)) : undefined),
                            )
                          }
                          tone="secondary"
                        />
                      ) : null}
                      <Button
                        compact
                        label="Block"
                        onPress={() =>
                          void askFirst({
                            title: `Block ${person.displayName}?`,
                            body: "You stop seeing and following each other. They aren’t told.",
                            confirm: "Block",
                            destructive: true,
                          }).then((yes) => (yes ? run(() => block.mutateAsync(person.userId)) : undefined))
                        }
                        tone="destructive"
                      />
                      <Button
                        compact
                        label="Report"
                        onPress={() =>
                          router.push(openReportFor({ userId: person.userId, displayName: person.displayName, handle: person.handle }) as Href)
                        }
                        tone="destructive"
                      />
                    </View>
                  </View>
                ) : null}
              </Fragment>
            );
          })}
        </ListCard>
      )}
    </CommunityScreen>
  );
}
