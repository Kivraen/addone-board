import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { useAuth } from "@/hooks/use-auth";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import { addTap, allBackAt, CHEERS, cheersLeft, learnCheers, sendTapsNow, waitingTaps, watchCheers } from "@/lib/cheer-volley";
import { type CheerOf, type Cheers, NO_CHEERS, readCheers, type SentCheer, timesCheered, withoutSent, withSent } from "@/lib/cheers";
import { demoCheers } from "@/lib/community/demo-cheers";
import { getSupabaseClient } from "@/lib/supabase";

function client() {
  const supabase = getSupabaseClient();
  if (!supabase) throw new Error("AddOne can’t be reached.");
  return supabase;
}

const today = () => new Date().toISOString().slice(0, 10);

/** `day`: the day or week the button is about. `boardId`: the board it is on; without one it is for the person. `days`: from a notification, what it told of each. Nothing else is cheered. */
type CheerFor = { boardId?: string | null; day?: CheerOf; days?: string[]; userIds: string[] };
const asSent = ({ boardId = null, day = today(), userIds }: CheerFor, times = 1): SentCheer[] => userIds.map((userId) => ({ boardId, times, userId, ...(typeof day === "string" ? { day } : { day: "", week: day.week }) }));

AppState.addEventListener("change", (state) => (state === "active" ? undefined : sendTapsNow()));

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
      const cheers = readCheers(data);
      learnCheers(cheers.sent);
      return withSent(cheers, waitingTaps());
    },
    queryKey: key,
    refetchInterval: 5 * 60_000,
    staleTime: 60_000,
  });

  const send = useMutation({
    networkMode: "always",
    /** `times`: quick taps for one board, sent together. Without it, once. `before`: what was there at the first tap. */
    mutationFn: async ({ boardId, day, times, userIds, days = day ? userIds.map(() => (typeof day === "string" ? day : day.week)) : undefined }: CheerFor & { before?: Cheers; times?: number }) => {
      if (isDemo) return times ?? userIds.length;
      const people = { p_user_ids: userIds, ...(days?.length === userIds.length ? { p_days: days } : {}) };
      let { data, error } = await client().rpc("cheer_people", boardId ? { ...people, p_boards: userIds.map(() => boardId), ...(times ? { p_times: times } : {}) } : people);
      // The server can't tell boards apart yet: for the person, as before.
      if (boardId && error?.code === "PGRST202") {
        ({ data, error } = await client().rpc("cheer_people", people));
        void queryClient.invalidateQueries({ queryKey: key });
      }
      if (error) throw new Error(error.message);
      const cheered = (data as { cheered?: unknown } | null)?.cheered;
      const count = Array.isArray(cheered) ? cheered.length : 0;
      return count > 0 && times ? times : count;
    },
    // Not all went out, or it was for the person and only the server knows for which days: ask what is true.
    onSuccess: (sent, { day, days, times, userIds }) => {
      if (isDemo) return;
      if (sent < userIds.length || !(day || days)) return queryClient.invalidateQueries({ queryKey: key });
      if (times) void queryClient.invalidateQueries({ queryKey: key });
    },
    // Only these are taken back: others may have come or gone meanwhile.
    onError: (_error, cheered) => {
      queryClient.setQueryData<Cheers>(key, (current) => current && withoutSent(current, cheered.before ?? NO_CHEERS, asSent(cheered, cheered.times)));
      // Not awaited: without a connection the message would wait for every retry.
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });

  /**
   * Answers how many cheers went out. Where a check-in can be cheered again, quick taps for one board go out
   * together: the first answers for all of them, the others null.
   */
  async function cheer(to: CheerFor): Promise<number | null> {
    const before = queryClient.getQueryData<Cheers>(key);
    const { boardId, day, userIds } = to;
    let answer: Promise<number> | null | undefined;
    if (before && before.mostADay > 1 && boardId && day && userIds.length === 1) {
      if (timesCheered(before, userIds[0], day, boardId) >= before.mostADay) return null;
      const tapped = addTap(asSent({ boardId, day, userIds })[0], (times) => send.mutateAsync({ ...to, before, times }));
      if (tapped === "empty") return null;
      answer = tapped;
    }
    // The button changes at once, and back if the cheer couldn't be sent.
    await queryClient.cancelQueries({ queryKey: key });
    queryClient.setQueryData<Cheers>(key, (current = NO_CHEERS) => withSent(current, asSent(to)));
    return answer === undefined ? send.mutateAsync({ ...to, before }) : answer;
  }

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

  return { cheer, cheers: query.data ?? NO_CHEERS, error: query.error, isLoading: query.isLoading, see: see.mutateAsync };
}

type Friend = [userId: string, day: CheerOf | undefined, boardId: string | null | undefined];
const targetOf = ([userId, day, boardId]: Friend) => (day && boardId ? asSent({ boardId, day, userIds: [userId] })[0] : null);
/** How many of the five can be given to that board now. */
export function cheersLeftFor(...friend: Friend) {
  const target = targetOf(friend);
  return target ? cheersLeft(target) : CHEERS;
}
/** The same, told anew at each change, and when all are back (0: they are). */
export function useCheersLeft(...friend: Friend) {
  const left = () => cheersLeftFor(...friend);
  const target = targetOf(friend);
  const allBack = () => (target ? allBackAt(target) : 0);
  return { allBackAt: useSyncExternalStore(watchCheers, allBack, allBack), left: useSyncExternalStore(watchCheers, left, left) };
}
