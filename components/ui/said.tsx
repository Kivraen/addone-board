import { NavigationContext } from "expo-router/react-navigation";
import { use, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";

import { Fold } from "@/components/ui/fold";
import { Swap } from "@/components/ui/swap";
import { theme } from "@/constants/theme";
import { clearSaid, isFor, staysFor, useSaidStore } from "@/lib/said";

/** Whether the page it stands on is the one in front. A sheet is no page: what stands there is seen. */
function useIsInFront() {
  const page = use(NavigationContext);
  const [isInFront, setIsInFront] = useState(() => page?.isFocused() ?? true);
  useEffect(() => {
    if (!page) return;
    const look = () => setIsInFront(page.isFocused());
    look();
    const stops = [page.addListener("focus", look), page.addListener("blur", () => setIsInFront(false))];
    return () => stops.forEach((stop) => stop());
  }, [page]);
  return isInFront;
}

/**
 * The news for this place, for a button that says it itself. It goes by itself, counted from when it is seen: a page
 * behind another one keeps it until it is in front again. Once seen, it is over when the page is left.
 */
export function useSaid(...places: string[]) {
  const news = useSaidStore((state) => state.news);
  const isInFront = useIsInFront();
  const mine = isInFront && isFor(news, places, Date.now()) ? news : null;
  const seen = useRef(mine);
  useEffect(() => {
    if (mine) seen.current = mine;
    else if (!isInFront && seen.current) clearSaid(seen.current);
  }, [isInFront, mine]);
  useEffect(() => {
    if (!mine) return;
    const timer = setTimeout(() => clearSaid(mine), staysFor(mine));
    return () => clearTimeout(timer);
  }, [mine]);
  return mine;
}

/**
 * A line under what was tapped. What is below makes room for it softly and closes the gap again; other words take
 * its place without a jump. `gap`: the gap of the list it stands in. `top`: its distance to what is above it.
 */
export function Said({ center, gap, of, side = 0, top = 0 }: { center?: boolean; gap?: number; of: string | string[]; side?: number; top?: number }) {
  const news = useSaid(...[of].flat());
  return (
    <Fold gap={gap}>
      {news ? (
        <View style={{ paddingHorizontal: side, paddingTop: top }}>
          <Swap id={news.at} isWide>
            <Text style={{ color: news.isError ? theme.colors.statusErrorMuted : theme.colors.textSecondary, fontSize: 14, lineHeight: 19, letterSpacing: -0.05, textAlign: center ? "center" : undefined }}>{news.text}</Text>
          </Swap>
        </View>
      ) : null}
    </Fold>
  );
}
