import { useLocalSearchParams } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import { useEffect, useMemo } from "react";

import { useDevices } from "@/hooks/use-devices";
import { useAppUiStore } from "@/store/app-ui-store";

function normalizeRouteParam(value?: string | string[] | null) {
  if (Array.isArray(value)) {
    return value[0] ?? null;
  }

  return value ?? null;
}

export function useRouteDevice() {
  const params = useLocalSearchParams<{ deviceId?: string | string[] }>();
  const { activeDeviceId, allDevices, devices, hasLoaded, isAsking, isCutOff, isLoading: isFirstLoad, setActiveDevice } = useDevices();
  const hiddenRemovingDeviceIds = useAppUiStore((state) => state.hiddenRemovingDeviceIds);
  const deviceId = normalizeRouteParam(params.deviceId);
  const focused = useIsFocused();
  const visibleDevice = useMemo(
    () => (deviceId ? devices.find((candidate) => candidate.id === deviceId) ?? null : null),
    [deviceId, devices],
  );
  const hiddenRemovingDevice = useMemo(
    () => (deviceId && hiddenRemovingDeviceIds[deviceId] ? allDevices.find((candidate) => candidate.id === deviceId) ?? null : null),
    [allDevices, deviceId, hiddenRemovingDeviceIds],
  );
  const device = visibleDevice ?? hiddenRemovingDevice ?? null;

  // Boards kept from the last time don't say that this one is gone: only an answer does.
  const isLoading = isFirstLoad || (!device && !hasLoaded && isAsking && !isCutOff);

  useEffect(() => {
    // A link can open a second board over the first: only the one in front may choose.
    if (!focused || !visibleDevice?.id || activeDeviceId === visibleDevice.id) {
      return;
    }

    setActiveDevice(visibleDevice.id);
  }, [activeDeviceId, focused, setActiveDevice, visibleDevice?.id]);

  return {
    device,
    deviceId,
    isLoading,
    notFound: !isLoading && !!deviceId && !device,
  };
}
