import type { QueryClient, QueryKey } from "@tanstack/react-query";

import type { AddOneDevice } from "@/types/addone";

/**
 * Takes "Finish setup" off a board in the list at hand. A list already on its way was asked for
 * before the setup ended and would bring it back, so that request is dropped first; the caller
 * asks for a new one.
 */
export async function markSetupFinishedInList(queryClient: QueryClient, devicesKey: QueryKey, sessionId: string) {
  await queryClient.cancelQueries({ queryKey: devicesKey });
  queryClient.setQueryData<AddOneDevice[]>(
    devicesKey,
    (devices) =>
      devices?.map((device) =>
        device.pendingOnboardingSessionId === sessionId
          ? { ...device, pendingOnboardingFinalization: false, pendingOnboardingSessionId: null }
          : device,
      ),
    { updatedAt: queryClient.getQueryState(devicesKey)?.dataUpdatedAt },
  );
}
