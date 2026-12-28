/**
 * Mails the sign-in code. Two mail services, one after the other: when the first has no mails
 * left for today, or doesn't answer, the second sends the code.
 *
 * Supabase Auth waits 5 seconds for all of it, and the function may have to wake up first,
 * so every request has its own short limit: 3.7 seconds together.
 * Nothing here logs an address or a code.
 */

export const FIRST_MS = 1_500;
export const LEFT_MS = 600;
export const SECOND_MS = 1_600;
// The second service also sends status mails and problem reports. These stay free for them.
export const KEPT_FOR_OTHER_MAILS = 20;

/** The app and the setup page know this sentence and show the hour in the reader's own time. App versions before that show it as it is, because it names AddOne. */
export const USED_UP_TODAY = "AddOne has sent all its sign-in codes for today. Try again after 00:00 UTC.";
export const USED_UP_LONGER = "AddOne can’t send more sign-in codes today. Try again tomorrow.";
export const NOT_SENT = "AddOne couldn’t send the code. Try again in a few minutes.";

export interface HookBody {
  email_data: { email_action_type: string; token: string; token_new?: string };
  user: { email?: string; new_email?: string };
}

export interface Mail {
  code: string;
  to: string;
}

export interface MailSettings {
  brevoKey: string;
  fetch?: typeof fetch;
  from: { email: string; name: string };
  resendKey: string;
}

type Outcome = "sent" | "used_up_today" | "used_up_longer" | "failed";

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (sign) => `&#${sign.charCodeAt(0)};`);

/** The same mail as supabase/templates/confirmation.html, which is used when this function is off. */
export function mailContent(code: string) {
  const safe = escapeHtml(code);
  return {
    html: `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f6f5f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1d1d1b;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:16px;">
      <tr>
        <td style="padding:32px;">
          <p style="margin:0 0 8px;font-size:18px;font-weight:600;">Your AddOne sign-in code</p>
          <p style="margin:0 0 24px;font-size:15px;line-height:1.5;">Enter this code in the AddOne app to finish signing in.</p>
          <p style="margin:0 0 24px;font-size:32px;font-weight:700;letter-spacing:8px;">${safe}</p>
          <p style="margin:0;font-size:13px;line-height:1.5;color:#6b6a66;">The code expires in 10 minutes. If you did not try to sign in to AddOne, you can ignore this email.</p>
        </td>
      </tr>
    </table>
  </body>
</html>
`,
    subject: "Your AddOne sign-in code",
    text: `Your AddOne sign-in code: ${code}\n\nThe code expires in 10 minutes. If you did not try to sign in to AddOne, you can ignore this email.\n`,
  };
}

/** Only codes for signing in. AddOne has no passwords, invitations or change of address, so anything else is a mistake and must not pass quietly. */
export function mailFor(body: HookBody): Mail | null {
  const type = body?.email_data?.email_action_type;
  const code = body?.email_data?.token;
  const to = body?.user?.email;
  if (!["email", "magiclink", "signup"].includes(type) || !code || !to) return null;
  return { code, to };
}

async function withResend(mail: Mail, settings: MailSettings): Promise<Outcome> {
  const response = await (settings.fetch ?? fetch)("https://api.resend.com/emails", {
    body: JSON.stringify({ from: `${settings.from.name} <${settings.from.email}>`, to: [mail.to], ...mailContent(mail.code) }),
    headers: { Authorization: `Bearer ${settings.resendKey}`, "Content-Type": "application/json" },
    method: "POST",
    signal: AbortSignal.timeout(FIRST_MS),
  });
  const answer = (await response.json().catch(() => null)) as { name?: string } | null;
  if (response.ok) return "sent";
  if (answer?.name === "daily_quota_exceeded") return "used_up_today";
  if (answer?.name === "monthly_quota_exceeded") return "used_up_longer";
  console.error(`first mail service: ${response.status} ${answer?.name ?? ""}`);
  return "failed";
}

/** Above its daily limit Brevo accepts a mail and sends it much later, when the code is no longer good. So look first. */
async function brevoHasRoom(settings: MailSettings) {
  try {
    const response = await (settings.fetch ?? fetch)("https://api.brevo.com/v3/account", {
      headers: { Accept: "application/json", "api-key": settings.brevoKey },
      signal: AbortSignal.timeout(LEFT_MS),
    });
    const { plan } = (await response.json()) as { plan?: { credits?: number; type?: string }[] };
    const free = plan?.find((part) => part.type === "free");
    return typeof free?.credits !== "number" || free.credits > KEPT_FOR_OTHER_MAILS;
  } catch {
    // Not known: a try is better than no code.
    return true;
  }
}

async function withBrevo(mail: Mail, settings: MailSettings): Promise<Outcome> {
  if (!(await brevoHasRoom(settings))) return "used_up_today";
  const { html, subject, text } = mailContent(mail.code);
  const response = await (settings.fetch ?? fetch)("https://api.brevo.com/v3/smtp/email", {
    body: JSON.stringify({ htmlContent: html, sender: settings.from, subject, tags: ["addone_sign_in"], textContent: text, to: [{ email: mail.to }] }),
    headers: { Accept: "application/json", "Content-Type": "application/json", "api-key": settings.brevoKey },
    method: "POST",
    signal: AbortSignal.timeout(SECOND_MS),
  });
  if (response.ok) return "sent";
  console.error(`second mail service: ${response.status}`);
  return "failed";
}

/** null when the code is on its way, otherwise the sentence for the person. */
export async function sendCode(mail: Mail, settings: MailSettings): Promise<string | null> {
  const attempt = async (name: string, send: () => Promise<Outcome>): Promise<Outcome> => {
    try {
      return await send();
    } catch (error) {
      console.error(`${name} mail service: ${error instanceof Error ? error.name : "no answer"}`);
      return "failed";
    }
  };
  const first = settings.resendKey ? await attempt("first", () => withResend(mail, settings)) : "failed";
  if (first === "sent") return null;
  const second = settings.brevoKey ? await attempt("second", () => withBrevo(mail, settings)) : "failed";
  if (second === "sent") return null;
  if (first === "used_up_today") return USED_UP_TODAY;
  return first === "used_up_longer" || second === "used_up_today" ? USED_UP_LONGER : NOT_SENT;
}

const encoder = new TextEncoder();
// A signed request older than this is refused, so a copied one can't be sent again later.
const SIGNATURE_AGE_S = 300;

/** Whether Supabase Auth signed this request (standardwebhooks.com). The secret looks like "v1,whsec_<base64>". */
export async function signedByAuth(body: string, headers: Headers, secret: string, now = Date.now()) {
  const id = headers.get("webhook-id");
  const at = headers.get("webhook-timestamp");
  const signatures = headers.get("webhook-signature");
  const key = secret.replace(/^v1,/, "").replace(/^whsec_/, "");
  if (!id || !at || !signatures || !key || !(Math.abs(now / 1000 - Number(at)) <= SIGNATURE_AGE_S)) return false;
  try {
    const bytes = (text: string) => Uint8Array.from(atob(text), (sign) => sign.charCodeAt(0));
    const hmac = await crypto.subtle.importKey("raw", bytes(key), { hash: "SHA-256", name: "HMAC" }, false, ["verify"]);
    for (const signature of signatures.split(" ")) {
      const [version, value] = signature.split(",");
      if (version === "v1" && value && (await crypto.subtle.verify("HMAC", hmac, bytes(value), encoder.encode(`${id}.${at}.${body}`)))) return true;
    }
  } catch {
    // Not base64: not signed.
  }
  return false;
}

/** Auth passes `message` on to the app only from an answer with status 200, and asks again by itself after a 429 or 503. */
export function hookAnswer(problem: string | null) {
  return problem ? { error: { http_code: 429, message: problem } } : {};
}
