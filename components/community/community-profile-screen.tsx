// The people I blocked.

import { useRouter, type Href } from "expo-router";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useBlockedPeople, useCommunityActions, useCommunityMe } from "@/hooks/use-community";
import { openReportFor } from "@/lib/community/report-target";
import {
  classifyCommunityError,
  memberNotice,
} from "@/lib/community/rules";
import { showToast } from "@/lib/dialog";

import {
  Body,
  Button,
  CommunityClosedCard,
  CommunityScreen,
  LoadingCard,
  Notice,
  PersonRow,
  ProblemCard,
} from "./community-ui";

export function CommunityProfileScreen() {
  const router = useRouter();
  const { me, isLoading, problem, refetch } = useCommunityMe();
  const blocked = useBlockedPeople(me?.available === true);
  const actions = useCommunityActions();
  const [unblocking, setUnblocking] = useState<string | null>(null);

  if (isLoading) {
    return (
      <CommunityScreen fallbackHref={"/profile" as Href} title="Blocked people">
        <LoadingCard label="Loading…" />
      </CommunityScreen>
    );
  }
  if (problem || !me) {
    return (
      <CommunityScreen fallbackHref={"/profile" as Href} title="Blocked people">
        {problem ? <ProblemCard onRetry={() => void refetch()} problem={problem} /> : <LoadingCard label="Loading…" />}
      </CommunityScreen>
    );
  }
  if (!me.available) {
    return (
      <CommunityScreen fallbackHref={"/profile" as Href} title="Blocked people">
        <CommunityClosedCard />
      </CommunityScreen>
    );
  }
  const notice = memberNotice(me.status);

  async function unblock(userId: string, name: string) {
    setUnblocking(userId);
    try {
      await actions.unblock.mutateAsync(userId);
      showToast(`Unblocked ${name}`);
    } catch (error) {
      showToast(`Still blocked. ${classifyCommunityError(error).title}`, "error");
    } finally {
      setUnblocking(null);
    }
  }

  return (
    <CommunityScreen fallbackHref={"/profile" as Href} title="Blocked people">
      {notice ? <Notice text={`${notice.title}. ${notice.body}`} tone="info" /> : null}

      <View style={{ gap: 12 }}>
        {blocked.isLoading ? (
          <LoadingCard label="Loading…" />
        ) : blocked.problem ? (
          <ProblemCard onRetry={() => void blocked.refetch()} problem={blocked.problem} />
        ) : blocked.blocked.length === 0 ? (
          <Body>You haven’t blocked anyone.</Body>
        ) : (
          blocked.blocked.map((person) => (
            <View key={person.userId} style={{ flexDirection: "row", alignItems: "center" }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <PersonRow displayName={person.displayName} handle={person.handle} />
              </View>
              <Button
                accessibilityLabel={`Unblock ${person.displayName}`}
                compact
                label="Unblock"
                loading={unblocking === person.userId}
                onPress={() => void unblock(person.userId, person.displayName)}
                tone="secondary"
              />
              <Pressable
                accessibilityLabel={`Report ${person.displayName}`}
                accessibilityRole="button"
                onPress={() => router.push(openReportFor({ userId: person.userId, displayName: person.displayName, handle: person.handle }) as Href)}
                style={({ pressed }) => ({ alignItems: "center", justifyContent: "center", width: 44, height: 44, marginRight: -12, opacity: pressed ? 0.5 : 1 })}
              >
                <Icon color={theme.colors.textSecondary} name="flag" size={17} />
              </Pressable>
            </View>
          ))
        )}
      </View>
    </CommunityScreen>
  );
}
