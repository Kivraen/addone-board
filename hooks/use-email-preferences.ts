import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { addOneQueryKeys } from "@/lib/addone-query-keys";
import {
  fetchEmailPreferences,
  saveEmailPreferences,
} from "@/lib/supabase/addone-repository";
import { useAuth } from "@/hooks/use-auth";
import { EmailPreferencesUpdate } from "@/types/addone";

export function useEmailPreferences() {
  const queryClient = useQueryClient();
  const { mode, user } = useAuth();
  const userId = user?.id ?? null;
  const enabled = mode === "cloud" && Boolean(userId);

  const preferencesQuery = useQuery({
    enabled,
    queryFn: () => fetchEmailPreferences(userId!),
    queryKey: addOneQueryKeys.emailPreferences(userId),
  });

  const saveMutation = useMutation({
    networkMode: "always",
    mutationFn: (preferences: EmailPreferencesUpdate) =>
      saveEmailPreferences({
        preferences,
        userId: userId!,
      }),
    onSuccess: (nextPreferences) => {
      queryClient.setQueryData(addOneQueryKeys.emailPreferences(userId), nextPreferences);
    },
  });

  return {
    error: preferencesQuery.error,
    isEnabled: enabled,
    isLoading: preferencesQuery.isLoading,
    isSaving: saveMutation.isPending,
    preferences: preferencesQuery.data ?? null,
    refresh: preferencesQuery.refetch,
    savePreferences: saveMutation.mutateAsync,
  };
}
