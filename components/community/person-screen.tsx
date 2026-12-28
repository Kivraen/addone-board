// One person: their boards, Follow, and a flash switch per followed board.
// Opened from a board, a list and person links.

import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { useState } from "react";
import { Text, useWindowDimensions, View } from "react-native";

import { BarButton } from "@/components/app/studio-controls";
import { theme } from "@/constants/theme";
import { useCommunityActions, useCommunityMe, useCommunityPerson, useFollowerBoards, useFollowing } from "@/hooks/use-community";
import { useFriends } from "@/hooks/use-friends";
import { personShareLink } from "@/lib/community/links";
import { openReportFor } from "@/lib/community/report-target";
import { BLOCK_COPY, classifyCommunityError, followFlashCopy, nameWithHandle } from "@/lib/community/rules";
import type { CommunityPerson } from "@/lib/community/types";
import { askFirst, showMenu, showToast } from "@/lib/dialog";
import { triggerNavigationHaptic, triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { webAppAddress } from "@/lib/web-app";
import { isWideWebLayout } from "@/lib/web-layout";

import { BoardRevealSettings } from "./board-reveal-settings";
import { CommunityBoardCard } from "./community-board-card";
import { Avatar, Body, Button, CommunityClosedCard, CommunityScreen, LoadingCard, ProblemCard, StateCard, SwitchRow } from "./community-ui";
import { FollowButton } from "./follow-button";

function param(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value[0] : value) ?? null;
}

export function CommunityPersonScreen() {
  const router = useRouter();
  const wide = isWideWebLayout(useWindowDimensions().width);
  const params = useLocalSearchParams<{ handle?: string | string[] }>();
  const handle = param(params.handle);
  const { me, isLoading: loadingMe } = useCommunityMe();
  const isClosed = me?.available === false;
  const { person: publicPerson, isLoading, notFound, problem, refetch } = useCommunityPerson(isClosed || loadingMe ? null : handle);
  const following = useFollowing(Boolean(me?.available));
  const followerBoards = useFollowerBoards(Boolean(me?.available));
  const { sharedBoards } = useFriends({ live: false });
  const actions = useCommunityActions();
  const [blocked, setBlocked] = useState<{ userId: string; name: string; handle: string | null } | null>(null);
  const [flashBusy, setFlashBusy] = useState<string | null>(null);

  // Whoever follows me shows me their boards, hidden ones too. A person with
  // only hidden boards has no public page, so theirs is made from those boards.
  const wanted = handle?.replace(/^@/, "").toLowerCase() ?? null;
  const shownToMe = followerBoards.boards.filter((board) => wanted !== null && board.handle?.toLowerCase() === wanted);
  const person: CommunityPerson | null =
    publicPerson ??
    (shownToMe[0]
      ? {
          userId: shownToMe[0].ownerUserId,
          handle: wanted!,
          displayName: shownToMe[0].displayName,
          avatarUrl: shownToMe[0].avatarUrl ?? null,
          hasPublicBoards: false,
          hasRequestBoards: false,
          publicBoards: [],
          relation: following.entries.some((entry) => entry.status === "following" && entry.ownerUserId === shownToMe[0].ownerUserId) ? "following" : "none",
        }
      : null);

  if (blocked) {
    return (
      <CommunityScreen title="">
        <StateCard
          actionLabel="Unblock"
          actionLoading={actions.unblock.isPending}
          body="You can’t see or follow each other now. They aren’t told."
          icon="block"
          onAction={() =>
            void actions.unblock
              .mutateAsync(blocked.userId)
              .then(() => {
                setBlocked(null);
                void refetch();
              })
              .catch((error) => showToast(`Still blocked. ${classifyCommunityError(error).title}`, "error"))
          }
          title={`You blocked ${blocked.name}`}
        />
        <Button
          label={`Report ${blocked.name}`}
          onPress={() => router.push(openReportFor({ userId: blocked.userId, displayName: blocked.name, handle: blocked.handle }) as Href)}
          tone="secondary"
        />
      </CommunityScreen>
    );
  }

  if (isClosed) {
    return (
      <CommunityScreen title="">
        <CommunityClosedCard />
      </CommunityScreen>
    );
  }
  if (loadingMe || isLoading || (notFound && followerBoards.isLoading)) {
    return (
      <CommunityScreen title="">
        <LoadingCard label="Loading…" />
      </CommunityScreen>
    );
  }
  if (problem && !person) {
    return (
      <CommunityScreen title="">
        <ProblemCard onRetry={() => void refetch()} problem={problem} />
      </CommunityScreen>
    );
  }
  if (!person) {
    return (
      <CommunityScreen title="">
        <StateCard body="This person isn’t here any more, or the link is old." icon="person" title="Not found" />
      </CommunityScreen>
    );
  }

  const { displayName, relation, userId } = person;
  const isMe = relation === "self";
  const followedBoards = following.entries.filter((entry) => entry.status === "following" && entry.ownerUserId === userId);
  const boards = [...person.publicBoards, ...shownToMe.filter((board) => !person.publicBoards.some((other) => other.boardId === board.boardId))];
  const flash = followFlashCopy(displayName);
  // Boards from a share code are in this list too, also when the person isn't followed here.
  const revealed = isMe ? [] : sharedBoards.filter((board) => board.ownerUserId === userId);
  // Followed boards without a picture yet have only the switch.
  const switchOnly = relation === "following" ? followedBoards.filter((entry) => !revealed.some((board) => board.boardId === entry.boardId)) : [];
  const flashCount = revealed.length + switchOnly.length;
  const flashTitle = (name?: string) => (flashCount > 1 && name ? `${flash.title}: ${name}` : flash.title);
  const flashLabel = (name?: string) => `Flash my board when ${displayName} completes${name ? `, ${name}` : ""}`;

  async function block() {
    if (!person || !(await askFirst({ title: `Block ${nameWithHandle(displayName, person.handle)}?`, body: BLOCK_COPY, confirm: "Block", destructive: true }))) return;
    try {
      await actions.block.mutateAsync(userId);
      triggerPrimaryActionSuccessHaptic();
      setBlocked({ userId, name: displayName, handle: person.handle });
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      showToast(classifyCommunityError(error).title, "error");
    }
  }

  async function toggleFlash(boardId: string, enabled: boolean) {
    setFlashBusy(boardId);
    try {
      await actions.setFollowFlash.mutateAsync({ boardId, enabled });
    } catch (error) {
      const failure = classifyCommunityError(error);
      // set_follow_flash allows 60 changes an hour.
      showToast(failure.kind === "rate_limited" ? "You changed this too often. Try again in an hour." : failure.title, "error");
    } finally {
      setFlashBusy(null);
    }
  }

  function openMenu() {
    triggerNavigationHaptic();
    showMenu(displayName, [
      {
        label: "Copy link",
        onPress: () => void Clipboard.setStringAsync(personShareLink(person!.handle, { origin: webAppAddress() })).then(() => showToast("Link copied")),
      },
      ...(isMe
        ? []
        : [
            { label: "Report", onPress: () => router.push(openReportFor({ userId, displayName, handle: person!.handle }) as Href) },
            { destructive: true, label: "Block", onPress: () => void block() },
          ]),
    ]);
  }

  const who = (
    <View style={{ gap: 20 }}>
      <View style={wide ? { gap: 20 } : { flexDirection: "row", alignItems: "center", gap: 16 }}>
        <Avatar name={displayName} size={wide ? 112 : 64} url={person.avatarUrl} />
        <View style={{ flex: wide ? undefined : 1, minWidth: 0, gap: 3 }}>
          <Text
            accessibilityRole="header"
            numberOfLines={2}
            selectable
            style={{ color: theme.colors.textPrimary, fontSize: 30, lineHeight: 35, fontWeight: "600", letterSpacing: -0.95 }}
          >
            {displayName}
          </Text>
          <Text numberOfLines={1} selectable style={{ color: theme.colors.textSecondary, fontSize: 17, lineHeight: 22, letterSpacing: -0.3 }}>
            {`@${person.handle}`}
          </Text>
        </View>
      </View>
      {isMe ? (
        <Button label="Change your name" onPress={() => router.push("/profile/edit" as Href)} tone="secondary" />
      ) : relation === "following" || person.hasPublicBoards || boards.length > 0 ? (
        <FollowButton
          boardCount={boards.filter((board) => !board.isFollowing).length}
          isFollowing={relation === "following"}
          name={displayName}
          userId={userId}
        />
      ) : null}
    </View>
  );
  const theirBoards = boards.length > 0 ? (
    <View style={{ gap: 56 }}>
      {boards.map((board) => (
        <CommunityBoardCard board={board} isFollowed={relation === "following"} key={board.boardId} onPersonPage />
      ))}
    </View>
  ) : relation !== "following" && !isMe ? (
    <StateCard body="They have no board that everyone can see." icon="grid" title="Nothing to see yet" />
  ) : null;
  const flashes =
    flashCount > 0 ? (
      <View style={{ gap: 24 }}>
        {revealed.map((board, index) => (
          <BoardRevealSettings board={board} body={index === 0 ? flash.body : undefined} key={board.id} label={flashLabel(board.habitName)} title={flashTitle(board.habitName)} />
        ))}
        {switchOnly.map((entry, index) => {
          const name = boards.find((board) => board.boardId === entry.boardId)?.habitName ?? undefined;
          return (
            <SwitchRow
              accessibilityLabel={flashLabel(name)}
              body={index === 0 && revealed.length === 0 ? flash.body : undefined}
              disabled={flashBusy === entry.boardId}
              key={entry.boardId ?? index}
              onChange={(value) => {
                if (entry.boardId) void toggleFlash(entry.boardId, value);
              }}
              title={flashTitle(name)}
              value={entry.flashEnabled}
            />
          );
        })}
        {boards.length === 0 ? <Body tone="quiet">Their board is under Following.</Body> : null}
      </View>
    ) : null;
  const menu = <BarButton icon="more" label={`More for ${displayName}`} onPress={openMenu} />;

  if (wide) {
    return (
      <CommunityScreen action={menu} fill title="">
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 72 }}>
          <View style={{ width: 300, gap: 32 }}>
            {who}
            {flashes}
          </View>
          <View style={{ flex: 1, minWidth: 0, alignItems: "center" }}>
            <View style={{ width: "100%", maxWidth: 680 }}>{theirBoards}</View>
          </View>
        </View>
      </CommunityScreen>
    );
  }

  return (
    <CommunityScreen action={menu} title="">
      {who}
      {theirBoards ? <View style={{ paddingTop: 12 }}>{theirBoards}</View> : null}
      {flashes ? <View style={{ paddingTop: 12 }}>{flashes}</View> : null}
    </CommunityScreen>
  );
}
