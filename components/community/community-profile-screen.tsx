// The name others see on my boards, my link, and the people I blocked.

import * as Clipboard from "expo-clipboard";
import { useRouter, type Href } from "expo-router";
import { useEffect, useState } from "react";
import { View } from "react-native";

import { GlassCard } from "@/components/ui/glass-card";
import { useBlockedPeople, useCommunityActions, useCommunityMe } from "@/hooks/use-community";
import { personShareLink } from "@/lib/community/links";
import { webAppAddress } from "@/lib/web-app";
import { openReportFor } from "@/lib/community/report-target";
import {
  classifyCommunityError,
  DISPLAY_NAME_MAX,
  memberNotice,
  profileStatusField,
  profileStatusMessage,
  validateDisplayName,
} from "@/lib/community/rules";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";

import {
  Body,
  Button,
  CommunityClosedCard,
  CommunityScreen,
  Divider,
  ListCard,
  LoadingCard,
  Notice,
  PersonRow,
  ProblemCard,
  RowAction,
  SectionLabel,
  StateCard,
} from "./community-ui";
import { CommunityTextField } from "./community-text-field";

export function CommunityProfileScreen() {
  const router = useRouter();
  const { me, isLoading, problem, refetch } = useCommunityMe();
  const blocked = useBlockedPeople(me?.available === true);
  const actions = useCommunityActions();
  const [displayName, setDisplayName] = useState("");
  const [seededFrom, setSeededFrom] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: "success" | "error";
    text: string;
    field?: "handle" | "displayName" | "form";
    transient?: boolean;
  } | null>(null);
  const [unblocking, setUnblocking] = useState<string | null>(null);

  // A passing confirmation ("Link copied.") goes away on its own instead of staying on the page.
  useEffect(() => {
    if (!feedback?.transient) return;
    const timer = setTimeout(() => setFeedback((current) => (current === feedback ? null : current)), 3000);
    return () => clearTimeout(timer);
  }, [feedback]);

  useEffect(() => {
    if (!me?.joined) return;
    const signature = `${me.handle}|${me.displayName}`;
    if (signature === seededFrom) return;
    setDisplayName(me.displayName ?? "");
    setSeededFrom(signature);
  }, [me, seededFrom]);

  if (isLoading) {
    return (
      <CommunityScreen fallbackHref={"/profile" as Href} title={me?.joined === false ? "Blocked people" : "Your name"}>
        <LoadingCard label="Loading…" />
      </CommunityScreen>
    );
  }
  if (problem || !me) {
    return (
      <CommunityScreen fallbackHref={"/profile" as Href} title={me?.joined === false ? "Blocked people" : "Your name"}>
        {problem ? <ProblemCard onRetry={() => void refetch()} problem={problem} /> : <LoadingCard label="Loading…" />}
      </CommunityScreen>
    );
  }
  if (!me.available) {
    return (
      <CommunityScreen fallbackHref={"/profile" as Href} title={me?.joined === false ? "Blocked people" : "Your name"}>
        <CommunityClosedCard />
      </CommunityScreen>
    );
  }
  const nameChanged = displayName.trim() !== (me.displayName ?? "");
  const nameError = nameChanged ? validateDisplayName(displayName) : null;
  const canSave = nameChanged && !nameError;
  const notice = memberNotice(me.status);

  async function save() {
    setFeedback(null);
    try {
      const result = await actions.updateProfile.mutateAsync({
        handle: null,
        displayName,
      });
      if (result.status !== "ok") {
        triggerPrimaryActionFailureHaptic();
        setFeedback({ tone: "error", text: profileStatusMessage(result.status) ?? "Try again.", field: profileStatusField(result.status) ?? "form" });
        return;
      }
      triggerPrimaryActionSuccessHaptic();
      setFeedback({ tone: "success", text: "Saved." });
    } catch (error) {
      triggerPrimaryActionFailureHaptic();
      setFeedback({ tone: "error", text: classifyCommunityError(error).title, field: "form" });
    }
  }

  const webOrigin = webAppAddress();

  return (
    <CommunityScreen fallbackHref={"/profile" as Href} title={me?.joined === false ? "Blocked people" : "Your name"}>
      {notice ? <Notice text={`${notice.title}. ${notice.body}`} tone="info" /> : null}

      {me.joined ? (
        <>
      <GlassCard style={{ gap: 18, paddingHorizontal: 18, paddingVertical: 18 }}>
        <CommunityTextField
          error={nameError ?? (feedback?.field === "displayName" ? feedback.text : null)}
          label="Name"
          maxLength={DISPLAY_NAME_MAX}
          onChangeText={(value) => {
            setDisplayName(value);
            setFeedback(null);
          }}
          value={displayName}
        />
        <Button disabled={!canSave} label="Save" loading={actions.updateProfile.isPending} onPress={() => void save()} />
      </GlassCard>
      {feedback && (feedback.field === "form" || feedback.tone === "success") ? <Notice text={feedback.text} tone={feedback.tone} /> : null}

      <ListCard>
        <RowAction
          detail={me.handle ? personShareLink(me.handle, { origin: webOrigin }).replace(/^https?:\/\//, "") : undefined}
          icon="link-outline"
          label="Copy your link"
          onPress={() => {
            if (!me.handle) return;
            void Clipboard.setStringAsync(personShareLink(me.handle, { origin: webOrigin })).then(() =>
              setFeedback({ tone: "success", text: "Link copied.", transient: true }),
            );
          }}
        />
      </ListCard>
        </>
      ) : null}

      <View style={{ gap: 10 }}>
        <SectionLabel>Blocked</SectionLabel>
        {blocked.isLoading ? (
          <LoadingCard label="Loading…" />
        ) : blocked.problem ? (
          <ProblemCard onRetry={() => void blocked.refetch()} problem={blocked.problem} />
        ) : blocked.blocked.length === 0 ? (
          <StateCard body="People you block show up here." icon="hand-left-outline" title="No one blocked" />
        ) : (
          <ListCard>
            {blocked.blocked.map((person, index) => (
              <View key={person.userId}>
                {index > 0 ? <Divider /> : null}
                <PersonRow displayName={person.displayName} handle={null} />
                {/* Under the name: beside it, a small iPhone cuts the name off. */}
                <View style={{ flexDirection: "row", gap: 8, paddingBottom: 12, paddingLeft: 54 }}>
                  <Button
                    accessibilityLabel={`Report ${person.displayName}`}
                    compact
                    label="Report"
                    onPress={() =>
                      router.push(
                        openReportFor({ userId: person.userId, displayName: person.displayName, handle: person.handle }) as Href,
                      )
                    }
                    tone="destructive"
                  />
                  <Button
                    accessibilityLabel={`Unblock ${person.displayName}`}
                    compact
                    label="Unblock"
                    loading={unblocking === person.userId}
                    onPress={() => {
                      setUnblocking(person.userId);
                      void actions.unblock
                        .mutateAsync(person.userId)
                        .then(() => setFeedback({ tone: "success", text: `Unblocked ${person.displayName}. Nothing comes back on its own.` }))
                        .catch((error) =>
                          setFeedback({ tone: "error", text: `Still blocked. ${classifyCommunityError(error).title}`, field: "form" }),
                        )
                        .finally(() => setUnblocking(null));
                    }}
                    tone="secondary"
                  />
                </View>
              </View>
            ))}
          </ListCard>
        )}
      </View>

    </CommunityScreen>
  );
}
