// Which browsers can set a board up over USB (design 5.3). Pure: give it what
// the page sees, it says what to show.

export type SupportVerdict =
  | "ok"
  | "ok_android" // Web Serial works, but USB setup from Android is not tested yet
  | "insecure" // the page is not on https or localhost
  | "ios" // iPhone or iPad: no browser there has Web Serial
  | "firefox_old" // Firefox before 151
  | "no_serial"; // Safari, or another browser without Web Serial

export interface BrowserFacts {
  hasSerial: boolean;
  isSecureContext: boolean;
  maxTouchPoints?: number;
  platform?: string;
  userAgent: string;
}

export function checkBrowser(facts: BrowserFacts): SupportVerdict {
  const ua = facts.userAgent;
  // iPadOS reports itself as a Mac; touch points tell them apart.
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && (facts.maxTouchPoints ?? 0) > 1);
  if (ios) return "ios";
  if (!facts.isSecureContext) return "insecure";
  if (facts.hasSerial) return /Android/.test(ua) ? "ok_android" : "ok";
  const firefox = /Firefox\/(\d+)/.exec(ua);
  if (firefox && Number(firefox[1]) < 151) return "firefox_old";
  return "no_serial";
}

export function isSupported(verdict: SupportVerdict): boolean {
  return verdict === "ok" || verdict === "ok_android";
}
