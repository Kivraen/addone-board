import type { ProblemDetails } from "@/lib/problem-report-core";
import { getSupabaseClient } from "@/lib/supabase";

/** "limit": the most for one day. Throws when it could not be sent. */
export async function sendProblemReport(message: string, details: ProblemDetails): Promise<"ok" | "limit"> {
  const supabase = getSupabaseClient();
  if (!supabase) throw new Error("Not connected to a server.");
  const { data, error } = await supabase.rpc("send_problem_report", { p_message: message.trim(), p_details: { ...details } });
  if (error) throw new Error(error.message);
  return (data as { status?: string } | null)?.status === "ok" ? "ok" : "limit";
}
