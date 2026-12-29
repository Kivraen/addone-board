import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "@/hooks/use-auth";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import { hasNotifications } from "@/lib/notifications";
import { optimisticSave } from "@/lib/optimistic-save";
import { getSupabaseClient } from "@/lib/supabase";

export interface NotificationChoices {
  /** Every check-in of people you follow. Off until somebody turns it on. */
  checkins: boolean;
  cheer: boolean;
  /** New followers. */
  followers: boolean;
  /** Nudges I get, and that a friend I nudged did it. */
  nudge: boolean;
  people: boolean;
  restart: boolean;
  week: boolean;
}

export interface NotificationState extends NotificationChoices {
  /** The server sends them. Before that the app doesn't mention notifications. */
  available: boolean;
  hasNudge?: boolean;
}

function client() {
  const supabase = getSupabaseClient();
  if (!supabase) throw new Error("AddOne can’t be reached.");
  return supabase;
}

/** What this person wants to hear about. */
export function useNotificationChoices() {
  const queryClient = useQueryClient();
  const { mode, status, user } = useAuth();
  const userId = user?.id ?? null;
  const key = addOneQueryKeys.notifications(userId);

  const query = useQuery({
    enabled: hasNotifications && mode === "cloud" && status === "signedIn" && Boolean(userId),
    queryFn: async (): Promise<NotificationState> => {
      const { data, error } = await client().rpc("get_notification_choices");
      if (error) throw new Error(error.message);
      const row = (data ?? {}) as Partial<NotificationState>;
      return {
        available: row.available === true,
        hasNudge: typeof row.nudge === "boolean",
        checkins: row.checkins === true,
        cheer: row.cheer !== false,
        followers: row.followers !== false,
        nudge: row.nudge !== false,
        people: row.people !== false,
        restart: row.restart !== false,
        week: row.week !== false,
      };
    },
    queryKey: key,
  });

  const save = useMutation({
    ...optimisticSave<NotificationState, NotificationChoices>(queryClient, key, (current, next) => ({ available: true, ...current, ...next })),
    mutationFn: async (next: NotificationChoices) => {
      const { error } = await client().rpc("set_notification_choices", {
        p_checkins: next.checkins,
        p_cheer: next.cheer,
        p_followers: next.followers,
        // A server without nudges knows no such choice.
        ...(query.data?.hasNudge ? { p_nudge: next.nudge } : {}),
        p_people: next.people,
        p_restart: next.restart,
        p_week: next.week,
      });
      if (error) throw new Error(error.message);
    },
  });

  return { choices: query.data ?? null, error: query.error, isLoading: query.isLoading, save: save.mutateAsync };
}
