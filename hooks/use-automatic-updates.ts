import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "@/hooks/use-auth";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import { optimisticSave } from "@/lib/optimistic-save";
import { fetchAutomaticUpdates, saveAutomaticUpdates } from "@/lib/supabase/addone-repository";

/** Whether a board installs new firmware by itself. Null while that isn't known, also on a server without it. */
export function useAutomaticUpdates(deviceId: string) {
  const queryClient = useQueryClient();
  const { mode, status } = useAuth();
  const isDemo = mode === "demo";
  const key = addOneQueryKeys.automaticUpdates(deviceId);

  const query = useQuery({
    enabled: isDemo || (mode === "cloud" && status === "signedIn"),
    queryFn: () => (isDemo ? (queryClient.getQueryData<boolean | null>(key) ?? true) : fetchAutomaticUpdates(deviceId)),
    queryKey: key,
  });

  const save = useMutation({
    ...optimisticSave<boolean | null, boolean>(queryClient, key, (_current, enabled) => enabled),
    mutationFn: async (enabled: boolean) => {
      if (!isDemo) await saveAutomaticUpdates(deviceId, enabled);
    },
  });

  return { enabled: query.data ?? null, save: save.mutateAsync };
}
