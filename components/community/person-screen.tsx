// One person: their boards, Follow, and a flash switch per followed board.
// Opened from a board, a list and person links.

import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { useState } from "react";
import { Text, useWindowDimensions, View } from "react-native";

import { CheerStage } from "@/components/cheers/cheer-flight";
import { Fold } from "@/components/ui/fold";
import { Said } from "@/components/ui/said";
import { Swap } from "@/components/ui/swap";
import { theme } from "@/constants/theme";
import { useBoardsShownToMe, useCommunityActions, useCommunityMe, useCommunityPerson, useFollowers, useFollowing } from "@/hooks/use-community";
import { useCheers } from "@/hooks/use-cheers";
import { useNudges } from "@/hooks/use-nudges";
import { showsNudge } from "@/lib/nudges";
import { useDevices } from "@/hooks/use-devices";
import { useFriends } from "@/hooks/use-friends";
import { personShareLink } from "@/lib/community/links";
import { openReportFor } from "@/lib/community/report-target";
import { followsFront } from "@/lib/community/follow-choice";
import { BLOCK_COPY, classifyCommunityError, followFlashCopy, followsOnly, nameWithHandle } from "@/lib/community/rules";
import { byHabit, withMoreBoards } from "@/lib/community/today";
import type { CommunityPerson } from "@/lib/community/types";
import type { PageBarAction } from "@/components/layout/page-bar";
import { askFirst, type MenuItem } from "@/lib/dialog";
import { hush, say, sayProblem } from "@/lib/said";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { webAppAddress } from "@/lib/web-app";
import { isWideWebLayout } from "@/lib/web-layout";

import { BoardRevealSettings } from "./board-reveal-settings";
import { useStacked } from "./people-cards";
import { PersonBoards, PersonCheer } from "./community-board-card";
import { Avatar, Body, Button, CommunityClosedCard, CommunityScreen, Notice, ProblemCard, StateCard, SwitchRow } from "./community-ui";
import { asFollowable, FollowButton, followPlace } from "./follow-button";
import { FollowedActions } from "./followed-actions";
import { followable } from "./followed-board-card";
import { followerPlace, useFollowerActions } from "./follower-actions";
import { OnHomeSwitch } from "./on-home-switch";

function param(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value[0] : value) ?? null;
}

export function CommunityPersonScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const wide = isWideWebLayout(width);
  // A button stands beside the name.
  const narrow = width < 360;
  const stacked = useStacked();
  const nameSize = narrow ? 22 : 26;
  const params = useLocalSearchParams<{ board?: string | string[]; handle?: string | string[] }>();
  const handle = param(params.handle);
  const { me, isLoading: loadingMe } = useCommunityMe();
  const isClosed = me?.available === false;
  const { isFromCard, person: publicPerson, isLoading, problem, refetch } = useCommunityPerson(isClosed || loadingMe ? null : handle);
  const following = useFollowing(Boolean(me?.available));
  const seen = useBoardsShownToMe(Boolean(me?.available));
  const { followers } = useFollowers(Boolean(me?.available), { poll: false });
  const { sharedBoards } = useFriends({ live: false });
  const { nudges } = useNudges();
  const { cheers } = useCheers();
  const { devices } = useDevices();
  const { remove: removeFollower } = useFollowerActions();
  const actions = useCommunityActions();
  // `isDone` false: on its way.
  const [blocked, setBlocked] = useState<{ handle: string | null; isDone: boolean; name: string; userId: string } | null>(null);
  const [front, setFront] = useState(() => param(params.board));
  const [flashBusy, setFlashBusy] = useState<string | null>(null);

  // Whoever follows me shows me their boards, hidden ones too, and a board I
  // follow stays with me when it is hidden later. A person with only hidden
  // boards has no public page, so theirs is made from these.
  const wanted = handle?.replace(/^@/, "").toLowerCase() ?? null;
  const shownToMe = seen.boards.filter((board) => wanted !== null && board.handle?.toLowerCase() === wanted);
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

  if (blocked && (blocked.isDone || !person)) {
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
              .catch((error) => sayProblem("unblock", `Still blocked. ${classifyCommunityError(error).title}`))
          }
          title={`You blocked ${blocked.name}`}
        />
        <Said center gap={theme.layout.groupGap} of="unblock" />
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
  if (loadingMe || isLoading || (person ? seen.isLoading : seen.isReading)) {
    return (
      <CommunityScreen loading="Loading…" title="">
        {null}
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
        {seen.failed ? (
          <StateCard actionLabel="Try again" icon="alert" onAction={() => void seen.refetch()} title="This page couldn’t load" />
        ) : (
          <StateCard body="This person isn’t here any more, or the link is old." icon="person" title="Not found" />
        )}
      </CommunityScreen>
    );
  }

  const { displayName, userId } = person;
  const isMe = person.relation === "self";
  const followsMe = followers.filter((entry) => entry.followerUserId === userId);
  const followedBoards = following.entries.filter((entry) => entry.status === "following" && entry.ownerUserId === userId);
  // The list says it first, and the page may have been read before.
  const isFollowing = following.isLoaded ? followedBoards.length > 0 : person.relation === "following";
  const read = withMoreBoards(person.publicBoards, shownToMe).map((board) => ({ ...board, isFollowing: followedBoards.some((entry) => entry.boardId === board.boardId) }));
  const boards = byHabit(read, (board) => board.habitName);
  // The one opened from, then the one picked here. It can go away: then the first one the server names.
  const placeOf = (boardId: string | null | undefined) => boards.findIndex((board) => board.boardId === boardId);
  const index = Math.max(0, placeOf(front) < 0 ? placeOf(read[0]?.boardId) : placeOf(front));
  // With more boards, a switch for the one in front only.
  const isInFront = (boardId: string | null) => boards.length < 2 || boardId === boards[index].boardId || !boards.some((board) => board.boardId === boardId);
  const flash = followFlashCopy(displayName);
  // Boards from a share code are in this list too, also when the person isn't followed here.
  const revealed = isMe ? [] : sharedBoards.filter((board) => board.ownerUserId === userId && isInFront(board.boardId ?? null));
  // Followed boards without a picture yet have only the switch.
  const switchOnly = isFollowing ? followedBoards.filter((entry) => isInFront(entry.boardId) && !revealed.some((board) => board.boardId === entry.boardId)) : [];
  const flashCount = revealed.length + switchOnly.length;
  const flashTitle = (name?: string) => ((flashCount > 1 || boards.length > 1) && name ? `${flash.title} ${name}` : flash.title);
  const flashLabel = (name?: string) => `Flash my board when ${displayName} completes${name ? `, ${name}` : ""}`;

  async function block() {
    if (!person || !(await askFirst({ title: `Block ${nameWithHandle(displayName, person.handle)}?`, body: BLOCK_COPY, confirm: "Block", destructive: true }))) return;
    setBlocked({ handle: person.handle, isDone: false, name: displayName, userId });
    try {
      // Before their boards leave my lists: otherwise the page would offer Follow for a moment.
      const onBlocked = () => {
        triggerPrimaryActionSuccessHaptic();
        setBlocked((current) => current && { ...current, isDone: true });
      };
      await actions.block.mutateAsync({ onBlocked, userId });
    } catch (error) {
      setBlocked(null);
      triggerPrimaryActionFailureHaptic();
      sayProblem("person", classifyCommunityError(error).title);
    }
  }

  async function toggleFlash(boardId: string, enabled: boolean) {
    hush(`flash ${boardId}`);
    setFlashBusy(boardId);
    try {
      await actions.setFollowFlash.mutateAsync({ boardId, enabled });
    } catch (error) {
      const failure = classifyCommunityError(error);
      // set_follow_flash allows 60 changes an hour.
      sayProblem(`flash ${boardId}`, failure.kind === "rate_limited" ? "You changed this too often. Try again in an hour." : failure.title);
    } finally {
      setFlashBusy(null);
    }
  }

  const items: MenuItem[] = [
    {
      label: "Copy link",
      onPress: () => void Clipboard.setStringAsync(personShareLink(person.handle, { origin: webAppAddress() })).then(() => say("person", "Link copied")),
    },
    ...(isMe
      ? []
      : [
          ...(followsMe.length > 0 ? [{ label: "Remove follower", onPress: () => void removeFollower({ displayName, handle: person.handle, userId }, isFollowing) }] : []),
          { label: "Report", onPress: () => router.push(openReportFor({ userId, displayName, handle: person.handle }) as Href) },
          { destructive: true, label: "Block", onPress: () => void block() },
        ]),
  ];

  // Both are for the board in front, and stand where a card has them.
  const cheer = !isMe && (cheers.available || showsNudge(nudges, boards[index]?.boardId)) && boards[index]?.isFollowing ? <PersonCheer board={boards[index]} /> : null;
  const frontId = boards[index]?.boardId ?? null;
  const known = () => [...boards.map(asFollowable), ...sharedBoards.filter((board) => board.ownerUserId === userId).flatMap(followable)];
  const followsThis = followsFront(frontId, { followed: followedBoards.flatMap((entry) => entry.boardId ?? []), isFollowing });
  // Followed already, there is nothing to press here: the way out is at the end of the page.
  const follow =
    !isMe && !followsThis && (isFollowing || person.hasPublicBoards || boards.length > 0) ? (
      <FollowButton
        front={frontId}
        handle={person.handle}
        isFollowing={isFollowing}
        known={known}
        name={displayName}
        showsFlashes
        userId={userId}
      />
    ) : null;
  const followed = isFollowing ? (
    <FollowedActions
      board={revealed.find((board) => board.boardId === frontId) ?? (frontId === null ? revealed[0] : null) ?? null}
      front={frontId}
      handle={person.handle}
      hasMore={boards.length > 1}
      known={known}
      name={displayName}
      userId={userId}
    />
  ) : null;
  const names = (
    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
      <Text
        accessibilityRole="header"
        numberOfLines={2}
        selectable
        style={{ color: theme.colors.textPrimary, fontSize: nameSize, lineHeight: Math.round(nameSize * 1.17), fontWeight: "600", letterSpacing: nameSize * -0.032 }}
      >
        {displayName}
      </Text>
      <Text numberOfLines={1} selectable style={{ color: theme.colors.textSecondary, fontSize: 16, lineHeight: 21, letterSpacing: -0.25 }}>
        {`@${person.handle}`}
      </Text>
      {followsMe.length > 0 ? <Text style={{ color: theme.colors.textTertiary, fontSize: 15, lineHeight: 20, letterSpacing: -0.2 }}>{followsOnly(devices.map((device) => ({ boardId: device.boardId, habit: device.name })), followsMe.map((entry) => entry.boardId)) ?? "Follows you"}</Text> : null}
      <Said gap={3} of={["person", followPlace(userId), followerPlace(userId)]} />
    </View>
  );
  // As wide with either button: the name doesn't wrap again with a swipe to another board.
  const buttons = (
    <View style={stacked ? { flexDirection: "row" } : { minWidth: isMe ? 0 : 88, alignItems: "flex-end" }}>
      <Swap end={!stacked} id={follow ? "follow" : cheer ? "cheer" : "none"}>{follow ?? cheer}</Swap>
    </View>
  );
  const who = (
    <View style={{ gap: 20 }}>
      {wide ? <Avatar name={displayName} size={112} url={person.avatarUrl} /> : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: narrow ? 12 : 14 }}>
        {wide ? null : <Avatar name={displayName} size={narrow ? 52 : 60} url={person.avatarUrl} />}
        {names}
        {stacked ? null : buttons}
      </View>
      {stacked && !isMe && (cheer || follow) ? buttons : null}
    </View>
  );
  // Only the public page tells which ones everyone sees. When it couldn't be read, nothing is said.
  const isHidden = (boardId: string) => !isMe && !problem && !isFromCard && !person.publicBoards.some((board) => board.boardId === boardId);
  const theirBoards = boards.length > 0 ? (
    <PersonBoards boards={boards} index={index} isHidden={isHidden(boards[index].boardId)} onIndex={(next) => setFront(boards[next].boardId)} />
  ) : isMe && !problem && !isFromCard ? (
    <StateCard body="Everyone can find your name and photo. Each board’s settings say who sees it." icon="grid" title="None of your boards is shown to everyone" />
  ) : !isFollowing && !isMe ? (
    <StateCard body="They have no board that everyone can see." icon="grid" title="Nothing to see yet" />
  ) : null;
  const settings =
    isFollowing || flashCount > 0 ? (
      <View style={{ gap: theme.layout.groupGap }}>
        {isFollowing ? <OnHomeSwitch userId={userId} /> : null}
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
              said={`flash ${entry.boardId}`}
              value={entry.flashEnabled}
            />
          );
        })}
        {boards.length === 0 ? <Body tone="quiet">Their board is on People.</Body> : null}
      </View>
    ) : null;
  const missing = seen.failed && !isMe ? <Notice text="Some boards couldn’t load. They may have more than you see here." tone="info" /> : null;
  const menu: PageBarAction = { items, label: `More for ${displayName}`, title: displayName, type: "menu" };
  // The name goes into the bar once it has scrolled away.
  const nameEnd = 16 + Math.round(nameSize * 1.17);

  if (wide) {
    return (
      <CommunityScreen action={menu} fill headingEnd={nameEnd} title={displayName}>
        <CheerStage style={{ flexDirection: "row", alignItems: "flex-start", gap: 72 }}>
          <View style={{ width: 300, gap: 32 }}>
            {who}
            {missing}
            <Fold gap={32}>{settings}</Fold>
            <Fold gap={32}>{followed}</Fold>
          </View>
          <View style={{ flex: 1, minWidth: 0, alignItems: "center" }}>
            <View style={{ width: "100%", maxWidth: 680 }}>{theirBoards}</View>
          </View>
        </CheerStage>
      </CommunityScreen>
    );
  }

  return (
    <CommunityScreen action={menu} headingEnd={nameEnd} title={displayName}>
      <CheerStage style={{ gap: 24 }}>
        {who}
        {missing}
        {theirBoards ? <View style={{ paddingTop: theme.layout.groupGap - 24 }}>{theirBoards}</View> : null}
      </CheerStage>
      <Fold gap={theme.layout.groupGap}>{settings}</Fold>
      <Fold gap={theme.layout.groupGap}>{followed}</Fold>
    </CommunityScreen>
  );
}
