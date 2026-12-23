// One person: their shown boards, Follow, a flash switch per followed board,
// Block and Report. Opened from a board and from person links.

import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams, useRouter, type Href } from "expo-router";
import { useEffect, useState } from "react";
import { Switch, Text, View, useWindowDimensions } from "react-native";

import { GlassCard } from "@/components/ui/glass-card";
import { webAppAddress } from "@/lib/web-app";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { useCommunityActions, useCommunityMe, useCommunityPerson, useFollowing } from "@/hooks/use-community";
import { personShareLink } from "@/lib/community/links";
import { openReportFor } from "@/lib/community/report-target";
import { classifyCommunityError, followFlashCopy } from "@/lib/community/rules";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";

import { CommunityBoardCard } from "./community-board-card";
import {
  Avatar,
  Body,
  Button,
  CommunityClosedCard,
  CommunityScreen,
  ConfirmPanel,
  Divider,
  ListCard,
  LoadingCard,
  Notice,
  ProblemCard,
  RowAction,
  SectionLabel,
  StateCard,
} from "./community-ui";
import { FollowButton } from "./follow-button";

const TRANSIENT_FEEDBACK_MS = 3000;

function param(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value[0] : value) ?? null;
}

export function CommunityPersonScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ handle?: string | string[] }>();
  const handle = param(params.handle);
  const { width } = useWindowDimensions();
  const boardWidth = Math.max(300, Math.min(width - 40, 560));
  const { me, isLoading: loadingMe } = useCommunityMe();
  const isClosed = me?.available === false;
  const { person, isLoading, notFound, problem, refetch } = useCommunityPerson(isClosed || loadingMe ? null : handle);
  const following = useFollowing(Boolean(me?.available));
  const actions = useCommunityActions();
  const [feedback, setFeedback] = useState<{ tone: "success" | "error"; text: string; transient?: boolean } | null>(null);
  const [confirm, setConfirm] = useState<"block" | null>(null);
  const [blocked, setBlocked] = useState<{ userId: string; name: string; handle: string | null } | null>(null);
  const [unblockError, setUnblockError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [flashBusy, setFlashBusy] = useState<string | null>(null);

  // A passing confirmation ("Link copied.") goes away on its own instead of staying on the page.
  useEffect(() => {
    if (!feedback?.transient) return;
    const timer = setTimeout(() => setFeedback((current) => (current === feedback ? null : current)), TRANSIENT_FEEDBACK_MS);
    return () => clearTimeout(timer);
  }, [feedback]);

  if (blocked) {
    return (
      <CommunityScreen title="Blocked">
        <StateCard
          actionLabel="Unblock"
          actionLoading={actions.unblock.isPending}
          body={`You and ${blocked.name} can't see or follow each other now. Nothing was sent to them.`}
          icon="hand-left-outline"
          onAction={() => {
            setUnblockError(null);
            void actions.unblock
              .mutateAsync(blocked.userId)
              .then(() => {
                setBlocked(null);
                void refetch();
              })
              .catch((error) => setUnblockError(`Still blocked. ${classifyCommunityError(error).title}`));
          }}
          title={`You blocked ${blocked.name}`}
        />
        {unblockError ? <Notice text={unblockError} tone="error" /> : null}
        <ListCard>
          <RowAction
            destructive
            detail="Tell us what happened. They aren't told who sent it."
            icon="flag-outline"
            label={`Report ${blocked.name}`}
            onPress={() =>
              router.push(openReportFor({ userId: blocked.userId, displayName: blocked.name, handle: blocked.handle }) as Href)
            }
          />
        </ListCard>
        <Button label="Back to People" onPress={() => router.replace("/friends" as Href)} tone="secondary" />
      </CommunityScreen>
    );
  }

  if (isClosed) {
    return (
      <CommunityScreen title="Person">
        <CommunityClosedCard />
      </CommunityScreen>
    );
  }
  if (loadingMe || isLoading) {
    return (
      <CommunityScreen title="Person">
        <LoadingCard label="Loading…" />
      </CommunityScreen>
    );
  }
  if (problem) {
    return (
      <CommunityScreen title="Person">
        <ProblemCard onRetry={() => void refetch()} problem={problem} />
      </CommunityScreen>
    );
  }
  if (notFound || !person) {
    return (
      <CommunityScreen title="Person">
        <StateCard
          body="This person isn't here any more, or the link is old."
          icon="person-outline"
          title="Not found"
        />
      </CommunityScreen>
    );
  }

  const relation = person.relation;
  const followedBoards = following.entries.filter((entry) => entry.status === "following" && entry.ownerUserId === person.userId);

  async function block() {
    if (!person) return;
    setBusy(true);
    try {
      await actions.block.mutateAsync(person.userId);
      triggerPrimaryActionSuccessHaptic();
      // Close the prompt now, so it isn't still open when the page comes back after Unblock.
      setConfirm(null);
      setFeedback(null);
      setBlocked({ userId: person.userId, name: person.displayName, handle: person.handle });
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      setFeedback({ tone: "error", text: classifyCommunityError(error).title });
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  }

  async function toggleFlash(boardId: string, enabled: boolean) {
    setFlashBusy(boardId);
    try {
      await actions.setFollowFlash.mutateAsync({ boardId, enabled });
    } catch (error) {
      const problem = classifyCommunityError(error);
      setFeedback({
        tone: "error",
        // set_follow_flash allows 60 changes an hour.
        text: problem.kind === "rate_limited" ? "You changed this too often. Try again in an hour." : problem.title,
      });
    } finally {
      setFlashBusy(null);
    }
  }

  async function copyLink() {
    if (!person) return;
    await Clipboard.setStringAsync(personShareLink(person.handle, { origin: webAppAddress() }));
    setFeedback({ tone: "success", text: "Link copied.", transient: true });
  }

  const boards = person.publicBoards;

  return (
    <CommunityScreen title={person.displayName}>
      <GlassCard style={{ gap: 16, paddingHorizontal: 18, paddingVertical: 18 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
          <Avatar name={person.displayName} size={64} url={person.avatarUrl} />
          <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
            <Text numberOfLines={2} selectable style={{ color: theme.colors.textPrimary, fontSize: 21, fontWeight: "600", letterSpacing: -0.4 }}>
              {person.displayName}
            </Text>
          </View>
        </View>
        {relation === "self" ? (
          <Button label="Change your name" onPress={() => router.push("/community/profile" as Href)} tone="secondary" />
        ) : relation === "following" || person.hasPublicBoards ? (
          <FollowButton
            boardCount={person.publicBoards.filter((board) => !board.isFollowing).length}
            isFollowing={relation === "following"}
            name={person.displayName}
            userId={person.userId}
          />
        ) : null}
      </GlassCard>

      {feedback ? <Notice text={feedback.text} tone={feedback.tone} /> : null}

      {boards.length > 0 ? (
        <View style={{ gap: 12 }}>
          <SectionLabel>Boards</SectionLabel>
          {boards.map((board) => (
            <CommunityBoardCard
              board={{ ...board, isFollowing: board.isFollowing || relation === "following" }}
              key={board.boardId}
              onlyHabit
              width={boardWidth}
            />
          ))}
        </View>
      ) : null}

      {relation === "following" && followedBoards.length > 0 ? (
        <View style={{ gap: 10 }}>
          <SectionLabel>Flash</SectionLabel>
          <ListCard>
            {followedBoards.map((entry, index) => {
              const name = person.publicBoards.find((board) => board.boardId === entry.boardId)?.habitName;
              const copy = followFlashCopy(person.displayName);
              return (
                <View key={entry.boardId ?? index}>
                  {index > 0 ? <Divider /> : null}
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 }}>
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text style={{ color: theme.colors.textPrimary, fontSize: 16, fontWeight: "500" }}>
                        {followedBoards.length > 1 && name ? `${copy.title}: ${name}` : copy.title}
                      </Text>
                      {index === 0 ? <Text style={{ color: theme.colors.textTertiary, fontSize: 13, lineHeight: 18 }}>{copy.body}</Text> : null}
                    </View>
                    <Switch
                      accessibilityLabel={`Flash my board when ${person.displayName} completes${name ? `, ${name}` : ""}`}
                      disabled={flashBusy === entry.boardId}
                      onValueChange={(value) => {
                        if (entry.boardId) void toggleFlash(entry.boardId, value);
                      }}
                      thumbColor={theme.colors.textPrimary}
                      trackColor={{ false: withAlpha(theme.colors.textPrimary, 0.18), true: theme.colors.accentSuccess }}
                      value={entry.flashEnabled}
                    />
                  </View>
                </View>
              );
            })}
          </ListCard>
          {boards.length === 0 ? <Body tone="quiet">Their board is under Following.</Body> : null}
        </View>
      ) : null}

      {!person.hasPublicBoards && relation !== "following" && relation !== "self" ? (
        <StateCard body="They have no board that everyone can see." icon="grid-outline" title="Nothing to see yet" />
      ) : null}

      <ListCard>
        <RowAction icon="link-outline" label="Copy link" onPress={() => void copyLink()} />
        {relation !== "self" ? (
          <>
            <Divider />
            <RowAction
              destructive
              detail="They can't see or follow you, and you won't see them."
              icon="hand-left-outline"
              label="Block"
              onPress={() => setConfirm("block")}
            />
            <Divider />
            <RowAction
              destructive
              icon="flag-outline"
              label="Report"
              onPress={() =>
                router.push(openReportFor({ userId: person.userId, displayName: person.displayName, handle: person.handle }) as Href)
              }
            />
          </>
        ) : null}
      </ListCard>

      {confirm === "block" ? (
        <ConfirmPanel
          body="You stop seeing and following each other. They aren't told."
          busy={busy}
          confirmLabel="Block"
          destructive
          onCancel={() => setConfirm(null)}
          onConfirm={() => void block()}
          title={`Block ${person.displayName}?`}
        />
      ) : null}
    </CommunityScreen>
  );
}
