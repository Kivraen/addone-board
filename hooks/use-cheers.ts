import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "@/hooks/use-auth";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import { type Cheers, NO_CHEERS, readCheers, withoutSent } from "@/lib/cheers";
import { demoCheers } from "@/lib/community/demo-cheers";
import { getSupabaseClient } from "@/lib/supabase";

function client() {
  const supabase = getSupabaseClient();
  if (!supabase) throw new Error("AddOne can’t be reached.");
  return supabase;
}

const today = () => new Date().toISOString().slice(0, 10);

/** Who cheered me and whom I cheered. Nothing at all while the server has cheers switched off. */
export function useCheers() {
  const queryClient = useQueryClient();
  const { mode, status, user } = useAuth();
  const isDemo = mode === "demo";
  const key = addOneQueryKeys.cheers(isDemo ? "demo" : user?.id);

  const query = useQuery({
    enabled: isDemo || (mode === "cloud" && status === "signedIn" && Boolean(user)),
    queryFn: async (): Promise<Cheers> => {
      if (isDemo) return queryClient.getQueryData<Cheers>(key) ?? demoCheers();
      const { data, error } = await client().rpc("get_cheers");
      // The server doesn't have them yet.
      if (error?.code === "PGRST202") return NO_CHEERS;
      if (error) throw new Error(error.message);
      return readCheers(data);
    },
    queryKey: key,
    refetchInterval: 5 * 60_000,
    staleTime: 60_000,
  });

  const cheer = useMutation({
    networkMode: "always",
    /** Answers how many cheers went out. `day`: the day the button is about. `days`: from a notification, what it told of each. Nothing else is cheered. */
    mutationFn: async ({ day, userIds, days = day ? userIds.map(() => day) : undefined }: { day?: string; days?: string[]; userIds: string[] }) => {
      if (isDemo) return userIds.length;
      const { data, error } = await client().rpc("cheer_people", { p_user_ids: userIds, ...(days?.length === userIds.length ? { p_days: days } : {}) });
      if (error) throw new Error(error.message);
      const cheered = (data as { cheered?: unknown } | null)?.cheered;
      return Array.isArray(cheered) ? cheered.length : 0;
    },
    // The button changes at once, and back if the cheer couldn't be sent.
    onMutate: async ({ day = today(), userIds }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const before = queryClient.getQueryData<Cheers>(key);
      queryClient.setQueryData<Cheers>(key, (current = NO_CHEERS) => ({
        ...current,
        received: current.received.map((received) => (userIds.includes(received.userId) ? { ...received, canCheer: false } : received)),
        sent: [...current.sent, ...userIds.map((userId) => ({ day, userId }))],
      }));
      return { before };
    },
    // Not all went out: ask the server what is true.
    onSuccess: (sent, { userIds }) => (sent < userIds.length ? queryClient.invalidateQueries({ queryKey: key }) : undefined),
    // Only this cheer is taken back: others may have come or gone meanwhile.
    onError: (_error, { day = today(), userIds }, context) => {
      queryClient.setQueryData<Cheers>(key, (current) => current && withoutSent(current, context?.before ?? NO_CHEERS, userIds, day));
      // Not awaited: without a connection the message would wait for every retry.
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });

  const see = useMutation({
    networkMode: "always",
    mutationFn: async (ids: string[]) => {
      if (isDemo) return;
      const { error } = await client().rpc("see_cheers", { p_ids: ids });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_data, ids) =>
      queryClient.setQueryData<Cheers>(key, (current) =>
        current && { ...current, received: current.received.map((received) => (ids.includes(received.id) ? { ...received, seen: true } : received)) },
      ),
  });

  return { cheer: cheer.mutateAsync, cheers: query.data ?? NO_CHEERS, error: query.error, isLoading: query.isLoading, see: see.mutateAsync };
}
