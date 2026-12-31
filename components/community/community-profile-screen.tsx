// The people I blocked.

import { useRouter, type Href } from "expo-router";
import { useState } from "react";
import { View } from "react-native";

import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { Said } from "@/components/ui/said";
import { theme } from "@/constants/theme";
import { useBlockedPeople, useCommunityActions, useCommunityMe } from "@/hooks/use-community";
import { announce } from "@/lib/announce";
import { openReportFor } from "@/lib/community/report-target";
import {
  classifyCommunityError,
  memberNotice,
} from "@/lib/community/rules";
import { sayProblem } from "@/lib/said";

import {
  Body,
  Button,
  CommunityClosedCard,
  CommunityScreen,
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
      <CommunityScreen fallbackHref={"/profile" as Href} loading="Loading…" title="Blocked people">
        {null}
      </CommunityScreen>
    );
  }
  if (problem || !me) {
    return (
      <CommunityScreen fallbackHref={"/profile" as Href} loading={!problem && "Loading…"} title="Blocked people">
        {problem ? <ProblemCard onRetry={() => void refetch()} problem={problem} /> : null}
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
      // Their row leaves the list.
      announce(`Unblocked ${name}`);
    } catch (error) {
      sayProblem(`unblock ${userId}`, `Still blocked. ${classifyCommunityError(error).title}`);
    } finally {
      setUnblocking(null);
    }
  }

  return (
    <CommunityScreen fallbackHref={"/profile" as Href} loading={blocked.isLoading && "Loading…"} title="Blocked people">
      {notice ? <Notice text={`${notice.title}. ${notice.body}`} tone="info" /> : null}

      <View style={{ gap: 12 }}>
        {blocked.problem ? (
          <ProblemCard onRetry={() => void blocked.refetch()} problem={blocked.problem} />
        ) : blocked.blocked.length === 0 ? (
          <Body>You haven’t blocked anyone.</Body>
        ) : (
          blocked.blocked.map((person) => (
            <View key={person.userId} style={{ flexDirection: "row", alignItems: "center" }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <PersonRow displayName={person.displayName} handle={person.handle} />
                <Said of={`unblock ${person.userId}`} />
              </View>
              <Button
                accessibilityLabel={`Unblock ${person.displayName}`}
                compact
                label="Unblock"
                loading={unblocking === person.userId}
                onPress={() => void unblock(person.userId, person.displayName)}
                tone="secondary"
              />
              <Press
                accessibilityLabel={`Report ${person.displayName}`}
                accessibilityRole="button"
                onPress={() => router.push(openReportFor({ userId: person.userId, displayName: person.displayName, handle: person.handle }) as Href)}
                style={{ alignItems: "center", justifyContent: "center", width: 44, height: 44, marginRight: -12 }}
              >
                <Icon color={theme.colors.textSecondary} name="flag" size={17} />
              </Press>
            </View>
          ))
        )}
      </View>
    </CommunityScreen>
  );
}
