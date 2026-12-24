import type { Probe } from "./status-email.ts";

const TRIES = 3;
const PAUSE_MS = 15_000;
const LIMIT_MS = 10_000;

type Tools = {
  connect: (host: string, port: number) => Promise<void>;
  fetch: typeof fetch;
  pause: (ms: number) => Promise<unknown>;
};

const TOOLS: Tools = {
  connect: async (hostname, port) => {
    const attempt = Deno.connect({ hostname, port });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("no answer in 10 seconds")), LIMIT_MS);
      });
      (await Promise.race([attempt, limit])).close();
    } catch (error) {
      // One that still opens later must not stay open.
      attempt.then((late) => late.close(), () => {});
      throw error;
    } finally {
      clearTimeout(timer);
    }
  },
  fetch: (...args) => fetch(...args),
  pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

async function probeOnce(address: URL, tools: Tools) {
  if (address.protocol === "tcp:") {
    await tools.connect(address.hostname, Number(address.port));
    return;
  }
  const response = await tools.fetch(address, { cache: "no-store", signal: AbortSignal.timeout(LIMIT_MS) });
  const page = await response.text();
  if (!response.ok) throw new Error(`answered ${response.status}`);
  // A hosting company's own page also answers 200.
  if (!page.includes("AddOne")) throw new Error("answered with another page");
}

/** Three tries, so that one lost packet is no alarm. */
export async function probeAll(entries: string[], tools: Tools = TOOLS): Promise<Probe[]> {
  return Promise.all(
    entries.map(async (entry) => {
      const cut = entry.indexOf("=");
      const name = entry.slice(0, Math.max(cut, 0)).trim() || entry;
      let why = "";
      for (let attempt = 1; attempt <= TRIES; attempt += 1) {
        try {
          await probeOnce(new URL(entry.slice(cut + 1).trim()), tools);
          return { name, ok: true };
        } catch (error) {
          why = (error instanceof Error ? error.message : String(error)).slice(0, 200);
          if (attempt < TRIES) await tools.pause(PAUSE_MS);
        }
      }
      return { name, ok: false, why };
    }),
  );
}

/** Makes the monitor in Sentry when it is not there yet. Two missing hours in a row count as a failure. */
const MONITOR = {
  checkin_margin: 30,
  failure_issue_threshold: 2,
  max_runtime: 10,
  recovery_threshold: 1,
  schedule: { type: "crontab", value: "32 * * * *" },
  timezone: "UTC",
};

export async function checkIn(url: string, status: "error" | "ok", tools: Pick<Tools, "fetch"> = TOOLS) {
  if (!url) return "off";
  try {
    const response = await tools.fetch(url, {
      body: JSON.stringify({ monitor_config: MONITOR, status }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
      signal: AbortSignal.timeout(LIMIT_MS),
    });
    await response.body?.cancel();
    return response.ok ? "told" : `refused with ${response.status}`;
  } catch {
    // Its silence is what the monitor is there to notice.
    return "not reached";
  }
}
