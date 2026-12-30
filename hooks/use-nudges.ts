import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { useAuth } from "@/hooks/use-auth";
import { useDevices } from "@/hooks/use-devices";
import { useMyNudgeColor } from "@/hooks/use-my-color";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import { buildBoardCells, isDayDoneOn, isSimpleBoard } from "@/lib/board";
import { demoNudgeHistory, demoNudges } from "@/lib/community/demo-nudges";
import type { ReportReason } from "@/lib/community/types";
import { arrivesBy, cleanNudge, isOnItsWay, NO_NUDGES, type Nudges, type OpenNudge, type PastNudge, readNudgeHistory, readNudges } from "@/lib/nudges";
import { optimisticSave } from "@/lib/optimistic-save";
import { getSupabaseClient } from "@/lib/supabase";
import type { AddOneDevice } from "@/types/addone";

function client() {
  const supabase = getSupabaseClient();
  if (!supabase) throw new Error("AddOne can’t be reached.");
  return supabase;
}

/** `sent`; or why not: `words`: the filter refused it; `closed`: today is done meanwhile, or they don't take nudges; `first`: I haven't done mine. */
export type NudgeAnswer = "sent" | "first" | "words" | "closed";

/** Only who did theirs can nudge: one of my boards is done today, or its week is complete. */
function didMine(device: AddOneDevice) {
  // By its date: a board without a weekly goal has its days in other places.
  if (isDayDoneOn(device, device.logicalToday)) return true;
  if (isSimpleBoard(device) || device.weeklyTarget <= 0) return false;
  return buildBoardCells(device).slice(0, 7).filter((row) => row[device.today.weekIndex] === "done").length >= device.weeklyTarget;
}

/** Who can be nudged today, and who nudged me. Nothing at all while the server has nudges switched off. */
export function useNudges() {
  const queryClient = useQueryClient();
  const { mode, status, user } = useAuth();
  const { devices } = useDevices();
  const isDemo = mode === "demo";
  const myColor = useMyNudgeColor();
  const key = addOneQueryKeys.nudges(isDemo ? "demo" : user?.id);

  const query = useQuery({
    enabled: isDemo ? devices.length > 0 : mode === "cloud" && status === "signedIn" && Boolean(user),
    queryFn: async (): Promise<Nudges> => {
      if (isDemo) return queryClient.getQueryData<Nudges>(key) ?? demoNudges(devices.find((device) => !didMine(device))?.boardId ?? null);
      const { data, error } = await client().rpc("get_nudges");
      // The server doesn't have them yet.
      if (error?.code === "PGRST202") return NO_NUDGES;
      if (error) throw new Error(error.message);
      return readNudges(data);
    },
    queryKey: key,
    // While a friend's board blinks: until the press there.
    refetchInterval: ({ state }) => (state.data?.sent.some((sent) => isOnItsWay(sent)) ? 4_000 : (state.data?.blinks ?? state.data?.sent)?.length ? 30_000 : state.data?.offline?.length ? 60_000 : 5 * 60_000),
    staleTime: 60_000,
  });

  // A friend's board stops with its day, and a nudge is on its way only for a while, also when the server tells nothing new.
  const [now, setNow] = useState(Date.now);
  const ends = (query.data?.blinks ?? []).flatMap(({ until }) => (until && until > now ? [until] : [])).concat((query.data?.sent ?? []).flatMap((sent) => arrivesBy(sent) ?? []));
  const next = ends.length ? Math.min(...ends) : null;
  useEffect(() => {
    if (next === null) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [next]);

  const send = useMutation({
    networkMode: "always",
    mutationFn: async ({ message, to }: { message: string; to: OpenNudge }): Promise<NudgeAnswer> => {
      if (isDemo) return "sent";
      const { data, error } = await client().rpc("send_nudge", { p_board_id: to.boardId, p_day: to.day, p_message: cleanNudge(message) });
      if (error) throw new Error(error.message);
      const answer = (data as { status?: unknown } | null)?.status;
      return answer === "sent" || answer === "words" || answer === "first" ? answer : "closed";
    },
    onSuccess: (answer, { to }) => {
      if (answer === "words" || answer === "first") return;
      queryClient.setQueryData<Nudges>(key, (current = NO_NUDGES) => ({
        ...current,
        ...(isDemo && answer === "sent" ? { blinks: [...(current.blinks ?? []), { boardId: to.boardId, colors: [myColor] }] } : null),
        open: current.open.filter((open) => open.boardId !== to.boardId),
        sent: answer === "sent" ? [...current.sent, { at: Date.now(), boardId: to.boardId, day: to.day, state: isDemo ? "lit" : "sent", userId: to.userId }] : current.sent,
      }));
      // In whose colors their board blinks now, only the server knows.
      if (answer === "sent" && !isDemo) void queryClient.invalidateQueries({ queryKey: key });
    },
  });

  /** Reports the message itself: it goes along with the report. False: too many reports today. */
  const report = useMutation({
    networkMode: "always",
    mutationFn: async ({ id, reason }: { id: string; reason: ReportReason }) => {
      if (isDemo) return true;
      const { data, error } = await client().rpc("report_nudge", { p_id: id, p_reason: reason });
      if (error) throw new Error(error.message);
      return (data as { status?: unknown } | null)?.status !== "rate_limited";
    },
    onSuccess: (isSent, { id }) => {
      if (!isSent) return;
      queryClient.setQueryData<Nudges>(key, (current) => current && { ...current, received: current.received.filter((nudge) => nudge.id !== id) });
      queryClient.setQueryData<PastNudge[]>(addOneQueryKeys.nudgeHistory(isDemo ? "demo" : user?.id), (current) => current?.filter((nudge) => nudge.id !== id));
    },
  });

  const allow = useMutation({
    ...optimisticSave<Nudges, boolean>(queryClient, key, (current, allowed) => ({ ...(current ?? NO_NUDGES), allowed, ...(allowed ? null : { received: [] }) })),
    mutationFn: async (allowed: boolean) => {
      if (isDemo) return;
      const { error } = await client().rpc("allow_nudges", { p_allowed: allowed });
      if (error) throw new Error(error.message);
    },
  });

  const hideWords = useMutation({
    ...optimisticSave<Nudges, boolean>(queryClient, key, (current, hidesWords) => ({ ...(current ?? NO_NUDGES), hidesWords })),
    mutationFn: async (hidden: boolean) => {
      if (isDemo) return;
      const { error } = await client().rpc("hide_nudge_words", { p_hidden: hidden });
      if (error) throw new Error(error.message);
    },
  });

  // My own boards know it before the server does.
  const canNudge = devices.length > 0 ? devices.some(didMine) : (query.data?.mine ?? true);

  return { allow: allow.mutateAsync, canNudge, hideWords: hideWords.mutateAsync, isLoading: query.isLoading, nudges: query.data ?? NO_NUDGES, refresh: query.refetch, report: report.mutateAsync, send: send.mutateAsync };
}

/** The nudges of the last 30 days, for the page that shows them with the cheers. Read while it is open. */
export function useNudgeHistory() {
  const queryClient = useQueryClient();
  const { mode, user } = useAuth();
  const { isLoading, nudges } = useNudges();
  const isDemo = mode === "demo";
  const key = addOneQueryKeys.nudgeHistory(isDemo ? "demo" : user?.id);
  // One that comes while the page is open is read with the others.
  const waiting = nudges.received.map(({ id }) => id).join();
  const query = useQuery({
    enabled: nudges.available,
    queryFn: async (): Promise<PastNudge[]> => {
      if (isDemo) return queryClient.getQueryData<PastNudge[]>(key) ?? demoNudgeHistory(nudges.received);
      const { data, error } = await client().rpc("get_nudge_history");
      // The server tells only what waits today.
      if (error?.code === "PGRST202") return nudges.received.map((nudge) => ({ ...nudge, at: new Date().toISOString() }));
      if (error) throw new Error(error.message);
      return readNudgeHistory(data);
    },
    queryKey: key,
    staleTime: 60_000,
  });
  const { data, refetch } = query;
  const isBehind = !isDemo && data !== undefined && nudges.received.some(({ id }) => !data.some((nudge) => nudge.id === id));
  useEffect(() => {
    if (isBehind) void refetch();
    // Once for each new one: a server that leaves one out isn't asked again and again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);
  return { error: query.error, history: nudges.available ? (data ?? []) : [], isLoading: isLoading || query.isLoading };
}
