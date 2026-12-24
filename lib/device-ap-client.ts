import {
  ApProvisioningRequest,
  DeviceApNetworkScanResponse,
  DeviceApProvisioningInfo,
  DeviceApProvisioningResponse,
  DeviceApScannedNetwork,
  SetupFlowFailureCode,
} from "@/types/addone";
import { buildDeviceApInfoUrl, buildDeviceApNetworksUrl } from "@/lib/ap-provisioning";
import { connectionFetch } from "@/lib/connection-fetch";
import { normalizeHardwareUid, normalizeIdentityScheme } from "@/lib/device-session-binding";
import { runtimeConfig } from "@/lib/env";
import {
  type HotspotRequest,
  type HotspotResponse,
  HotspotNetworkError,
} from "@/lib/setup/hotspot-pairing";

export class DeviceApClientError extends Error {
  code: SetupFlowFailureCode;

  constructor(code: SetupFlowFailureCode, message: string) {
    super(message);
    this.code = code;
    this.name = "DeviceApClientError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isProvisioningState(value: unknown): value is DeviceApProvisioningInfo["provisioning_state"] {
  return value === "ready" || value === "busy" || value === "provisioned";
}

function isProvisioningNextStep(value: unknown): value is DeviceApProvisioningResponse["next_step"] {
  return value === "connect_to_cloud" || value === "retry";
}

async function fetchDeviceJson<T>(url: string, init?: RequestInit, options?: { timeoutMs?: number }): Promise<T> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, options?.timeoutMs ?? runtimeConfig.deviceApTimeoutMs);
  const isProvisioningSubmit = (init?.method ?? "GET").toUpperCase() === "POST";
  const disconnectedMessage = "Confirm the phone is still joined to AddOne Wi‑Fi, then try again.";

  try {
    const response = await connectionFetch(url, {
      ...init,
      headers: {
        Accept: "application/json",
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
      signal: controller.signal,
    });

    const rawText = await response.text();
    let data: unknown = null;
    if (rawText) {
      try {
        data = JSON.parse(rawText) as unknown;
      } catch {
        throw new DeviceApClientError(
          isProvisioningSubmit ? "wifi_join_failed" : "ap_not_joined",
          "The AddOne network returned an invalid response. Try again.",
        );
      }
    }

    if (!response.ok) {
      const message =
        isRecord(data) && typeof data.message === "string"
          ? data.message
          : `AddOne AP returned ${response.status}.`;

      throw new DeviceApClientError("wifi_join_failed", message);
    }

    return data as T;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new DeviceApClientError(
        "ap_not_joined",
        "Timed out waiting for the AddOne AP. Confirm the phone is joined to the device Wi-Fi.",
      );
    }

    if (error instanceof DeviceApClientError) {
      throw error;
    }

    if (error instanceof Error && /network request failed|load failed/i.test(error.message)) {
      throw new DeviceApClientError(
        "ap_not_joined",
        disconnectedMessage,
      );
    }

    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

function mapProvisioningInfo(data: unknown): DeviceApProvisioningInfo {
  if (!isRecord(data)) {
    throw new Error("The AddOne AP returned an invalid device info response.");
  }

  if (data.schema_version !== 1) {
    throw new Error("The AddOne AP returned an unsupported provisioning schema.");
  }

  if (typeof data.device_ap_ssid !== "string" || !isProvisioningState(data.provisioning_state)) {
    throw new Error("The AddOne AP device info response is missing required fields.");
  }

  return {
    device_ap_ssid: data.device_ap_ssid,
    failure_code: typeof data.last_failure_reason === "string" && data.last_failure_reason.length > 0 ? "wifi_join_failed" : null,
    firmware_version: typeof data.firmware_version === "string" ? data.firmware_version : null,
    hardware_profile: typeof data.hardware_profile === "string" ? data.hardware_profile : null,
    hardware_uid: normalizeHardwareUid(data.hardware_uid),
    identity_scheme: normalizeIdentityScheme(data.identity_scheme),
    last_failure_reason: typeof data.last_failure_reason === "string" ? data.last_failure_reason : null,
    provisioning_state: data.provisioning_state,
    schema_version: 1,
  };
}

export function mapProvisioningResponse(data: unknown): DeviceApProvisioningResponse {
  if (!isRecord(data)) {
    throw new Error("The AddOne AP returned an invalid provisioning response.");
  }

  if (data.schema_version !== 1) {
    throw new Error("The AddOne AP returned an unsupported provisioning schema.");
  }

  if (typeof data.accepted !== "boolean" || typeof data.reboot_required !== "boolean" || !isProvisioningNextStep(data.next_step)) {
    throw new Error("The AddOne AP provisioning response is missing required fields.");
  }

  return {
    accepted: data.accepted,
    message: typeof data.message === "string" ? data.message : null,
    next_step: data.next_step,
    reboot_required: data.reboot_required,
    schema_version: 1,
  };
}

function mapScannedNetwork(data: unknown): DeviceApScannedNetwork {
  if (!isRecord(data) || typeof data.ssid !== "string" || data.ssid.trim().length === 0) {
    throw new Error("The AddOne AP returned an invalid Wi-Fi network entry.");
  }

  return {
    authMode: typeof data.auth_mode === "string" ? data.auth_mode : null,
    rssi: typeof data.rssi === "number" ? data.rssi : null,
    secure: typeof data.secure === "boolean" ? data.secure : true,
    ssid: data.ssid,
  };
}

function mapNetworkScanResponse(data: unknown): DeviceApNetworkScanResponse {
  if (!isRecord(data) || data.schema_version !== 1 || !Array.isArray(data.networks)) {
    throw new Error("The AddOne AP returned an invalid Wi-Fi scan response.");
  }

  return {
    networks: data.networks.map(mapScannedNetwork),
    schema_version: 1,
  };
}

export async function fetchDeviceApProvisioningInfo() {
  const data = await fetchDeviceJson<unknown>(buildDeviceApInfoUrl(), {
    method: "GET",
  });

  return mapProvisioningInfo(data);
}

export async function fetchDeviceApNetworks() {
  const data = await fetchDeviceJson<unknown>(
    buildDeviceApNetworksUrl(),
    {
      method: "GET",
    },
    {
      timeoutMs: 15_000,
    },
  );

  return mapNetworkScanResponse(data);
}

export async function submitDeviceApProvisioning(request: ApProvisioningRequest) {
  const data = await fetchDeviceJson<unknown>(request.endpoint, {
    body: JSON.stringify(request.payload),
    method: request.method,
  });

  return mapProvisioningResponse(data);
}

// The hotspot transport for the paired setup (lib/setup/hotspot-pairing.ts):
// any HTTP answer resolves as {status, body}; no answer (timeout, dropped
// hotspot) rejects with HotspotNetworkError. It never logs: request and
// answer bodies carry keys, nonces and the sealed setup details.
export async function requestDeviceAp(request: HotspotRequest): Promise<HotspotResponse> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), request.timeoutMs);
  // The controller's signal (cancel, dispose, its own deadline) aborts the fetch too.
  const outer = request.signal;
  const abortFromOuter = () => controller.abort();
  if (outer?.aborted) controller.abort();
  outer?.addEventListener("abort", abortFromOuter);
  const query = request.query
    ? `?${Object.entries(request.query)
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
        .join("&")}`
    : "";
  try {
    const response = await connectionFetch(`${runtimeConfig.deviceApBaseUrl}${request.path}${query}`, {
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      headers: {
        Accept: "application/json",
        ...(request.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      method: request.method,
      signal: controller.signal,
    });
    const rawText = await response.text();
    let body: unknown = null;
    if (rawText) {
      try {
        body = JSON.parse(rawText) as unknown;
      } catch {
        body = null;
      }
    }
    return { body, status: response.status };
  } catch (error) {
    const aborted = error instanceof Error && error.name === "AbortError";
    throw new HotspotNetworkError(aborted && !outer?.aborted ? "timeout" : "network");
  } finally {
    clearTimeout(timeoutId);
    outer?.removeEventListener("abort", abortFromOuter);
  }
}
