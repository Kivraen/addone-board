import type { QueryClient, QueryKey } from "@tanstack/react-query";

/**
 * For a switch that moves at once and is saved behind it, one save after the other. Only the last
 * tap decides what it shows: an earlier one that failed takes nothing back while another waits.
 * After a failure the server is asked, because what was shown before may not have been saved either.
 */
export function optimisticSave<TShown, TNext>(queryClient: QueryClient, key: QueryKey, show: (current: TShown | undefined, next: TNext) => TShown) {
  return {
    mutationKey: ["save", ...key],
    // Without a connection it fails, and says so. Else it would wait unseen, and be lost with the app.
    networkMode: "always" as const,
    onError: (_error: unknown, _next: TNext, context: { before: TShown | undefined } | undefined) => {
      if (queryClient.isMutating({ mutationKey: ["save", ...key] }) > 1) return;
      queryClient.setQueryData<TShown>(key, context?.before);
      void queryClient.invalidateQueries({ queryKey: key });
    },
    onMutate: async (next: TNext) => {
      await queryClient.cancelQueries({ queryKey: key });
      const before = queryClient.getQueryData<TShown>(key);
      queryClient.setQueryData<TShown>(key, (current) => show(current as TShown | undefined, next));
      return { before };
    },
    scope: { id: JSON.stringify(key) },
  };
}
