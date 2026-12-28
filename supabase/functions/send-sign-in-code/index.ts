import { jsonResponse } from "../_shared/email-utils.ts";
import { hookAnswer, type HookBody, mailFor, NOT_SENT, sendCode, signedByAuth } from "../_shared/sign-in-code.ts";

// Supabase Auth calls this for every sign-in code once it is set as the Send Email hook
// (Authentication, Hooks). Switched off there, Auth sends through its own mail settings again.

const hookSecret = Deno.env.get("ADDONE_SIGN_IN_HOOK_SECRET")?.trim() ?? "";
const settings = {
  brevoKey: Deno.env.get("BREVO_API_KEY")?.trim() ?? "",
  from: { email: Deno.env.get("ADDONE_SIGN_IN_FROM_EMAIL")?.trim() ?? "", name: "AddOne" },
  resendKey: Deno.env.get("ADDONE_SIGN_IN_RESEND_KEY")?.trim() ?? "",
};

Deno.serve(async (request) => {
  const body = await request.text();
  if (!(await signedByAuth(body, request.headers, hookSecret))) {
    return jsonResponse({ error: { http_code: 401, message: "Not signed." } }, 401);
  }
  const mail = mailFor(JSON.parse(body) as HookBody);
  if (!mail || !settings.from.email) {
    console.error(mail ? "no sender address set" : "not a sign-in code");
    return jsonResponse(hookAnswer(NOT_SENT));
  }
  return jsonResponse(hookAnswer(await sendCode(mail, settings)));
});
