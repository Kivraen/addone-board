import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";

import { HomeScreen } from "@/components/app/home-screen";
import { SetupFollowUp } from "@/components/setup/setup-follow-up";

export default function HomeRoute() {
  const { tab } = useLocalSearchParams<{ tab?: string }>();
  const router = useRouter();

  // Consume legacy links once. A focus-based redirect traps subsequent Home taps.
  useEffect(() => {
    if (tab === "friends" || tab === "profile") {
      router.setParams({ tab: undefined });
      router.navigate(tab === "friends" ? "/friends" : "/profile");
    }
  }, [router, tab]);

  return (
    <>
      <SetupFollowUp />
      <HomeScreen />
    </>
  );
}
