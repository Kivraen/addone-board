import { createClient } from "npm:@supabase/supabase-js@2.121.0";

import { passInUse, pushToWidgets } from "../_shared/apple-push.ts";
import { jsonResponse } from "../_shared/email-utils.ts";
import { serverKey } from "../_shared/server-key.ts";

// Called every minute by the server. The database says whose widgets don't know the news yet: a press, a nudge or a cheer.
const read = (name: string) => Deno.env.get(name)?.trim() ?? "";
const syncToken = read("ADDONE_LIFECYCLE_SYNC_TOKEN");
const apple = { key: read("ADDONE_APPLE_PUSH_KEY"), keyId: read("ADDONE_APPLE_PUSH_KEY_ID"), teamId: read("ADDONE_APPLE_TEAM_ID") };
const supabase = createClient(read("SUPABASE_URL"), serverKey((name) => Deno.env.get(name)), {
  auth: { autoRefreshToken: false, persistSession: false },
});
const AT_ONCE = 20;

Deno.serve(async (request) => {
  if (!syncToken || request.headers.get("x-addone-lifecycle-sync-token") !== syncToken) {
    return jsonResponse({ error: "Unauthorized." }, 401);
  }
  if (!apple.key || !apple.keyId || !apple.teamId) {
    return jsonResponse({ error: "Apple's push key is not configured." }, 500);
  }

  try {
    // Before anything is claimed: a wrong key must not use up what is due.
    const pass = await passInUse(supabase, apple);
    const { data, error } = await supabase.rpc("claim_widget_updates");
    if (error) throw new Error(error.message);
    const phones = (data ?? []) as { app: string; sandbox: boolean; token: string }[];
    const count = { failed: 0, gone: 0, sent: 0 };
    const gone: string[] = [];
    const reasons = new Set<string>();
    for (let start = 0; start < phones.length; start += AT_ONCE) {
      const answers = await Promise.all(phones.slice(start, start + AT_ONCE).map(async (phone) => ({ ...(await pushToWidgets(phone, pass)), token: phone.token })));
      for (const answer of answers) {
        count[answer.result] += 1;
        if (answer.result === "gone") gone.push(answer.token);
        if (answer.reason) reasons.add(answer.reason);
      }
    }
    if (gone.length > 0) await supabase.rpc("drop_widget_tokens", { p_tokens: gone });
    return jsonResponse({ ...count, on: data !== null, reasons: [...reasons] }, count.failed > 0 ? 500 : 200);
  } catch (error) {
    return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, 500);
  }
});
