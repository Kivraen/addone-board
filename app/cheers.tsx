import { Redirect, useRouter, type Href } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";

import { BootScreen } from "@/components/app/boot-screen";
import { CheerButton } from "@/components/cheers/cheer-button";
import { CheerFace } from "@/components/cheers/cheers-line";
import { CommunityScreen, LoadingCard, Notice, SectionLabel, StateCard } from "@/components/community/community-ui";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { useCheers } from "@/hooks/use-cheers";
import { cheerReason, cheersByTime, type ReceivedCheer } from "@/lib/cheers";
import { personRoute } from "@/lib/community/links";
import { plainProblem } from "@/lib/device-command-messages";
import { HOLDS_A_NAME } from "@/lib/measure";
import { failures } from "@/lib/observability";

function CheerRow({ back, cheer, onCheered }: { /** Offer a cheer in return. */ back: boolean; cheer: ReceivedCheer; onCheered: (cheered: boolean) => void }) {
  const router = useRouter();
  const reason = cheerReason(cheer);
  return (
    <View style={{ minHeight: 72, flexDirection: "row", alignItems: "center", gap: 13 }}>
      <Pressable
        {...HOLDS_A_NAME}
        accessibilityHint={cheer.handle ? "Opens their page" : undefined}
        accessibilityLabel={`${cheer.name}, ${reason}`}
        accessibilityRole={cheer.handle ? "button" : undefined}
        disabled={!cheer.handle}
        onPress={() => router.push(personRoute(cheer.handle!) as Href)}
        style={({ pressed }) => ({ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 13, opacity: pressed ? 0.6 : 1 })}
      >
        <CheerFace cheer={cheer} size={50} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ color: theme.colors.textPrimary, fontSize: 17, lineHeight: 22, fontWeight: "600", letterSpacing: -0.4 }}>{cheer.name}</Text>
          <Text numberOfLines={1} style={{ color: theme.colors.textSecondary, fontSize: 14, lineHeight: 19, letterSpacing: -0.1 }}>{reason}</Text>
        </View>
      </Pressable>
      {back ? <CheerButton cheered={!cheer.canCheer} label="Cheer back" name={cheer.name} onCheered={onCheered} userId={cheer.userId} /> : null}
    </View>
  );
}

/** Everybody who cheered me in the last 30 days. Only I see this. */
export default function CheersRoute() {
  const { mode, status } = useAuth();
  const { cheers, error, isLoading, see } = useCheers();
  // Whom I cheered on this page: the button stays and says so.
  const [cheeredHere, setCheeredHere] = useState<string[]>([]);
  const unseen = cheers.received.filter((cheer) => !cheer.seen).map((cheer) => cheer.id).join();
  useEffect(() => {
    if (unseen) see(unseen.split(",")).catch((problem) => failures.note(problem, "cheers"));
  }, [see, unseen]);

  if (status === "loading") return <BootScreen />;
  if (mode !== "demo" && status !== "signedIn") return <Redirect href="/sign-in" />;
  // Opened by a link while the server has no cheers.
  if (!isLoading && !error && !cheers.available) return <Redirect href="/" />;

  // One button for each person, on their latest cheer.
  const offered = new Set<string>();
  return (
    <CommunityScreen fallbackHref="/" title="Cheers">
      {isLoading ? (
        <LoadingCard label="Loading cheers" />
      ) : error && !cheers.available ? (
        <Notice text={plainProblem(error, "This page could not be loaded. Open it again.")} tone="error" />
      ) : cheers.received.length === 0 ? (
        <StateCard body="When somebody who follows you cheers a day, you see it here and on your board." icon="people" title="No cheers yet" />
      ) : (
        cheersByTime(cheers.received).map((group) => (
          <View key={group.title} style={{ gap: 4 }}>
            <SectionLabel>{group.title}</SectionLabel>
            {group.cheers.map((cheer) => {
              const isLatest = !offered.has(cheer.userId);
              offered.add(cheer.userId);
              return (
                <CheerRow
                  back={isLatest && (cheer.canCheer || cheeredHere.includes(cheer.userId))}
                  cheer={cheer}
                  key={cheer.id}
                  onCheered={(cheered) => setCheeredHere((before) => [...before.filter((id) => id !== cheer.userId), ...(cheered ? [cheer.userId] : [])])}
                />
              );
            })}
          </View>
        ))
      )}
    </CommunityScreen>
  );
}
