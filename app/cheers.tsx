import { Redirect, useRouter, type Href } from "expo-router";
import { useEffect, useState } from "react";
import { Text, useWindowDimensions, View } from "react-native";

import { BootScreen } from "@/components/app/boot-screen";
import { CheerButton } from "@/components/cheers/cheer-button";
import { CheerSymbol } from "@/components/cheers/cheer-symbol";
import { SENT_TEXT, SentLine } from "@/components/cheers/sent-line";
import { useStacked } from "@/components/community/people-cards";
import { Avatar, Body, Button, CommunityScreen, Notice, SectionLabel } from "@/components/community/community-ui";
import { NudgeRow } from "@/components/nudges/nudge-row";
import { NudgeSymbol } from "@/components/nudges/nudge-symbol";
import { Press } from "@/components/ui/press";
import { Swap } from "@/components/ui/swap";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { useCheers } from "@/hooks/use-cheers";
import { useDevices } from "@/hooks/use-devices";
import { useTold } from "@/hooks/use-nudge-told";
import { useNudgeHistory, useNudges } from "@/hooks/use-nudges";
import type { CheersOfPerson } from "@/lib/cheers";
import { personRoute } from "@/lib/community/links";
import { plainProblem } from "@/lib/device-command-messages";
import { fromFriends } from "@/lib/from-friends";
import { HOLDS_A_NAME } from "@/lib/measure";
import { boardLabels } from "@/lib/owned-boards";
import { failures } from "@/lib/observability";

function CheerRow({ back, cheer, habit, onCheered }: { /** Offer a cheer in return. */ back: boolean; cheer: CheersOfPerson; /** Which of mine it was for, when I have several. */ habit?: string; onCheered: (cheered: boolean) => void }) {
  const router = useRouter();
  const { reason } = cheer;
  // Only a problem: that it went out, the button says.
  const told = useTold();
  const problem = back && told?.of === cheer.userId && typeof told.cheer === "object" && told.cheer?.isError ? told.cheer.text : null;
  // With large text, or on the narrowest phones, the button goes below.
  const { width } = useWindowDimensions();
  const stacked = useStacked() || (back && width < 350);
  return (
    <View style={{ minHeight: 72, flexDirection: stacked ? "column" : "row", alignItems: stacked ? "stretch" : "center", gap: 8, paddingVertical: 10 }}>
      <Press
        {...HOLDS_A_NAME}
        accessibilityHint={cheer.handle ? "Opens their page" : undefined}
        accessibilityLabel={`${cheer.name} cheered you, ${reason}${habit ? `, ${habit}` : ""}`}
        accessibilityRole={cheer.handle ? "button" : undefined}
        disabled={!cheer.handle}
        onPress={() => router.push(personRoute(cheer.handle!) as Href)}
        style={{ flex: stacked ? undefined : 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 12 }}
      >
        <Avatar name={cheer.name} size={44} url={cheer.avatarUrl} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: theme.colors.textPrimary, fontSize: 17, lineHeight: 22, fontWeight: "600", letterSpacing: -0.4 }}>{cheer.name}</Text>
          <SentLine habit={habit} symbol={<CheerSymbol on size={13} />}>
            <Swap id={problem ?? "reason"} isWide>
              <Text style={problem ? [SENT_TEXT, { color: theme.colors.statusErrorMuted }] : SENT_TEXT}>{problem ?? reason}</Text>
            </Swap>
          </SentLine>
        </View>
      </Press>
      {back ? (
        <View style={{ alignSelf: stacked ? "flex-start" : "center" }}>
          <CheerButton cheered={!cheer.canCheer} label="Cheer back" name={cheer.name} onCheered={onCheered} userId={cheer.userId} />
        </View>
      ) : null}
    </View>
  );
}

/** What stands here before the first cheer or nudge. */
function Nothing({ cheers, nudges }: { cheers: boolean; nudges: boolean }) {
  const router = useRouter();
  const kinds = [
    ...(cheers ? [{ symbol: <CheerSymbol on size={22} />, text: "You did your day, and a friend cheers. Lights fly across your board.", title: "Cheers" }] : []),
    ...(nudges ? [{ symbol: <NudgeSymbol size={20} />, text: "Your day is still open, and a friend writes a few words. Your board blinks until you see it.", title: "Nudges" }] : []),
  ];
  return (
    <View style={{ gap: 32, paddingTop: 12 }}>
      <Body>Nothing here yet. This is where you find what friends send you.</Body>
      <View style={{ gap: 26 }}>
        {kinds.map(({ symbol, text, title }) => (
          <View accessible key={title} style={{ flexDirection: "row", gap: 14 }}>
            <View style={{ width: 44, height: 44, borderRadius: 14, borderCurve: "continuous", backgroundColor: "#FFFFFF0B", alignItems: "center", justifyContent: "center" }}>{symbol}</View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: theme.colors.textPrimary, fontSize: 17, lineHeight: 22, fontWeight: "600", letterSpacing: -0.4 }}>{title}</Text>
              <Body>{text}</Body>
            </View>
          </View>
        ))}
      </View>
      <View style={{ alignItems: "flex-start" }}>
        <Button compact label="Find people" onPress={() => router.navigate("/friends" as Href)} tone="secondary" />
      </View>
    </View>
  );
}

/** What friends sent me in the last 30 days: cheers, each person once under each title, and nudges. Only I see this. */
export default function FromFriendsRoute() {
  const { mode, status } = useAuth();
  const { cheers, error, isLoading: isLoadingCheers, see } = useCheers();
  const { nudges } = useNudges();
  const { devices } = useDevices();
  const { error: nudgesError, history, isLoading: isLoadingNudges } = useNudgeHistory();
  // Whom I cheered on this page: the button stays and says so.
  const [cheeredHere, setCheeredHere] = useState<string[]>([]);
  const unseen = cheers.received.filter((cheer) => !cheer.seen).map((cheer) => cheer.id).join();
  useEffect(() => {
    if (unseen) see(unseen.split(",")).catch((problem) => failures.note(problem, "cheers"));
  }, [see, unseen]);

  if (status === "loading") return <BootScreen />;
  if (mode !== "demo" && status !== "signedIn") return <Redirect href="/sign-in" />;
  const isLoading = isLoadingCheers || isLoadingNudges;
  const isOn = cheers.available || nudges.available;
  // Opened by a link while the server has neither.
  if (!isLoading && !error && !isOn) return <Redirect href="/" />;

  const problem = (error && !cheers.available) || (nudgesError && history.length === 0) ? (error ?? nudgesError) : null;
  const names = boardLabels(devices);
  const habits = Object.fromEntries(devices.flatMap((device) => (device.boardId ? [[device.boardId, names[device.id]]] : [])));
  const groups = fromFriends(cheers.available ? cheers.received : [], history, undefined, habits);
  // One button for each person, on their latest cheer.
  const offered = new Set<string>();
  return (
    <CommunityScreen fallbackHref="/" loading={isLoading && "Loading what friends sent"} title="From friends">
      {problem ? <Notice text={plainProblem(problem, "This page could not be loaded. Open it again.")} tone="error" /> : null}
      {groups.length === 0 && !problem ? <Nothing cheers={cheers.available} nudges={nudges.available} /> : null}
      {groups.map(({ entries, title }) => (
        <View key={title} style={{ gap: 4 }}>
          <SectionLabel>{title}</SectionLabel>
          {entries.map((entry) => {
            if ("nudge" in entry) return <NudgeRow habit={entry.habit} key={entry.key} nudge={entry.nudge} />;
            const { cheer } = entry;
            const isLatest = !offered.has(cheer.userId);
            offered.add(cheer.userId);
            return (
              <CheerRow
                back={isLatest && (cheer.canCheer || cheeredHere.includes(cheer.userId))}
                cheer={cheer}
                habit={entry.habit}
                key={entry.key}
                onCheered={(cheered) => setCheeredHere((before) => [...before.filter((id) => id !== cheer.userId), ...(cheered ? [cheer.userId] : [])])}
              />
            );
          })}
        </View>
      ))}
    </CommunityScreen>
  );
}
