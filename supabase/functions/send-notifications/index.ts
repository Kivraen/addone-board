import { createClient } from "npm:@supabase/supabase-js@2.121.0";

import { applePass, pushToPhone } from "../_shared/apple-push.ts";
import { jsonResponse } from "../_shared/email-utils.ts";
import { applePayload, type Claimed, validFor } from "../_shared/notification-text.ts";
import { serverKey } from "../_shared/server-key.ts";

// Called every few minutes by the server. The database says what is due and never says it twice.
const read = (name: string) => Deno.env.get(name)?.trim() ?? "";
const syncToken = read("ADDONE_LIFECYCLE_SYNC_TOKEN");
const apple = { key: read("ADDONE_APPLE_PUSH_KEY"), keyId: read("ADDONE_APPLE_PUSH_KEY_ID"), teamId: read("ADDONE_APPLE_TEAM_ID") };
const supabase = createClient(read("SUPABASE_URL"), serverKey((name) => Deno.env.get(name)), {
  auth: { autoRefreshToken: false, persistSession: false },
});
const AT_ONCE = 20;

/** One pass for all runs of 40 minutes: Apple allows a new one every 20 minutes at most. */
async function passInUse() {
  const kept = await supabase.rpc("get_notification_pass", { p_key_id: apple.keyId });
  if (kept.error) throw new Error(kept.error.message);
  if (typeof kept.data === "string") return kept.data;
  const pass = await applePass(apple);
  const { error } = await supabase.rpc("keep_notification_pass", { p_key_id: apple.keyId, p_pass: pass });
  if (error) throw new Error(error.message);
  return pass;
}

Deno.serve(async (request) => {
  if (!syncToken || request.headers.get("x-addone-lifecycle-sync-token") !== syncToken) {
    return jsonResponse({ error: "Unauthorized." }, 401);
  }
  if (!apple.key || !apple.keyId || !apple.teamId) {
    return jsonResponse({ error: "Apple's push key is not configured." }, 500);
  }

  try {
    // Boards that wait for a cheer have their turn here, too. Null: cheers are off. Trouble with them holds no message back.
    const cheers = await supabase.rpc("play_waiting_cheers");
    if (cheers.error) console.error("play_waiting_cheers", cheers.error.message);

    // Before anything is claimed: a wrong key must not use up what is due.
    const pass = await passInUse();
    const { data, error } = await supabase.rpc("claim_notifications");
    if (error) throw new Error(error.message);

    const jobs = ((data ?? []) as Claimed[]).flatMap((claimed) =>
      claimed.phones.map((phone) => ({
        message: { id: claimed.id, kind: claimed.kind, payload: applePayload(claimed, typeof cheers.data === "number"), seconds: validFor(claimed.kind) },
        phone,
      })),
    );
    const count = { failed: 0, gone: 0, sent: 0 };
    const gone: string[] = [];
    const reasons = new Set<string>();
    for (let start = 0; start < jobs.length; start += AT_ONCE) {
      const answers = await Promise.all(jobs.slice(start, start + AT_ONCE).map(async (job) => ({ ...(await pushToPhone(job.phone, job.message, pass)), token: job.phone.token })));
      for (const answer of answers) {
        count[answer.result] += 1;
        if (answer.result === "gone") gone.push(answer.token);
        if (answer.reason) reasons.add(answer.reason);
      }
    }
    if (gone.length > 0) await supabase.rpc("drop_notification_phones", { p_tokens: gone });
    return jsonResponse({ ...count, cheers: cheers.data ?? null, reasons: [...reasons] }, count.failed > 0 ? 500 : 200);
  } catch (error) {
    return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, 500);
  }
});
