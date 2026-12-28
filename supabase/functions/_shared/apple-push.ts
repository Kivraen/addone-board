import type { Phone } from "./notification-text.ts";

export type AppleKey = { key: string; keyId: string; teamId: string };
export type PushResult = "sent" | "gone" | "failed";

const base64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encode = (value: unknown) => base64Url(new TextEncoder().encode(JSON.stringify(value)));

/** The signed pass that Apple wants with every message. Good for an hour. */
export async function applePass({ key, keyId, teamId }: AppleKey, now = Date.now()) {
  const pem = key.replace(/\\n/g, "\n").replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const signingKey = await crypto.subtle.importKey(
    "pkcs8", Uint8Array.from(atob(pem), (letter) => letter.charCodeAt(0)), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"],
  );
  const text = `${encode({ alg: "ES256", kid: keyId })}.${encode({ iss: teamId, iat: Math.floor(now / 1000) })}`;
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, signingKey, new TextEncoder().encode(text));
  return `${text}.${base64Url(new Uint8Array(signature))}`;
}

/** One message to one phone. Tries again once when Apple has trouble. */
export async function pushToPhone(
  phone: Phone,
  message: { id: string; kind: string; payload: unknown; seconds: number },
  pass: string,
  send: typeof fetch = fetch,
): Promise<{ reason?: string; result: PushResult }> {
  const host = phone.sandbox ? "api.sandbox.push.apple.com" : "api.push.apple.com";
  let reason = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const answer = await send(`https://${host}/3/device/${phone.token}`, {
        method: "POST",
        headers: {
          authorization: `bearer ${pass}`,
          "apns-topic": phone.app,
          "apns-push-type": "alert",
          "apns-priority": message.kind === "week" ? "10" : "5",
          "apns-expiration": String(Math.floor(Date.now() / 1000) + message.seconds),
          // The same id on a second try: Apple shows it once.
          "apns-id": message.id,
          "apns-collapse-id": message.id,
        },
        body: JSON.stringify(message.payload),
        signal: AbortSignal.timeout(10_000),
      });
      if (answer.ok) return { result: "sent" };
      reason = String((await answer.json().catch(() => null))?.reason ?? answer.status);
      if (answer.status === 410 || reason === "BadDeviceToken" || reason === "DeviceTokenNotForTopic") return { reason, result: "gone" };
      if (answer.status < 500 && answer.status !== 429) break;
    } catch (error) {
      reason = error instanceof Error ? error.name : "unreachable";
    }
  }
  return { reason, result: "failed" };
}
