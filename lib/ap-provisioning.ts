import {
  PROVISIONING_PASSWORD_MAX_BYTES,
  PROVISIONING_SSID_MAX_BYTES,
  utf8ByteLength,
} from "@/lib/ap-provisioning-codec";
import { runtimeConfig } from "@/lib/env";
import {
  ApProvisioningDraft,
  ApProvisioningRequest,
  ApProvisioningValidationResult,
} from "@/types/addone";

export const ADDONE_DEVICE_AP_INFO_PATH = "/api/v1/provisioning/info";
export const ADDONE_DEVICE_AP_NETWORKS_PATH = "/api/v1/provisioning/networks";
export const ADDONE_DEVICE_AP_SESSION_PATH = "/api/v1/provisioning/session";

function trimOrEmpty(value: string | null | undefined) {
  return value?.trim() ?? "";
}

/** A typed name loses the space a keyboard adds. A picked one is a network's exact name, also with a space at its end. */
function networkName(draft: ApProvisioningDraft) {
  return draft.isPicked ? draft.wifiSsid : trimOrEmpty(draft.wifiSsid);
}

export function maskProvisioningSecret(secret: string) {
  if (!secret) {
    return "Not set";
  }

  if (secret.length <= 2) {
    return "•".repeat(secret.length);
  }

  return `${"•".repeat(Math.max(secret.length - 2, 0))}${secret.slice(-2)}`;
}

export function buildDeviceApInfoUrl() {
  return `${runtimeConfig.deviceApBaseUrl}${ADDONE_DEVICE_AP_INFO_PATH}`;
}

export function buildDeviceApNetworksUrl() {
  return `${runtimeConfig.deviceApBaseUrl}${ADDONE_DEVICE_AP_NETWORKS_PATH}`;
}

export function buildDeviceApProvisioningEndpoint() {
  return `${runtimeConfig.deviceApBaseUrl}${ADDONE_DEVICE_AP_SESSION_PATH}`;
}

function shortSecretFingerprint(secret: string) {
  let hash = 0;
  for (let index = 0; index < secret.length; index += 1) {
    hash = (hash * 31 + secret.charCodeAt(index)) % 65535;
  }

  return hash.toString(16).padStart(4, "0");
}

export function validateApProvisioningDraft(params: {
  claimToken: string | null;
  draft: ApProvisioningDraft;
  onboardingSessionId: string | null;
}): ApProvisioningValidationResult {
  const errors: ApProvisioningValidationResult["errors"] = {};

  if (!trimOrEmpty(params.onboardingSessionId)) {
    errors.onboardingSessionId = "Start a fresh setup session before provisioning the device.";
  }

  if (!trimOrEmpty(params.claimToken)) {
    errors.claimToken = "This app runtime no longer has the one-time claim token. Start a fresh session.";
  }

  // The board's byte rules (lib/ap-provisioning-codec.ts): bytes, not characters.
  const ssid = networkName(params.draft);
  const ssidBytes = utf8ByteLength(ssid);
  if (!ssid) {
    errors.wifiSsid = "Choose a Wi‑Fi network.";
  } else if (ssidBytes === null || ssidBytes > PROVISIONING_SSID_MAX_BYTES || /[\u0000-\u001f\u007f]/.test(ssid)) {
    errors.wifiSsid = "This Wi-Fi name is too long or has characters the board can't use.";
  }

  const passwordBytes = utf8ByteLength(params.draft.wifiPassword);
  if (passwordBytes === null || passwordBytes > PROVISIONING_PASSWORD_MAX_BYTES) {
    errors.wifiPassword = "Wi-Fi passwords longer than 63 characters are not supported.";
  } else if (/[\u0000-\u001f\u007f]/.test(params.draft.wifiPassword)) {
    errors.wifiPassword = "This Wi-Fi password has characters the board can't use.";
  }

  return {
    errors,
    isValid: Object.keys(errors).length === 0,
  };
}

export function buildApProvisioningRequest(params: {
  claimToken: string | null;
  draft: ApProvisioningDraft;
  hardwareProfileHint?: string | null;
  onboardingSessionId: string | null;
}): ApProvisioningRequest {
  const validation = validateApProvisioningDraft(params);

  if (!validation.isValid) {
    const firstError = Object.values(validation.errors)[0];
    throw new Error(firstError ?? "The AP provisioning payload is incomplete.");
  }

  return {
    endpoint: buildDeviceApProvisioningEndpoint(),
    method: "POST",
    payload: {
      schema_version: 1,
      claim_token: trimOrEmpty(params.claimToken),
      hardware_profile_hint: params.hardwareProfileHint?.trim() || null,
      onboarding_session_id: trimOrEmpty(params.onboardingSessionId),
      wifi_password: params.draft.wifiPassword,
      wifi_ssid: networkName(params.draft),
    },
  };
}

export function describeProvisioningAttemptDebug(draft: ApProvisioningDraft) {
  return {
    passwordFingerprint: shortSecretFingerprint(draft.wifiPassword),
    passwordLength: draft.wifiPassword.length,
    ssid: trimOrEmpty(draft.wifiSsid),
  };
}
