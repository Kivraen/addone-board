import { createClient } from "npm:@supabase/supabase-js@2.121.0";

import { jsonResponse } from "../_shared/email-utils.ts";
import { serverKey } from "../_shared/server-key.ts";
import { readQuestion } from "../_shared/widget-question.ts";
// Made from the app's own code: node tools/build-widget-content.mjs
import { widgetMoments } from "../_shared/widget-moments.js";

// Asked by the Home Screen widgets themselves, with the key the app gave them. It opens what they show and nothing else.
const supabase = createClient(Deno.env.get("SUPABASE_URL") ?? "", serverKey((name) => Deno.env.get(name)), {
  auth: { autoRefreshToken: false, persistSession: false },
});

Deno.serve(async (request) => {
  if (request.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);
  const question = readQuestion(await request.text().catch(() => ""));
  if (!question) return jsonResponse({ error: "Bad request." }, 400);

  try {
    const { data, error } = await supabase.rpc("read_widget", { p_key: question.key, p_token: question.token });
    if (error) throw new Error(error.message);
    if (!data) {
      // Switched off, the widget goes on with what the app left. After its sign-in ended it shows nothing.
      const { data: ended, error: unknown } = await supabase.rpc("widget_sign_in_ended", { p_key: question.key });
      if (unknown) throw new Error(unknown.message);
      return jsonResponse({ ended: ended === true, error: "Unauthorized." }, 401);
    }
    return jsonResponse({ moments: widgetMoments(data, question.boards, new Date()) });
  } catch (error) {
    console.error("widget-content", error instanceof Error ? error.message : String(error));
    return jsonResponse({ error: "Not now." }, 500);
  }
});
