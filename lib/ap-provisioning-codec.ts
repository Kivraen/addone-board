// The board's setup payload rules, checked on the phone BEFORE anything is
// sealed: a payload the board refuses after opening it spends the pairing and
// costs the person a replug. Mirrors firmware/src/provisioning_codec.cpp
// (parseProvision) and provisioning_codec.h; the shared cases are in
// tests/fixtures/provisioning-payload-cases.json.
//
// Pure (no Expo imports) so node tests load it as is. lib/ap-provisioning.ts
// uses the same byte rules for the form.

export const PROVISIONING_MAX_PAYLOAD_BYTES = 1024; // kMaxLineBytes, and the session's kMaxPlaintextBytes
export const PROVISIONING_SSID_MAX_BYTES = 32;
export const PROVISIONING_PASSWORD_MAX_BYTES = 63;
export const PROVISIONING_CLAIM_TOKEN_MAX_CHARS = 256;
export const PROVISIONING_PROFILE_HINT_MAX_BYTES = 31;

// The codec's Error names, snake_case.
export type ProvisioningPayloadError =
  | "too_long"
  | "not_json"
  | "bad_schema_version"
  | "claim_token_missing"
  | "claim_token_invalid"
  | "session_id_missing"
  | "session_id_invalid"
  | "ssid_missing"
  | "ssid_invalid"
  | "password_invalid"
  | "profile_hint_invalid";

export type ProvisioningPayloadCheck = { ok: true; json: string } | { error: ProvisioningPayloadError; ok: false };

const KNOWN_FIELDS = new Set([
  "claim_token",
  "hardware_profile_hint",
  "onboarding_session_id",
  "schema_version",
  "wifi_password",
  "wifi_ssid",
]);

const UUID_SHAPE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

// UTF-8 length of a JS string; null when it holds a lone surrogate (the
// serialized JSON would carry a \udXXX escape the codec refuses).
export function utf8ByteLength(text: string): number | null {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return null;
      bytes += 4;
      i += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return null;
    else bytes += 3;
  }
  return bytes;
}

// Bytes below 0x20 or 0x7F (UTF-8 continuation bytes are all >= 0x80).
function hasControlCharacter(text: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(text);
}

function isPrintableAscii(text: string): boolean {
  return /^[ -~]*$/.test(text);
}

function has(payload: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(payload, key);
}

// The board's checks, in the codec's order. Returns the exact JSON to seal
// or send, so what was checked is what goes out.
export function checkProvisioningPayload(payload: unknown): ProvisioningPayloadCheck {
  const fail = (error: ProvisioningPayloadError): ProvisioningPayloadCheck => ({ error, ok: false });
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return fail("not_json");
  let json: string;
  let p: Record<string, unknown>;
  try {
    json = JSON.stringify(payload);
    // Checked as the board will read it (undefined members dropped, and so on).
    p = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return fail("not_json");
  }
  if ((utf8ByteLength(json) ?? Infinity) > PROVISIONING_MAX_PAYLOAD_BYTES) return fail("too_long");
  // The codec ignores unknown fields; the app sends none, so any is a bug here.
  for (const key of Object.keys(p)) if (!KNOWN_FIELDS.has(key)) return fail("not_json");

  if (p.schema_version !== 1) return fail("bad_schema_version");

  const claim = p.claim_token;
  if (has(p, "claim_token") && typeof claim !== "string") return fail("claim_token_invalid");
  if (typeof claim !== "string" || claim.length === 0) return fail("claim_token_missing");
  if (claim.length > PROVISIONING_CLAIM_TOKEN_MAX_CHARS) return fail("claim_token_invalid");
  if (!isPrintableAscii(claim) || claim.startsWith(" ") || claim.endsWith(" ")) return fail("claim_token_invalid");

  const sessionId = p.onboarding_session_id;
  if (has(p, "onboarding_session_id") && typeof sessionId !== "string") return fail("session_id_invalid");
  if (typeof sessionId !== "string" || sessionId.length === 0) return fail("session_id_missing");
  if (!UUID_SHAPE.test(sessionId)) return fail("session_id_invalid");

  const ssid = p.wifi_ssid;
  if (has(p, "wifi_ssid") && typeof ssid !== "string") return fail("ssid_invalid");
  if (typeof ssid !== "string" || ssid.length === 0) return fail("ssid_missing");
  const ssidBytes = utf8ByteLength(ssid);
  if (ssidBytes === null || ssidBytes > PROVISIONING_SSID_MAX_BYTES || hasControlCharacter(ssid)) {
    return fail("ssid_invalid");
  }

  // Absent is allowed (an open network); present must be a string.
  if (has(p, "wifi_password")) {
    const password = p.wifi_password;
    if (typeof password !== "string") return fail("password_invalid");
    const passwordBytes = utf8ByteLength(password);
    if (passwordBytes === null || passwordBytes > PROVISIONING_PASSWORD_MAX_BYTES || hasControlCharacter(password)) {
      return fail("password_invalid");
    }
  }

  // Absent or null is "not sent".
  const hint = p.hardware_profile_hint;
  if (has(p, "hardware_profile_hint") && hint !== null) {
    if (typeof hint !== "string" || hint.length > PROVISIONING_PROFILE_HINT_MAX_BYTES || !isPrintableAscii(hint)) {
      return fail("profile_hint_invalid");
    }
  }
  return { json, ok: true };
}
