import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useAuth } from "@/hooks/use-auth";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import { readFriendColor } from "@/lib/friend-color";
import { NUDGE_COLOR } from "@/lib/nudges";
import { optimisticSave } from "@/lib/optimistic-save";
import { getSupabaseClient } from "@/lib/supabase";

interface MyColor {
  /** False: the server has no such choice, or neither nudges nor cheers. */
  available: boolean;
  /** "#RRGGBB". Null: automatic, each friend gets me in one of four. */
  color: string | null;
}

const NONE: MyColor = { available: false, color: null };

function client() {
  const supabase = getSupabaseClient();
  if (!supabase) throw new Error("AddOne can’t be reached.");
  return supabase;
}

/** The color of my nudges and cheers on friends' boards. */
export function useMyColor() {
  const queryClient = useQueryClient();
  const { mode, status, user } = useAuth();
  const isDemo = mode === "demo";
  const key = addOneQueryKeys.myColor(isDemo ? "demo" : user?.id);
  const query = useQuery({
    enabled: isDemo || (mode === "cloud" && status === "signedIn" && Boolean(user)),
    queryFn: async (): Promise<MyColor> => {
      if (isDemo) return queryClient.getQueryData<MyColor>(key) ?? { available: true, color: null };
      const { data, error } = await client().rpc("get_my_color");
      // The server doesn't have it yet.
      if (error?.code === "PGRST202") return NONE;
      if (error) throw new Error(error.message);
      const answer = data as { available?: unknown; color?: unknown } | null;
      return { available: answer?.available === true, color: typeof answer?.color === "string" ? readFriendColor(null, answer.color) : null };
    },
    queryKey: key,
    staleTime: 5 * 60_000,
  });
  const pick = useMutation({
    ...optimisticSave<MyColor, string | null>(queryClient, key, (current, color) => ({ ...(current ?? NONE), color })),
    mutationFn: async (color: string | null) => {
      if (isDemo) return;
      const { error } = await client().rpc("set_my_color", { p_color: color?.slice(1).toLowerCase() ?? null });
      if (error) throw new Error(error.message);
    },
  });
  return { ...(query.data ?? NONE), isLoading: query.isLoading, pick: pick.mutateAsync };
}

/** In which color the app shows a nudge of mine. */
export const useMyNudgeColor = () => useMyColor().color ?? NUDGE_COLOR;
