// A demo board, flasher and cloud in memory: the page's `?fake=board` mode and
// the tests. Same interfaces as the real adapters; no I/O, no timers unless the
// caller's scheduler adds them. Never stores or logs the Wi-Fi password.

import { validateWifiEntry } from "../machine";
import { BOARD_REASONS } from "../types";
import type { LocalSettings } from "../local";
import type {
  BoardEvent,
  BoardInfo,
  BoardLink,
  FirmwareRelease,
  Flasher,
  FlashPlan,
  ProbeResult,
  ProvisionAck,
  ProvisionPayload,
  ScannedNetwork,
  SessionStatus,
  SetupCloud,
  SetupFlowKind,
} from "../types";

export interface DemoNetwork extends ScannedNetwork {
  // The password the demo router accepts ("" for an open network).
  password: string;
}

export interface DemoOptions {
  // What the cloud answers to the claim. Default "claimed".
  claimAnswer?: "claimed" | "owned_by_other_account";
  // Firmware already on the board; null for a bare, erased chip.
  firmwareVersion?: string | null;
  hardwareUid?: string;
  networks?: DemoNetwork[];
  // The release the demo flasher writes (its version becomes the board's).
  release?: FirmwareRelease | null;
  // Runs board events later. Default: a microtask.
  schedule?: (run: () => void) => void;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DEMO_NETWORKS: DemoNetwork[] = [
  { auth_mode: "wpa2_psk", password: "demo-password", rssi: -48, secure: true, ssid: "Demo Home" },
  { auth_mode: "open", password: "", rssi: -70, secure: false, ssid: "Demo Cafe" },
];

export interface DemoSetup {
  cloud: SetupCloud;
  flasher: Flasher;
  link: BoardLink;
  // What the fake board holds now, for the page's debug panel and tests.
  readonly world: {
    claimedSessions: string[];
    erased: boolean;
    firmwareVersion: string | null;
    provisionCount: number;
    local: LocalSettings | null;
    savedSsid: string | null;
  };
}

export function createDemoSetup(options: DemoOptions = {}): DemoSetup {
  const schedule = options.schedule ?? ((run: () => void) => queueMicrotask(run));
  const networks = options.networks ?? DEMO_NETWORKS;
  const hardwareUid = options.hardwareUid ?? "AK_0123456789ABCDEF01234567";
  const claimAnswer = options.claimAnswer ?? "claimed";
  const world = {
    claimedSessions: [] as string[],
    erased: options.firmwareVersion === null,
    local: null as LocalSettings | null,
    firmwareVersion: options.firmwareVersion === undefined ? null : options.firmwareVersion,
    provisionCount: 0,
    savedSsid: null as string | null,
  };
  const listeners = new Set<(event: BoardEvent) => void>();
  const sessionWatchers = new Map<string, Set<(status: SessionStatus) => void>>();
  const sessions = new Map<string, { bound: string | null; claimToken: string; status: SessionStatus }>();
  let pending: ProvisionPayload | null = null;
  let sessionCounter = 0;
  let open = false;

  const emit = (event: BoardEvent) => {
    schedule(() => {
      for (const listener of [...listeners]) listener(event);
    });
  };

  const setSession = (sessionId: string, status: SessionStatus) => {
    const session = sessions.get(sessionId);
    if (!session) return;
    session.status = status;
    schedule(() => {
      for (const watcher of [...(sessionWatchers.get(sessionId) ?? [])]) watcher(status);
    });
  };

  const info = (): BoardInfo => ({
    firmware_version: world.firmwareVersion,
    hardware_profile: "addone-v1",
    hardware_uid: world.firmwareVersion ? hardwareUid : null,
    has_operating_token: world.claimedSessions.length > 0,
    identity_env: "prod",
    identity_scheme: world.firmwareVersion ? "hmac-sha256-v1" : "none",
    identity_state: world.firmwareVersion ? "ready" : "none",
    pending_claim: pending !== null,
    protocol: 1,
    provisioning_state: pending ? "busy" : "ready",
    ready_for_tracking: world.claimedSessions.length > 0,
    wifi_connected: world.savedSsid !== null,
  });

  const link: BoardLink = {
    kind: "demo",
    async cancel() {
      pending = null;
      emit({ event: "reverted", reason: BOARD_REASONS.cancelled });
    },
    async close() {
      open = false;
    },
    onEvent(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    async open() {
      if (!world.firmwareVersion) {
        throw new Error("No AddOne firmware on the demo board.");
      }
      open = true;
      return info();
    },
    async provision(payload: ProvisionPayload): Promise<ProvisionAck> {
      if (!open) throw new Error("Demo link is closed.");
      if (
        payload.schema_version !== 1 ||
        !UUID_PATTERN.test(payload.onboarding_session_id) ||
        payload.claim_token.length === 0 ||
        payload.claim_token.length > 256 ||
        validateWifiEntry(payload.wifi_ssid, payload.wifi_password) !== null
      ) {
        return { accepted: false, message: "Provisioning payload invalid.", next_step: "retry" };
      }
      world.provisionCount += 1;
      pending = { ...payload };
      const attempt = pending;
      emit({ event: "wifi_connecting" });
      const network = networks.find((candidate) => candidate.ssid === payload.wifi_ssid);
      if (!network || network.password !== payload.wifi_password) {
        pending = null;
        emit({ event: "wifi_failed", final: true, reason: network ? BOARD_REASONS.wrongPassword : "not_found" });
        emit({ event: "reverted" });
        return { accepted: true, message: "Provisioning accepted.", next_step: "connect_to_cloud" };
      }
      emit({ event: "wifi_connected" });
      schedule(() => {
        if (pending !== attempt) return; // cancelled or replaced meanwhile
        pending = null;
        const session = sessions.get(attempt.onboarding_session_id);
        const valid = session && session.claimToken === attempt.claim_token && session.bound === hardwareUid;
        if (claimAnswer === "claimed" && valid) {
          world.savedSsid = attempt.wifi_ssid;
          world.claimedSessions.push(attempt.onboarding_session_id);
          emit({ event: "claimed" });
          setSession(attempt.onboarding_session_id, { status: "claimed" });
        } else {
          const reason = valid ? claimAnswer : "session_not_bound";
          emit({ event: "claim_failed", final: true, reason });
          emit({ event: "reverted" });
          setSession(attempt.onboarding_session_id, {
            lastError: reason === "owned_by_other_account" ? "This board belongs to another account." : reason,
            status: "failed",
          });
        }
      });
      return { accepted: true, message: "Provisioning accepted.", next_step: "connect_to_cloud" };
    },
    async setUpLocally(settings: LocalSettings) {
      if (!open) throw new Error("Demo link is closed.");
      world.local = settings;
      return { keepsTime: true };
    },
    async readHome() {
      return null;
    },
    async scanNetworks() {
      return networks.map(({ auth_mode, rssi, secure, ssid }) => ({ auth_mode, rssi, secure, ssid }));
    },
  };

  const flasher: Flasher = {
    async flash(plan: FlashPlan, choice: { erase: boolean }, onProgress: (fraction: number) => void) {
      plan.parts.forEach((_, index) => onProgress((index + 1) / plan.parts.length));
      if (choice.erase) {
        world.claimedSessions = [];
        world.savedSsid = null;
      }
      world.erased = false;
      world.firmwareVersion = plan.releaseVersion;
    },
    async probe(): Promise<ProbeResult> {
      const release = options.release;
      const blank = world.erased || !world.firmwareVersion;
      const table = new Uint8Array(0xc00).fill(0xff);
      if (release && !blank) table.set(release.partitionTable);
      return {
        chipId: "demo",
        bootLines: world.firmwareVersion ? [`AddOne firmware ${world.firmwareVersion}`] : ["ets Jun  8 2016 00:22:57"],
        info: world.firmwareVersion ? info() : null,
        partitionTable: table,
        partitionTableReread: table.slice(),
        storage: (() => {
          const storage = new Uint8Array(0x5000).fill(0xff);
          if (!blank) storage[0x1000] = 0xfe; // a used page, not the first one
          return storage;
        })(),
      };
    },
  };

  const cloud: SetupCloud = {
    async bind(sessionId: string, uid: string) {
      const session = sessions.get(sessionId);
      if (!session) throw new Error("onboarding session not found");
      if (session.bound && session.bound !== uid) throw new Error("already bound to another board");
      session.bound = uid;
    },
    async createSession(_flow: SetupFlowKind) {
      sessionCounter += 1;
      const sessionId = `00000000-0000-4000-8000-${sessionCounter.toString(16).padStart(12, "0")}`;
      const claimToken = `demo_claim_${sessionCounter}`;
      sessions.set(sessionId, { bound: null, claimToken, status: { status: "pending" } });
      return { claimToken, sessionId };
    },
    async markWaiting(sessionId: string) {
      const session = sessions.get(sessionId);
      if (session && session.status.status === "pending") session.status = { status: "awaiting_cloud" };
    },
    watchSession(sessionId: string, cb: (status: SessionStatus) => void) {
      const watchers = sessionWatchers.get(sessionId) ?? new Set();
      watchers.add(cb);
      sessionWatchers.set(sessionId, watchers);
      return () => watchers.delete(cb);
    },
  };

  return { cloud, flasher, link, world };
}
