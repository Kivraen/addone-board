import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect } from "react";

import { HomeScreen } from "@/components/app/home-screen";
import { SetupFollowUp } from "@/components/setup/setup-follow-up";
import { useDevices } from "@/hooks/use-devices";

export default function HomeRoute() {
  const { tab } = useLocalSearchParams<{ tab?: string }>();
  const { board } = useLocalSearchParams<{ board?: string }>();
  const { devices, hasLoaded, setActiveDevice } = useDevices();
  const router = useRouter();

  // Consume legacy links once. A focus-based redirect traps subsequent Home taps.
  useEffect(() => {
    if (tab === "friends" || tab === "profile") {
      router.setParams({ tab: undefined });
      router.navigate(tab === "friends" ? "/friends" : "/profile");
    }
  }, [router, tab]);

  // A tap on a Home Screen widget names its board. A board that is gone leaves Home as it was.
  useEffect(() => {
    if (!board || !hasLoaded) return;
    if (devices.some((device) => device.id === board)) setActiveDevice(board);
    router.setParams({ board: undefined });
  }, [board, devices, hasLoaded, router, setActiveDevice]);

  return (
    <>
      <SetupFollowUp />
      <HomeScreen openBoardId={board} />
    </>
  );
}
