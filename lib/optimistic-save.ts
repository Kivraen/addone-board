import type { QueryClient, QueryKey } from "@tanstack/react-query";

/** What was last known to be saved, for each switch with a save on its way. */
const saved = new WeakMap<QueryClient, Map<string, unknown>>();

/**
 * For a switch that moves at once and is saved behind it, one save after the other. Only the last
 * tap decides what it shows: an earlier one that failed takes nothing back while another waits.
 * If the last one fails, the switch goes back to what was saved, and the server is asked.
 */
export function optimisticSave<TShown, TNext>(queryClient: QueryClient, key: QueryKey, show: (current: TShown | undefined, next: TNext) => TShown) {
  const id = JSON.stringify(key);
  const known = saved.get(queryClient) ?? new Map<string, unknown>();
  saved.set(queryClient, known);
  const isLast = () => queryClient.isMutating({ mutationKey: ["save", ...key] }) <= 1;
  return {
    mutationKey: ["save", ...key],
    // Without a connection it fails, and says so. Else it would wait unseen, and be lost with the app.
    networkMode: "always" as const,
    onError: () => {
      if (!isLast()) return;
      queryClient.setQueryData<TShown>(key, known.get(id) as TShown | undefined);
      known.delete(id);
      void queryClient.invalidateQueries({ queryKey: key });
    },
    onMutate: async (next: TNext) => {
      if (!known.has(id)) known.set(id, queryClient.getQueryData<TShown>(key));
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<TShown>(key, (current) => show(current as TShown | undefined, next));
    },
    onSuccess: (_data: unknown, next: TNext) => {
      if (isLast()) known.delete(id);
      else known.set(id, show(known.get(id) as TShown | undefined, next));
    },
    scope: { id },
  };
}
