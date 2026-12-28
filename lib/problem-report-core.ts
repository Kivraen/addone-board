// What "Report a problem" sends. Pure: tested in tests/problem-report.test.mjs.

export const PROBLEM_MESSAGE_MAX = 2000;

export interface ProblemDetails {
  app: string;
  device: string;
  screen?: string;
  last_error?: string;
  boards?: string;
}

export function problemDetails(input: {
  appVersion: string;
  build?: string | null;
  device: string;
  failure: { message: string; screen: string } | null;
  boards: { firmwareVersion?: string | null; inApp?: boolean; isLive: boolean }[];
}): ProblemDetails {
  return {
    app: input.build ? `${input.appVersion} (${input.build})` : input.appVersion,
    device: input.device.slice(0, 300),
    ...(input.failure ? { last_error: input.failure.message, screen: input.failure.screen } : {}),
    // Only the version and whether it is online: no names, no ids.
    ...(input.boards.length > 0
      ? { boards: input.boards.map((board) => (board.inApp ? "in the app" : `${board.firmwareVersion || "unknown"} ${board.isLive ? "online" : "offline"}`)).join(", ") }
      : {}),
  };
}

export function problemMail(address: string, message: string, details: ProblemDetails) {
  const lines = [message.trim() || "What I did, what I saw and what I expected:\n\n", "", "--", ...Object.entries(details).map(([key, value]) => `${key.replace("_", " ")}: ${value}`)];
  return `mailto:${address}?subject=${encodeURIComponent("AddOne problem report")}&body=${encodeURIComponent(lines.join("\n"))}`;
}
