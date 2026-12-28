import { useRouter, type Href } from "expo-router";
import { useEffect } from "react";
import { Pressable, Text, View } from "react-native";

import { Avatar } from "@/components/community/community-ui";
import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useCheers } from "@/hooks/use-cheers";
import { cheerColor, latestCheers, type ReceivedCheer, whoCheered } from "@/lib/cheers";
import { failures } from "@/lib/observability";

import { CheerSymbol } from "./cheer-symbol";

/** A face in the color this friend has on my board. */
export function CheerFace({ cheer, size }: { cheer: Pick<ReceivedCheer, "avatarUrl" | "color" | "name">; size: number }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, borderWidth: size > 40 ? 2.5 : 2, borderColor: cheerColor(cheer.color), alignItems: "center", justifyContent: "center", backgroundColor: theme.colors.bgBase }}>
      <Avatar name={cheer.name} size={size - (size > 40 ? 10 : 6)} url={cheer.avatarUrl} />
    </View>
  );
}

const FACES = 3;
const SEEN_AFTER_MS = 1_500;

/** Home: who cheered me since yesterday. Nothing on a day without a cheer. `active`: it is on screen. */
export function CheersLine({ active, top = 0 }: { active: boolean; /** The space above it, on days when it is there. */ top?: number }) {
  const router = useRouter();
  const { cheers, see } = useCheers();
  const latest = latestCheers(cheers);
  // Seen here: no notification for these any more.
  const unseen = active && cheers.available ? cheers.received.filter((cheer) => !cheer.seen).map((cheer) => cheer.id).join() : "";
  const shows = cheers.available && latest.length > 0;
  useEffect(() => {
    if (!unseen || !shows) return;
    const timer = setTimeout(() => see(unseen.split(",")).catch((error) => failures.note(error, "cheers")), SEEN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [see, shows, unseen]);
  if (!shows) return null;

  const who = whoCheered(latest);
  return (
    <Pressable
      accessibilityHint="Shows who cheered you"
      accessibilityLabel={`${who} cheered you`}
      accessibilityRole="button"
      onPress={() => router.push("/cheers" as Href)}
      style={({ pressed }) => ({ minHeight: 44, marginTop: top, flexDirection: "row", alignItems: "center", gap: 11, opacity: pressed ? 0.6 : 1 })}
    >
      <CheerSymbol on size={20} />
      <View style={{ flexDirection: "row" }}>
        {latest.slice(0, FACES).map((cheer, index) => (
          <View key={cheer.id} style={{ marginLeft: index ? -8 : 0, borderRadius: 17, padding: 2, backgroundColor: theme.colors.bgBase, zIndex: FACES - index }}>
            <CheerFace cheer={cheer} size={30} />
          </View>
        ))}
      </View>
      <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.textPrimary, fontSize: 15, lineHeight: 20, fontWeight: "500", letterSpacing: -0.2 }}>{who}</Text>
      <Icon color={theme.colors.textTertiary} name="chevron" size={14} />
    </Pressable>
  );
}
