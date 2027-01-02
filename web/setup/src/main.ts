// The setup page: a thin view over lib/setup/run.ts. State in, events out.
// Setup rules live in lib/setup (machine, firmware plan); this file only maps
// a snapshot to the screen and clicks to runner calls. Sign-in runs here,
// outside the machine, and reports SIGNED_IN / SIGNED_OUT to it.
//
// Secrets: the Wi-Fi password is read from its field on submit, handed to the
// runner and the field cleared; the one-time code likewise. Neither is put in
// any status text or live region. The sign-in tokens stay in supabase-lite.ts.
//
// The habit name is the user's own text: it goes into the page as text nodes only.

import { checkNames, NAME_PROBLEMS, normalizeHandleInput, validateHandle } from "@/lib/community/rules";
import { examplePort, PORT_WINDOW, portRequest, portWindowTitle } from "./port-window";
import { createUsbSetup, usbFaultOf } from "../../../lib/setup/adapters/usb";
import type { SerialPortLike } from "../../../lib/setup/adapters/usb";
import { createSetupCloud } from "../../../lib/setup/cloud";
import { DEFAULT_SETUP_HABIT, DEFAULT_WEEKLY_TARGET, HABIT_NAME_MAX_LENGTH, habitEntryMessage, habitMode } from "../../../lib/setup/habit";
import type { HabitDraft, HabitField, HabitMode } from "../../../lib/setup/habit";
import { canReplaceOwnFirmware } from "../../../lib/setup/firmware-plan";
import { canSetUpLocally } from "../../../lib/setup/local";
import type { LocalField } from "../../../lib/setup/local";
import { boardIsSetUp, suggestedHabit, TEST_PRESSES, testPassed } from "../../../lib/setup/machine";
import { createSetupRunner } from "../../../lib/setup/run";
import type { RunnerSnapshot, SetupRunner } from "../../../lib/setup/run";
import type { BoardEvent, FirmwarePart, FirmwareRelease, FlashPlan, HomeInfo } from "../../../lib/setup/types";
import { checkBrowser, isSupported } from "./browser-support";
import type { SupportVerdict } from "./browser-support";
import {
  ANDROID_NOTE,
  APP_PART,
  FINISHED_BOARD,
  HELP,
  helpMail,
  BACK_TO_APP,
  BAND_HINT,
  BOARD_CAPTIONS,
  BOARD_PANEL_LABEL,
  CANCELLED_NOTE,
  DRIVER_HINT,
  CHOICE_ERRORS,
  ERASE_EXPLAINED,
  ERASE_FOREIGN,
  ERASE_OWN,
  failureMessage,
  HABIT_MODES,
  DAYS_STEP,
  HABIT_STEP,
  HOME_STEP,
  homeErrorMessage,
  habitIntro,
  habitModeLine,
  habitSaveMessage,
  INSTALLING_LINE,
  IPHONE_APP_URL,
  KEEP_WIFI,
  LOCAL_DONE,
  LOCAL_STEP,
  localClockLine,
  localErrorMessage,
  NO_ACCOUNT_ASSURANCE,
  OTHER_ACCOUNT,
  RECOVERY_DONE,
  SIGN_IN_EXPIRED,
  SIGN_IN_EXPIRED_LATE,
  SIGN_IN_INTRO,
  OWN_RISK,
  SIGN_IN_TERMS,
  SIGN_IN_TITLE,
  START,
  SCAN,
  PRACTICE,
  REPOSITORY_URL,
  WIRED_AFTER,
  type RichText,
  newBoardShown,
  SHOWING,
  stepOfWords,
  STEPS_LABEL,
  stepStatusWords,
  TEST_STEP,
  TEST_ID_NOTE,
  UNSUPPORTED,
  waitedFor,
  WAITING,
  WAY_STEP,
  WORKING,
  waitingHint,
  waitingLine,
  WEB_APP_URL,
} from "./copy";
import type { FakeScenario } from "./fake-board";
import { createBoardView } from "./board-view";
import { openRealLoader } from "./flasher-browser";
import { readLiveBoard } from "./live-board";
import {
  accountStep,
  boardPicture,
  checkWifiForm,
  holdsPage,
  networkRows,
  passwordHintFor,
  maySayShowing,
  asksShowing,
  perSignIn,
  shownOutcome,
  isPracticeCopy,
  isWorking,
  practiceRequested,
  rescanWaitMs,
  signalWords,
  readShowing,
  saysPrivate,
  sharePressed,
  showingNote,
  suggestUsername,
  startNotes,
  stepBar,
  stepPosition,
  stepStatus,
  takeFieldValue,
  wifiErrorPlace,
  withoutAccount,
} from "./page-rules";
import { practicePixels } from "./practice";
import { qrSquares } from "./qr";
import type { BoardPixel, BoardShowing, NetworkRow, SignalLevel, StepLabel } from "./page-rules";
import { loadRelease } from "./release";
import { appSignInStore, authErrorText, createSupabaseLite, memoryStore, type SessionStore, type SharedSignInHost, storageStore } from "./supabase-lite";
import type { SupabaseLite } from "./supabase-lite";

// --- Tiny DOM helper -----------------------------------------------------------------

type Child = Node | string | null | false | undefined;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, string | boolean | ((event: Event) => void)> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (typeof value === "function") element.addEventListener(key.replace(/^on/, ""), value);
    else if (value === true) element.setAttribute(key, "");
    else if (value !== false) element.setAttribute(key, value);
  }
  for (const child of children) {
    if (child === null || child === false || child === undefined) continue;
    element.append(child);
  }
  return element;
}

function button(label: string, onClick: () => void, kind: "primary" | "secondary" | "quiet" = "primary", extra: Record<string, string> = {}) {
  return h("button", { class: `btn btn-${kind}`, onclick: () => onClick(), type: "button", ...extra }, label);
}

// Failures by the names in copy.ts: a board with other firmware could send any word, and that goes out as "other".
const COUNTED_FAILURES = new Set([
  "bind_failed", "board_in_account", "board_limit", "board_stopped", "claim_failed", "claim_refused", "claim_token_invalid", "cloud_failed", "needs_account", "disconnected",
  "flash_failed", "identity_damaged", "invalid_release", "no_answer", "no_identity", "no_info", "no_port", "no_release",
  "no_result", "owned_by_other_account", "port_busy", "probe_incomplete", "provision_failed", "provision_refused", "serial_blocked",
  "session_cancelled", "session_expired", "session_failed", "unreliable_link", "version_mismatch", "wifi_failed",
]);

// Tells the page's visit counter, where the build has one (web/measure), which step this is. Never a name or an ID.
function measure(name: string, params: Record<string, string>) {
  const page = window as unknown as { addoneMeasure?: unknown[][] };
  try {
    (page.addoneMeasure ??= []).push(["event", name, params]);
  } catch {
    // Counting never stops a setup.
  }
}

// --- Setup of the page ----------------------------------------------------------------------

interface PageContext {
  // null: this copy of the page has no cloud config (sign-in not available).
  auth: SupabaseLite | null;
  fakeScenario: FakeScenario | null;
  fakeScenarios: readonly string[];
  // Practice mode only: the code the practice cloud accepts.
  practiceCode: string | null;
  // Practice mode only: the pretend board's button, while its parts are tested.
  pressButton?: () => void;
  runner: SetupRunner;
  verdict: SupportVerdict;
  // Where the done screen sends people to use the board; empty for nowhere.
  webAppUrl: string;
}

// The browser's time zone for a new board (the app sends the phone's).
function browserTimezone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

interface PageConfig {
  // This copy is served by the web app, on the app's own address.
  appSignIn: boolean;
  supabaseAnonKey: string;
  supabaseUrl: string;
}

// The small files the page needs to start.
const START_LIMIT_MS = 30_000;

// dist/config.json, written by the build from web/setup/setup-config.json.
async function loadConfig(): Promise<PageConfig | null> {
  // Every build has this file. A lost connection must not pass for a copy without sign-in:
  // that one would offer no account. The page then says that it could not start.
  const response = await fetch(new URL("config.json", location.href).href, { cache: "no-cache", credentials: "omit", signal: AbortSignal.timeout(START_LIMIT_MS) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const raw = (await response.json()) as Partial<PageConfig>;
  if (typeof raw.supabaseUrl !== "string" || !raw.supabaseUrl.startsWith("https://") || typeof raw.supabaseAnonKey !== "string") return null;
  return { appSignIn: raw.appSignIn === true, supabaseAnonKey: raw.supabaseAnonKey, supabaseUrl: raw.supabaseUrl };
}

function sha256Hex(bytes: Uint8Array): Promise<string> {
  return crypto.subtle.digest("SHA-256", bytes as unknown as ArrayBuffer).then((digest) =>
    Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(""),
  );
}

interface NavigatorSerial {
  serial?: { requestPort(options?: { filters?: unknown[] }): Promise<SerialPortLike> };
}

function browserSignInHost(): SharedSignInHost {
  return {
    announce(key, message) {
      if (typeof BroadcastChannel === "undefined") return;
      const channel = new BroadcastChannel(key);
      channel.postMessage(message);
      channel.close();
    },
    exclusive: async (name, task) => (navigator.locks ? await navigator.locks.request(name, task) : task()),
    onStorage: (cb) => window.addEventListener("storage", (event) => cb(event.key)),
    storage: window.localStorage,
  };
}

function signInStore(appSignIn: boolean, supabaseUrl: string): SessionStore {
  try {
    return appSignIn
      ? appSignInStore(browserSignInHost(), supabaseUrl)
      : storageStore(window.sessionStorage, `addone-setup-auth-v1:${new URL(supabaseUrl).host}`);
  } catch {
    // The browser blocks storage and refuses even to name it: signed in for this page view only.
    return memoryStore();
  }
}

async function createContext(): Promise<PageContext> {
  const params = new URLSearchParams(location.search);
  // The practice board is loaded only on a local development host and on the
  // practice copy: the real setup page never fetches it.
  const fake = practiceRequested(location.search, location.hostname, document);
  const nav = navigator as Navigator & NavigatorSerial;

  if (fake) {
    const { createFakeBoard, FAKE_SCENARIOS, FAKE_UID, isFakeScenario } = await import("./fake-board");
    const { createPracticeCloud, PRACTICE_ANON_KEY, PRACTICE_CODE, PRACTICE_URL } = await import("./fake-cloud");
    const requested = params.get("scenario");
    const scenario: FakeScenario = isFakeScenario(requested) ? requested : isPracticeCopy(document) ? "new_board" : "fresh";
    const practice = createPracticeCloud({ hardwareUid: FAKE_UID, scenario });
    const board = await createFakeBoard({ cloud: practice, scenario });
    const device = createUsbSetup({
      fetchPart: board.fetchPart,
      openLoader: board.openLoader,
      release: board.release,
      requestPort: board.requestPort,
    });
    // Practice sign-in lives in memory: a reload starts the practice afresh.
    const auth = createSupabaseLite({ anonKey: PRACTICE_ANON_KEY, fetch: practice.fetch, store: memoryStore(), url: PRACTICE_URL });
    const cloud = createSetupCloud({ backend: auth, timezone: browserTimezone });
    const verdict: SupportVerdict = scenario === "unsupported" ? "no_serial" : "ok";
    const runner = createSetupRunner({ accounts: auth !== null, browserSupported: isSupported(verdict), cloud, device, faultOf: usbFaultOf, release: board.release });
    return { auth, fakeScenario: scenario, fakeScenarios: FAKE_SCENARIOS, practiceCode: PRACTICE_CODE, pressButton: board.pressButton, runner, verdict, webAppUrl: params.has("app") ? "../" : WEB_APP_URL };
  }

  const verdict = checkBrowser({
    hasSerial: Boolean(nav.serial),
    isSecureContext: window.isSecureContext,
    maxTouchPoints: navigator.maxTouchPoints,
    userAgent: navigator.userAgent,
  });
  let release: FirmwareRelease | null = null;
  let fetchPart: (part: FirmwarePart) => Promise<Uint8Array> = async () => {
    throw new Error("No release.");
  };
  if (isSupported(verdict)) {
    try {
      const loaded = await loadRelease({
        base: new URL("firmware/", location.href).href,
        async fetchBytes(url) {
          // Without an end, a download that stalls leaves "Installing 0%" with no way out.
          const response = await fetch(url, { cache: "no-cache", credentials: "omit", signal: AbortSignal.timeout(3 * 60_000) });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return new Uint8Array(await response.arrayBuffer());
        },
        async fetchJson(url) {
          const response = await fetch(url, { cache: "no-cache", credentials: "omit", signal: AbortSignal.timeout(START_LIMIT_MS) });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return response.json();
        },
        sha256Hex,
      });
      release = loaded.release;
      fetchPart = loaded.fetchPart;
    } catch {
      release = null; // the machine reports no_release after the probe
    }
  }
  const device = createUsbSetup({
    fetchPart,
    openLoader: openRealLoader,
    release,
    requestPort: () => {
      if (!nav.serial) return Promise.reject(Object.assign(new Error("No Web Serial."), { name: "NotFoundError" }));
      return nav.serial.requestPort(portRequest(everyPort));
    },
  });
  const config = await loadConfig();
  const assure = document.getElementById("assure");
  if (!config && assure) assure.textContent = NO_ACCOUNT_ASSURANCE;
  // sessionStorage: this tab only, gone when it closes (design 5.2). A reload
  // in the middle of setup keeps the sign-in; nothing goes to localStorage.
  // The copy the web app serves (appSignIn) uses the app's sign-in instead.
  const auth = config
    ? createSupabaseLite({
        anonKey: config.supabaseAnonKey,
        fetch: (url, init) => fetch(url, init),
        store: signInStore(config.appSignIn === true, config.supabaseUrl),
        url: config.supabaseUrl,
      })
    : null;
  const cloud = auth ? createSetupCloud({ backend: auth, timezone: browserTimezone }) : null;
  const runner = createSetupRunner({ accounts: auth !== null, browserSupported: isSupported(verdict), cloud, device, faultOf: usbFaultOf, release });
  return { auth, fakeScenario: null, fakeScenarios: [], practiceCode: null, runner, verdict, webAppUrl: config?.appSignIn ? "../" : WEB_APP_URL };
}

// --- The board's days, from the account ---------------------------------------------------

const LIVE_EVERY_MS = 3_000;
// A page left open stops asking.
const LIVE_FOR_MS = 15 * 60_000;

// Reads one board's days while the drawing wants them (watch), and says when
// they change. An answer for another board or an earlier sign-in is dropped.
function liveBoard(auth: SupabaseLite | null, changed: () => void) {
  let uid: string | null = null;
  let since = 0;
  let days: BoardPixel[] | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Two people can have the same board on this page, so the board alone doesn't tell their answers apart.
  let watching = 0;
  const ask = async (asked: string, turn: number) => {
    if (!auth || turn !== watching) return;
    if (!document.hidden) {
      const answer = await readLiveBoard(auth, asked).catch(() => undefined);
      if (turn !== watching) return;
      // A failed read keeps what was there.
      if (answer !== undefined && JSON.stringify(answer) !== JSON.stringify(days)) {
        days = answer;
        changed();
      }
    }
    if (Date.now() - since < LIVE_FOR_MS) timer = setTimeout(() => void ask(asked, turn), LIVE_EVERY_MS);
  };
  // The next person's days are asked for afresh, also when their sign-in follows without a sign-out.
  auth?.onAuthChange(() => {
    clearTimeout(timer);
    watching += 1;
    uid = null;
    days = null;
    changed();
  });
  return {
    days: () => days,
    watch(next: string | null) {
      const wanted = auth?.isSignedIn() ? next : null;
      if (wanted === uid) return;
      clearTimeout(timer);
      uid = wanted;
      watching += 1;
      days = null;
      since = Date.now();
      if (wanted) void ask(wanted, watching);
    },
  };
}

// --- Screens --------------------------------------------------------------------------------

interface Screen {
  body: HTMLElement[];
  key: string;
  title: string;
  // The whole page: no board and no step list beside it.
  wide?: boolean;
  // Where focus goes on this screen instead of its heading (a field with an
  // error). The field's description carries the error, so the step title is
  // not announced as well.
  focus?: HTMLElement;
  update?: (snapshot: RunnerSnapshot) => void;
}

// The one polite live region: step changes and a few progress points.
let announce: (text: string) => void = () => undefined;

// As the browser writes it in a time field: "03:00 AM" or "03:00".
function clockTime(at: Date): string {
  return at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function para(text: string, cls = "body") {
  return h("p", { class: cls }, text);
}

function spinner() {
  return h("span", { "aria-hidden": "true", class: "spinner" });
}

// A step where the person only waits: something turns, the time runs, and the way
// out comes only when it takes long, because a press on it starts everything again.
function workingBody(line: string, cancel?: () => void): HTMLElement[] {
  const clock = h("span", { "aria-hidden": "true", class: "waited" }, waitedFor(0));
  const late = cancel ? h("div", { class: "stack", hidden: true }, para(WORKING.long, "note"), h("div", { class: "actions" }, button("Start over", cancel, "quiet"))) : null;
  const started = Date.now();
  const timer = setInterval(() => {
    if (!clock.isConnected) return clearInterval(timer);
    const waited = Date.now() - started;
    clock.textContent = waitedFor(waited);
    if (late?.hidden && waited >= WORKING.longAfterMs) {
      late.hidden = false;
      announce(WORKING.long);
    }
  }, 1000);
  return [para(line), h("p", { class: "busy" }, spinner(), h("span", {}, WORKING.wait), clock), late].filter(Boolean) as HTMLElement[];
}

function rich(parts: RichText): (Node | string)[] {
  return parts.map((part) => (typeof part === "string" ? part : h("a", { href: part.href, rel: "noopener noreferrer", target: "_blank" }, part.text)));
}

// How often each failure came up, so the second time says something new.
const failures = new Map<string, number>();
let lastFailure: unknown = null;

// Cancel while the board was joining: the start page says so once.
let cancelledNote = false;
let cancelledShown = false;

// "Show every port" was clicked: the port window lists all ports from then on.
let everyPort = false;

// What the browser's port window looks like, before it opens.
function portWindow(): HTMLElement {
  const line = examplePort(navigator.userAgent);
  return h(
    "section",
    { class: "port-help" },
    h("h2", {}, PORT_WINDOW.title),
    para(PORT_WINDOW.what),
    h(
      "div",
      { "aria-label": PORT_WINDOW.alt(line), class: "port-window", role: "img" },
      h("p", { class: "port-title" }, portWindowTitle(location.host)),
      h("p", { class: "port-line" }, line),
      h("p", { class: "port-buttons" }, h("span", {}, PORT_WINDOW.cancel), h("span", { class: "port-connect" }, PORT_WINDOW.connect)),
    ),
    para(PORT_WINDOW.harmless, "note"),
    h("details", { class: "note" }, h("summary", {}, PORT_WINDOW.help), para(PORT_WINDOW.many), h("p", { class: "body" }, `${PORT_WINDOW.none} `, ...rich(DRIVER_HINT))),
  );
}

// The first question, before the cable: with the app or without an account.
function wayScreen(ctx: PageContext, snapshot: RunnerSnapshot): Screen {
  const { runner } = ctx;
  const { signedIn } = snapshot.state.ctx;
  const points = (texts: readonly string[]) => h("ul", { class: "way-points" }, ...texts.map((text) => h("li", {}, text)));
  const useOther = () => {
    // Signed out here at once; the server hears of it in its own time.
    void ctx.auth?.signOut();
    runner.send({ type: "USE_ACCOUNT" });
  };
  return {
    body: [
      para(WAY_STEP.intro),
      h(
        "div",
        { class: "ways" },
        h(
          "section",
          { "aria-labelledby": "way-account", class: "way way-app" },
          h(
            "div",
            { class: "way-text" },
            h("h2", { id: "way-account" }, WAY_STEP.account),
            para(WAY_STEP.accountHint),
            points(WAY_STEP.accountPoints),
            para(WAY_STEP.accountWhere, "note"),
            signedIn ? para(WAY_STEP.signedInAs(ctx.auth?.email() ?? null), "note") : null,
            h(
              "div",
              { class: "actions" },
              button(WAY_STEP.accountAction, () => runner.send({ type: "USE_ACCOUNT" })),
              signedIn ? button(WAY_STEP.another, useOther, "quiet") : null,
            ),
          ),
          h("img", { alt: WAY_STEP.picture, class: "way-picture", height: "960", src: "./app-home.webp", width: "520" }),
        ),
        h(
          "section",
          { "aria-labelledby": "way-local", class: "way" },
          h("h2", { id: "way-local" }, WAY_STEP.local),
          para(WAY_STEP.localHint),
          points(WAY_STEP.localPoints),
          para(WAY_STEP.localLater, "note"),
          h("div", { class: "actions" }, button(WAY_STEP.localAction, () => runner.send({ type: "USE_NO_ACCOUNT" }), "secondary")),
        ),
      ),
    ],
    key: `way:${signedIn}`,
    title: WAY_STEP.title,
    wide: true,
  };
}

function intro(ctx: PageContext, snapshot: RunnerSnapshot): Screen {
  const { runner } = ctx;
  const { signedIn, unfinished, way } = snapshot.state.ctx;
  if (unfinished && signedIn && way !== "local") {
    // A board of this account was set up, but its habit was never named.
    return {
      body: [
        para("A board in your account still needs its habit. Until it has one, the AddOne app does not show it."),
        // "Set up a board instead" goes straight to the port window.
        para(START.supply, "note warn"),
        h(
          "div",
          { class: "actions" },
          button("Name the habit", () => runner.send({ type: "RESUME_NAMING" })),
          button(
            "Set up a board instead",
            () => {
              // Signed in, so with the account.
              if (ctx.auth) runner.send({ type: "USE_ACCOUNT" });
              runner.start();
            },
            "secondary",
          ),
        ),
      ],
      key: "intro:unfinished",
      title: "Finish setting up your board",
    };
  }
  if (ctx.auth && way === null) return wayScreen(ctx, snapshot);
  const back = ctx.auth ? button(WAY_STEP.back, () => runner.send({ type: "CHOOSE_AGAIN" }), "quiet") : null;
  if (isPracticeCopy(document)) {
    Object.assign(practiceDays, { history: false, pressed: false });
    return {
      body: [para(PRACTICE.intro), para(PRACTICE.real, "note"), h("div", { class: "actions" }, button("Connect board", () => runner.start()), back)],
      key: "intro:practice",
      title: "Set up your AddOne",
    };
  }
  const notes = startNotes({ android: ctx.verdict === "ok_android", cancelled: cancelledShown });
  return {
    body: [
      ...notes.map((note) =>
        note === "cancelled" ? para(CANCELLED_NOTE, "note") : note === "android" ? para(ANDROID_NOTE, "note") : para(START.narrowNote, "note narrow-only"),
      ),
      h("p", { class: "note narrow-only" }, ...rich(FINISHED_BOARD)),
      // Before the cable: people do what they read first.
      para(START.supply, "note warn"),
      para(START.plugIn),
      para(START.building, "note"),
      portWindow(),
      h("p", { class: "note" }, OWN_RISK.before, h("a", { class: "link", href: SIGN_IN_TERMS.termsUrl, rel: "noopener", target: "_blank" }, OWN_RISK.terms), "."),
      h("div", { class: "actions" }, button("Connect board", () => runner.start()), back),
    ].filter(Boolean) as HTMLElement[],
    key: `intro:${cancelledShown}`,
    title: "Connect your board",
  };
}

// An erase was picked for a board that is in this account, or may be: asked
// once more, with keeping as the first choice.
function eraseOwnScreen(ctx: PageContext, plan: FlashPlan, mine: boolean): Screen {
  const { runner } = ctx;
  const canKeep = !plan.eraseRequired;
  return {
    body: [
      para(mine ? (canKeep ? ERASE_OWN.mine : ERASE_OWN.mineCannotKeep) : ERASE_OWN.unknown),
      h(
        "div",
        { class: "actions" },
        canKeep ? button(ERASE_OWN.keep, () => runner.accept({ erase: false })) : button(ERASE_OWN.leave, () => runner.cancel()),
        button(ERASE_OWN.erase, () => runner.accept({ confirmed: true, erase: true }), "secondary"),
        button(ERASE_OWN.back, () => runner.send({ type: "ERASE_BACK" }), "quiet"),
      ),
    ],
    key: `erase-own:${mine}:${canKeep}`,
    title: mine ? (canKeep ? ERASE_OWN.mineTitle : ERASE_OWN.mineTitleCannotKeep) : ERASE_OWN.unknownTitle,
  };
}

// "Done, keep my Wi-Fi", above what else a set-up board can do here.
function keepWifiPart(ctx: PageContext, snapshot: RunnerSnapshot, otherwise: string): HTMLElement[] {
  return [
    para(snapshot.state.ctx.flashed ? KEEP_WIFI.installed : KEEP_WIFI.runs),
    h("div", { class: "actions" }, button(KEEP_WIFI.button, () => ctx.runner.send({ type: "KEEP_WIFI" }))),
    h("h2", { class: "sub sub-next" }, otherwise),
  ];
}

function planScreen(ctx: PageContext, plan: FlashPlan, choiceError: string | null): Screen {
  const { runner } = ctx;
  const body: HTMLElement[] = [];
  const release = plan.releaseVersion;
  const board = plan.boardVersion;
  let title = "Ready to install";
  let primary = `Install AddOne ${release}`;
  let primaryWithErase = `Erase and install ${release}`;
  // How the erase choice is shown. The machine checks the choice again.
  let erase: "preticked" | "optional" | "required" | "keep_or_erase" = "optional";
  let secondary: HTMLElement | null = null;
  let isErase: () => boolean = () => false;

  if (plan.kind === "install" && plan.erasePreTicked) {
    body.push(para(`No saved settings were found on this board. AddOne ${release} will be installed.`));
    erase = "preticked";
  } else if (plan.kind === "install" && plan.askKeepOrErase) {
    title = "We found data on this board";
    body.push(para("We could not tell what it is."));
    if (plan.eraseRequired) {
      body.push(para("It also uses a different memory layout, so AddOne can only be installed after a full erase."));
      erase = "required";
    } else {
      body.push(para("Keep it, or erase it?"));
      erase = "keep_or_erase";
    }
  } else if (plan.kind === "install" && plan.warnings.includes("may_have_account")) {
    title = "This board may belong to an account";
    body.push(para(`AddOne ${release} on this page works without an account. It would cut the board off from the AddOne app. Leave the board as it is, or erase it and start again without an account.`));
    erase = "required";
    secondary = button("Leave it as it is", () => runner.cancel(), "secondary");
  } else if (plan.kind === "install" && plan.eraseRequired) {
    title = "This board needs a full erase";
    body.push(para("It uses a different memory layout, so AddOne cannot be installed next to what is there."));
    erase = "required";
  } else if (plan.kind === "install") {
    body.push(para(`AddOne ${release} will be installed.`));
  } else if (plan.kind === "update") {
    title = "Update available";
    body.push(
      para(board ? `Your board runs AddOne ${board}. This installs ${release}.` : `This installs AddOne ${release}.`),
      // A test ID is replaced by the install (warning below), so it is not "kept".
      para(plan.warnings.includes("identity_env_not_prod") ? "It keeps its Wi-Fi, settings and days." : "It keeps its ID, Wi-Fi, settings and days."),
    );
    primary = `Update to ${release}`;
  } else if (plan.warnings.includes("own_firmware")) {
    title = "This board runs its own firmware";
    const canReplace = canReplaceOwnFirmware(plan);
    body.push(
      para(`It says ${board}, so somebody changed it. It stays as it is.`),
      para(
        canReplace
          ? `The official AddOne ${release} would remove those changes. The board keeps its Wi-Fi, settings and days, unless the changes store them in another way.`
          : `To go back to the official AddOne ${release}, erase the board.`,
        "note",
      ),
    );
    if (canReplace) secondary = button(`Replace it with ${release}`, () => runner.accept({ erase: isErase(), reinstall: true }), "secondary");
    primary = "Continue";
    primaryWithErase = `Erase and install ${release}`;
  } else if (plan.kind === "none") {
    title = "Your board is up to date";
    body.push(para(`It already runs AddOne ${release}. Nothing needs to be written.`));
    primary = "Continue";
    primaryWithErase = `Erase and reinstall ${release}`;
    if (!plan.warnings.includes("may_have_account")) secondary = button("Reinstall", () => runner.accept({ erase: isErase(), reinstall: true }), "secondary");
  } else if (plan.kind === "newer") {
    title = "Your board is newer";
    body.push(para(`It runs AddOne ${board ?? "a newer version"}. This page has ${release}, so nothing is written. Go on to change its Wi-Fi or finish its setup.`));
    primary = "Continue";
  }

  if (plan.warnings.includes("grows_slots")) body.push(para("It also makes more room for future updates. Leave the cable in until it is done.", "note"));
  if (plan.warnings.includes("version_unknown")) body.push(para("We could not read which version it runs.", "note"));
  if (plan.warnings.includes("identity_env_not_prod")) {
    body.push(para(TEST_ID_NOTE, "note"));
  }

  // Until the required box is ticked the button says what clicking does
  // (explains the box); the machine's error stays as the fallback.
  if (erase === "required") primary = "Continue";
  const eraseHint = plan.addOneSeen ? ERASE_EXPLAINED : ERASE_FOREIGN;
  const form = h("form", { class: "choice", novalidate: true });
  const primaryButton = h("button", { class: "btn btn-primary", type: "submit" }, primary);

  if (erase === "keep_or_erase") {
    const keep = h("input", { checked: true, id: "keep", name: "data", type: "radio", value: "keep" });
    const wipe = h("input", { id: "wipe", name: "data", type: "radio", value: "erase" });
    form.append(
      h(
        "fieldset",
        {},
        h("legend", { class: "sr-only" }, "What to do with the data"),
        h("label", { class: "option", for: "keep" }, keep, h("span", {}, h("strong", {}, "Keep it."), " ", h("span", { class: "hint" }, "Install AddOne and leave the data where it is."))),
        h("label", { class: "option", for: "wipe" }, wipe, h("span", {}, h("strong", {}, "Erase it."), " ", h("span", { class: "hint" }, eraseHint))),
      ),
    );
    isErase = () => wipe.checked;
    const sync = () => (primaryButton.textContent = wipe.checked ? primaryWithErase : primary);
    keep.addEventListener("change", sync);
    wipe.addEventListener("change", sync);
  } else {
    const box = h("input", { id: "erase", type: "checkbox", ...(erase === "preticked" ? { checked: true } : {}) });
    const label =
      erase === "required" ? "Yes, erase the board" : erase === "preticked" ? "Erase the board first" : "Start fresh: erase the board first";
    const hint = erase === "preticked" ? "No saved settings were found. Erasing makes sure nothing old stays behind." : eraseHint;
    form.append(
      h("label", { class: `option${erase === "optional" ? " option-quiet" : ""}`, for: "erase" }, box, h("span", {}, h("strong", {}, `${label}.`), " ", h("span", { class: "hint" }, hint))),
    );
    isErase = () => box.checked;
    if (erase === "optional" || erase === "required") {
      box.addEventListener("change", () => {
        primaryButton.textContent = box.checked ? primaryWithErase : primary;
        // Up to date: with erase ticked the main button reinstalls already,
        // so the second one would do the same.
        if (plan.kind === "none" && secondary) secondary.hidden = box.checked;
      });
    }
  }

  if (choiceError) form.append(h("p", { class: "error", role: "alert" }, CHOICE_ERRORS[choiceError] ?? "Check your choice."));
  const startOver = button("Start over", () => runner.cancel(), "quiet");
  form.append(h("div", { class: "actions" }, primaryButton, secondary, startOver));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    runner.accept({ erase: isErase() });
  });
  body.push(form);
  return { body, key: `plan:${plan.kind}:${choiceError ?? ""}`, title };
}

function flashingScreen(snapshot: RunnerSnapshot): Screen {
  const percent = () => Math.round(snapshot.state.ctx.flashProgress * 100);
  const bar = h("div", { class: "bar-fill" });
  const label = h("span", { class: "bar-label" }, `${percent()}%`);
  const track = h(
    "div",
    { "aria-label": "Installing", "aria-valuemax": "100", "aria-valuemin": "0", "aria-valuenow": String(percent()), class: "bar", role: "progressbar" },
    bar,
  );
  let lastQuarter = 0;
  const update = (next: RunnerSnapshot) => {
    const value = Math.round(next.state.ctx.flashProgress * 100);
    // Announced at a quarter, half and three quarters only.
    const quarter = Math.floor(value / 25);
    if (quarter > lastQuarter && quarter < 4) {
      lastQuarter = quarter;
      announce(`${quarter * 25}% written`);
    }
    bar.style.width = `${value}%`;
    label.textContent = `${value}%`;
    track.setAttribute("aria-valuenow", String(value));
  };
  update(snapshot);
  return {
    body: [para(INSTALLING_LINE), h("div", { class: "progress" }, track, label)],
    key: "flashing",
    title: `Installing AddOne ${snapshot.state.ctx.plan?.releaseVersion ?? ""}`.trim(),
    update,
  };
}

function testingScreen(ctx: PageContext, snapshot: RunnerSnapshot): Screen {
  const { runner } = ctx;
  const row = (name: string) => {
    const status = h("span", { class: "test-status" });
    const said = h("p", { class: "test-said" });
    return { element: h("li", {}, h("span", { class: "test-name" }, name), status, said), said, status };
  };
  const pressed = row(TEST_STEP.button);
  const clock = row(TEST_STEP.clock);
  const note = para("", "note");
  const next = button("Continue", () => runner.send({ type: "LEAVE_TEST" }));
  const skip = button(TEST_STEP.skip, () => runner.send({ type: "LEAVE_TEST" }), "secondary");
  const pretend = ctx.pressButton ? button(PRACTICE.pressTest, ctx.pressButton, "quiet") : null;
  let drawn = "";
  let heard = "";
  const set = (at: ReturnType<typeof row>, state: "" | "ok" | "warn", status: string, said: RichText | string) => {
    at.element.className = state;
    at.status.textContent = status;
    at.said.replaceChildren(...(typeof said === "string" ? [said] : rich(said)));
  };
  const update = ({ state }: RunnerSnapshot) => {
    const { test } = state.ctx;
    if (!test) return;
    next.disabled = skip.disabled = test.leaving;
    // Only what changed, so that a link keeps its focus.
    const now = JSON.stringify([test.clock, test.held, test.presses, test.restarted]);
    if (now === drawn) return;
    drawn = now;
    const passed = testPassed(test);
    const count = TEST_STEP.count(test.presses, TEST_PRESSES);
    if (test.restarted) set(pressed, "warn", TEST_STEP.statusStop, TEST_STEP.restarted);
    else if (test.held) set(pressed, "warn", count, TEST_STEP.buttonHeld);
    else if (test.presses >= TEST_PRESSES) set(pressed, "ok", TEST_STEP.statusOk, TEST_STEP.buttonOk);
    else set(pressed, "", count, [`${TEST_STEP.buttonDo} `, ...TEST_STEP.buttonHelp]);
    if (test.clock === null) set(clock, "", TEST_STEP.statusLooking, TEST_STEP.clockLooking);
    else if (test.clock === "working") set(clock, "ok", TEST_STEP.statusOk, TEST_STEP.clockOk);
    else if (test.clock === "missing") set(clock, "warn", TEST_STEP.statusMissing, TEST_STEP.clockMissing);
    else set(clock, "warn", TEST_STEP.statusStopped, TEST_STEP.clockStopped);
    note.textContent = test.clock === "missing" || test.clock === "stopped" ? TEST_STEP.unfixed : TEST_STEP.lights;
    next.hidden = !passed;
    skip.hidden = passed;
    if (pretend) pretend.hidden = test.restarted || test.presses >= TEST_PRESSES;
    const words = `${TEST_STEP.button}: ${pressed.status.textContent}.${test.restarted ? ` ${pressed.said.textContent}` : ""} ${TEST_STEP.clock}: ${clock.status.textContent}.`;
    if (heard && words !== heard) announce(words);
    heard = words;
  };
  update(snapshot);
  return {
    body: [para(TEST_STEP.intro), h("ul", { class: "tests" }, pressed.element, clock.element), note, h("div", { class: "actions" }, next, skip, pretend, button("Start over", () => runner.cancel(), "quiet"))],
    key: "testing",
    title: TEST_STEP.title,
    update,
  };
}

// View memory for the Wi-Fi step: the network name only (never the password).
let lastSsid = "";
let lastEmail = "";

function boardSummary(snapshot: RunnerSnapshot): string {
  const { flashed, info } = snapshot.state.ctx;
  const version = info?.firmware_version ? `AddOne ${info.firmware_version}` : "AddOne";
  return flashed ? `Firmware installed. Your board runs ${version}.` : `Your board runs ${version}.`;
}

function field(id: string, label: string, input: HTMLInputElement, hint?: string) {
  return h("div", { class: "field" }, h("label", { class: "field-label", for: id }, label), input, hint ? h("p", { class: "hint", id: `${id}-hint` }, hint) : null);
}

function alertText(text: string) {
  // A new element each time: a screen reader announces it once.
  return h("p", { class: "error", role: "alert" }, text);
}

function signInScreen(ctx: PageContext, snapshot: RunnerSnapshot): Screen {
  const { auth, runner } = ctx;
  const { authNotice, flashed, info, provisionSent } = snapshot.state.ctx;
  // Set up already: signing in is only for another Wi-Fi.
  const setUp = info !== null && boardIsSetUp(info);
  const { localAck, way } = snapshot.state.ctx;
  // Part of the first question, or of the last screen's "Add it to an account": back there.
  const canGoBack = (way !== null && !info) || localAck !== null;
  // Not once the board has the Wi-Fi details: it is in the account by now, or about to be.
  const noAccount = !canGoBack && !provisionSent && info && canSetUpLocally(info) ? button(LOCAL_STEP.noAccount, () => runner.send({ type: "USE_NO_ACCOUNT" }), "quiet") : null;
  const startOver = h("div", { class: "actions" }, noAccount, canGoBack ? button(WAY_STEP.back, () => runner.send({ type: "CHOOSE_AGAIN" }), "quiet") : button("Start over", () => runner.cancel(), "quiet"));
  // No board: signing in only to finish a board's habit (a browser without USB).
  const noBoard = !info && way === null;
  const facts = noBoard ? null : h("dl", { class: "facts" }, h("dt", {}, "Board ID"), h("dd", { class: "mono" }, info?.hardware_uid ?? ""));
  if (!auth) {
    return {
      body: [para(boardSummary(snapshot)), facts, para("Sign-in is not available on this copy of the page. Finish in the AddOne app."), startOver].filter(
        Boolean,
      ) as HTMLElement[],
      key: "signin:none",
      title: "Sign in",
    };
  }
  const area = h("div", { class: "stack" });
  let busy = false;

  // Said once: with the code field on the page it is old news.
  const why = para(setUp ? "Use the email of the account this board is in." : noBoard ? "Sign in with the email your board's account uses. If a board there still needs its habit, you can name it here." : SIGN_IN_INTRO);
  const showEmail = (error?: string) => {
    why.hidden = false;
    area.textContent = "";
    const input = h("input", { autocomplete: "email", id: "email", inputmode: "email", name: "email", required: true, spellcheck: "false", type: "email" });
    input.value = lastEmail;
    const submit = h("button", { class: `btn btn-${setUp ? "secondary" : "primary"}`, type: "submit" }, "Send code");
    const form = h("form", { class: "choice", novalidate: true }, field("email", "Email", input), error ? alertText(error) : null, h("div", { class: "actions" }, submit));
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      submit.disabled = true;
      submit.textContent = "Sending";
      const email = input.value.trim();
      auth
        .requestCode(email)
        .then(() => {
          lastEmail = email;
          showCode(true);
        })
        .catch((reason: unknown) => {
          // What was typed stays, so it can be seen and fixed.
          lastEmail = input.value;
          showEmail(authErrorText(reason));
          area.querySelector<HTMLInputElement>("#email")?.focus();
        })
        .finally(() => {
          busy = false;
        });
    });
    const page = (href: string, label: string) => h("a", { class: "link", href, rel: "noopener", target: "_blank" }, label);
    area.append(
      form,
      h("p", { class: "note" }, SIGN_IN_TERMS.before, page(SIGN_IN_TERMS.termsUrl, SIGN_IN_TERMS.terms), SIGN_IN_TERMS.between, page(SIGN_IN_TERMS.privacyUrl, SIGN_IN_TERMS.privacy), "."),
    );
  };

  const showCode = (moveFocus: boolean, error?: string) => {
    why.hidden = true;
    area.textContent = "";
    const heading = h("h2", { class: "sub", id: "code-title", tabindex: "-1" }, "Enter the code");
    const input = h("input", {
      autocomplete: "one-time-code",
      id: "code",
      inputmode: "numeric",
      maxlength: "12",
      name: "code",
      required: true,
      spellcheck: "false",
      type: "text",
    });
    const submit = h("button", { class: "btn btn-primary", type: "submit" }, "Sign in");
    const form = h(
      "form",
      { "aria-labelledby": "code-title", class: "choice", novalidate: true },
      heading,
      para(isPracticeCopy(document) ? PRACTICE.code : `We sent a code to ${lastEmail}. It can take a minute to arrive.`),
      ctx.practiceCode ? para(`Practice code: ${ctx.practiceCode}`, "note practice-code") : null,
      field("code", "Code from the email", input),
      error ? alertText(error) : null,
      h(
        "div",
        { class: "actions" },
        submit,
        button("Send a new code", () => {
          if (busy) return;
          busy = true;
          auth
            .requestCode(lastEmail)
            .then(() => showCode(false))
            .catch((reason: unknown) => showCode(false, authErrorText(reason)))
            .finally(() => {
              busy = false;
              area.querySelector<HTMLInputElement>("#code")?.focus();
            });
        }, "secondary"),
        button("Use another email", () => showEmail(), "quiet"),
      ),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      submit.disabled = true;
      submit.textContent = "Signing in";
      let code = takeFieldValue(input);
      auth
        .verifyCode(lastEmail, code)
        .catch((reason: unknown) => {
          showCode(false, authErrorText(reason));
          area.querySelector<HTMLInputElement>("#code")?.focus();
        })
        .finally(() => {
          busy = false;
        });
      code = "";
      // On success the auth change moves the machine on; this screen goes.
    });
    area.append(form);
    if (moveFocus) heading.focus();
  };

  showEmail();
  return {
    body: [
      ...(setUp ? keepWifiPart(ctx, snapshot, KEEP_WIFI.signIn) : canGoBack ? [] : [noBoard ? null : para(boardSummary(snapshot)), facts]),
      authNotice === "expired" ? alertText(provisionSent ? SIGN_IN_EXPIRED_LATE : SIGN_IN_EXPIRED) : null,
      why,
      area,
      startOver,
    ].filter(Boolean) as HTMLElement[],
    key: `signin:${authNotice ?? ""}:${noBoard}:${canGoBack}`,
    title: setUp ? (flashed ? KEEP_WIFI.titleUpdated : KEEP_WIFI.title) : canGoBack ? SIGN_IN_TITLE : "Sign in",
  };
}

// Four bars, lit up to the level. Decoration only: the row says it in words.
function signalBars(level: SignalLevel): HTMLElement {
  const bars = h("span", { "aria-hidden": "true", class: "bars", "data-level": String(level) });
  for (let i = 1; i <= 4; i += 1) bars.append(h("span", { class: i <= level ? "bar-on" : "" }));
  return bars;
}

// A small padlock, drawn from fixed shapes (no network data in it).
function lockMark(): Element {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "lock");
  svg.setAttribute("viewBox", "0 0 16 16");
  const shackle = document.createElementNS(ns, "path");
  shackle.setAttribute("d", "M5 7V5a3 3 0 0 1 6 0v2");
  shackle.setAttribute("fill", "none");
  shackle.setAttribute("stroke", "currentColor");
  shackle.setAttribute("stroke-width", "1.6");
  const body = document.createElementNS(ns, "rect");
  body.setAttribute("x", "3.5");
  body.setAttribute("y", "7");
  body.setAttribute("width", "9");
  body.setAttribute("height", "7");
  body.setAttribute("rx", "1.5");
  body.setAttribute("fill", "currentColor");
  svg.append(shackle, body);
  return svg;
}

// The Wi-Fi step. The board scans first (setup_scan): its networks are
// offered as large rows to tap, strongest first; "Other network…" opens the
// name field for a hidden network. A board that cannot scan (older firmware,
// busy) gets the name field straight away, with no error. Network names are
// other people's text: they go into the page as text nodes only.
function wifiScreen(ctx: PageContext, snapshot: RunnerSnapshot): Screen {
  const { runner } = ctx;
  const { flow, homeError } = snapshot.state.ctx;
  // The same step for a board without an account; that one can be skipped.
  const home = snapshot.state.name === "home_wifi";
  const wifiError = home ? (homeError ? homeErrorMessage(homeError, lastSsid) : null) : snapshot.state.ctx.wifiError;
  const recovery = flow === "recovery";
  const { flashed } = snapshot.state.ctx;
  const ssid = h("input", {
    "aria-describedby": "wifi-ssid-hint",
    autocapitalize: "none",
    autocomplete: "off",
    id: "wifi-ssid",
    name: "ssid",
    required: true,
    spellcheck: "false",
    type: "text",
  });
  ssid.value = lastSsid;
  const nameField = field("wifi-ssid", "Network name", ssid, "Capitals count. The board needs 2.4 GHz Wi-Fi.");
  nameField.id = "wifi-name-field";
  const password = h("input", {
    "aria-describedby": "wifi-password-hint",
    autocapitalize: "none",
    autocomplete: "off",
    id: "wifi-password",
    name: "password",
    spellcheck: "false",
    type: "password",
  });
  const passwordField = field("wifi-password", "Password", password, passwordHintFor(null));
  const passwordHint = passwordField.querySelector(".hint") as HTMLElement;
  const show = h("input", { id: "wifi-show", type: "checkbox" });
  show.addEventListener("change", () => (password.type = show.checked ? "text" : "password"));
  const submit = h("button", { class: `btn btn-${recovery && !home ? "secondary" : "primary"}`, type: "submit" }, home ? HOME_STEP.join : "Send to the board");

  const showLabel = h("label", { class: "check", for: "wifi-show" }, show, h("span", {}, "Show password"));
  // The password is asked once a network that has one is chosen.
  const askPassword = (ask: boolean) => {
    passwordField.hidden = !ask;
    showLabel.hidden = !ask;
    if (!ask) password.value = "";
  };

  // The pick list.
  const listArea = h("div", { class: "picker-list" });
  const bandHint = h("p", { class: "hint", hidden: true }, BAND_HINT);
  const rescan = h("button", { class: "btn btn-quiet", type: "button" }, "Scan again");
  const other = h("button", { "aria-controls": "wifi-name-field", "aria-expanded": "false", class: "btn btn-quiet", type: "button" }, "Other network…");
  const picker = h(
    "div",
    { "aria-labelledby": "wifi-pick-label", class: "picker", role: "group" },
    h("p", { class: "field-label", id: "wifi-pick-label" }, "Choose your network"),
    listArea,
    bandHint,
    h("div", { class: "picker-actions" }, rescan, other),
  );

  const form = h(
    "form",
    { class: "choice", novalidate: true },
    picker,
    nameField,
    passwordField,
    showLabel,
    h("div", { class: "actions" }, submit, home ? button(HOME_STEP.skip, () => runner.send({ type: "SKIP_HOME_WIFI" }), "quiet") : button("Start over", () => runner.cancel(), "quiet")),
  );
  // One error at a time, right under what it is about (the list, the name
  // field or the password field), tied to that field.
  // It is read out once: by focusing that field (its description), or, when
  // the field already has focus, through the live region.
  const error = h("p", { class: "error", hidden: true, id: "wifi-error" });
  form.insertBefore(error, form.querySelector(".actions"));
  const placeError = (target: HTMLInputElement | null) => {
    const place = wifiErrorPlace(target === password ? "password" : target === ssid ? "ssid" : null, !nameField.hidden);
    const after = place === "password" ? passwordField : place === "name" ? nameField : picker;
    after.after(error);
  };
  const markField = (target: HTMLInputElement | null, text: string | null) => {
    if (text) placeError(target);
    for (const input of [ssid, password]) {
      const hint = `${input.id}-hint`;
      if (input === target && text) {
        input.setAttribute("aria-invalid", "true");
        input.setAttribute("aria-describedby", `wifi-error ${hint}`);
      } else {
        input.removeAttribute("aria-invalid");
        input.setAttribute("aria-describedby", hint);
      }
    }
    listArea.removeAttribute("aria-describedby");
    error.textContent = text ?? "";
    error.hidden = !text;
  };
  // The board refused the password: point at the password field.
  if (wifiError) markField(homeError === "not_found" ? ssid : password, wifiError);

  // What the list shows and what is picked. `picked`: a row's name, exactly
  // as the board reported it; null while the name is typed.
  let picked: string | null = null;
  let typing = false;
  let rows: NetworkRow[] = [];
  let rowButtons: HTMLButtonElement[] = [];
  let shownScan: string | null = null;
  let shownNetworks: unknown = null;
  let listArrivedAt: number | null = null;
  let cooldown: ReturnType<typeof setTimeout> | null = null;
  let longScan: ReturnType<typeof setTimeout> | null = null;

  const setRescanEnabled = (enabled: boolean) => {
    if (enabled) rescan.removeAttribute("aria-disabled");
    else rescan.setAttribute("aria-disabled", "true");
  };
  // "Scan again" waits out the board's cooldown (it would only resend the list).
  const armRescan = () => {
    if (cooldown) clearTimeout(cooldown);
    const wait = rescanWaitMs(listArrivedAt, Date.now());
    setRescanEnabled(wait === 0);
    if (wait > 0) cooldown = setTimeout(() => setRescanEnabled(true), wait);
  };
  const showNameField = (open: boolean) => {
    if (open) askPassword(true);
    else if (picked === null) askPassword(false);
    nameField.hidden = !open;
    other.setAttribute("aria-expanded", String(open));
  };
  const markPicked = () => {
    rowButtons.forEach((row, index) => row.setAttribute("aria-pressed", String(rows[index]?.ssid === picked)));
  };
  const pick = (row: NetworkRow) => {
    picked = row.ssid;
    typing = false;
    showNameField(false);
    markPicked();
    if (!error.hidden && !password.hasAttribute("aria-invalid")) markField(null, null);
    passwordHint.textContent = passwordHintFor(row);
    askPassword(row.secure);
    (row.secure ? password : submit).focus();
  };
  rescan.addEventListener("click", () => {
    if (rescan.getAttribute("aria-disabled") === "true") return;
    runner.send({ type: "RESCAN" });
  });
  other.addEventListener("click", () => {
    const opening = Boolean(nameField.hidden);
    typing = opening;
    if (opening) {
      picked = null;
      markPicked();
      ssid.value = "";
      passwordHint.textContent = passwordHintFor(null);
    }
    askPassword(opening);
    showNameField(opening);
    if (opening) ssid.focus();
  });

  const render = (next: RunnerSnapshot) => {
    const { networks, scan } = next.state.ctx;
    if (scan === shownScan && networks === shownNetworks) return;
    const firstRender = shownScan === null;
    const focusInList = listArea.contains(document.activeElement);
    const newList = networks !== shownNetworks;
    shownScan = scan;
    shownNetworks = networks;
    if (longScan) clearTimeout(longScan);
    listArea.textContent = "";
    rowButtons = [];
    other.hidden = false;
    bandHint.hidden = scan !== "ready";

    if (scan === "failed") {
      // This scan did not work, the next may: the name can be typed meanwhile.
      picker.hidden = false;
      listArea.append(para("The board could not look for networks just now. Scan again, or type the name below."));
      picked = null;
      typing = true;
      showNameField(true);
      other.hidden = true;  // the name field is open already
      setRescanEnabled(true);
      if (!firstRender) announce("The board could not look for networks.");
      return;
    }
    if (scan !== "scanning" && scan !== "ready") {
      // No list from this board: the name is typed, as before.
      picker.hidden = true;
      picked = null;
      typing = true;
      showNameField(true);
      return;
    }
    picker.hidden = false;
    if (scan === "scanning") {
      listArea.append(h("p", { class: "scanning" }, h("span", { "aria-hidden": "true", class: "spinner" }), h("span", {}, SCAN.looking)));
      longScan = setTimeout(() => {
        const words = listArea.querySelector(".scanning span:last-child");
        // Another step is on the page by now: nothing to say.
        if (!words?.isConnected) return;
        words.textContent = SCAN.long;
        announce(SCAN.long);
      }, SCAN.longAfterMs);
      setRescanEnabled(false);
      // Back on this step with a name typed before: keep it in view while the board scans.
      if (firstRender && ssid.value !== "") typing = true;
      showNameField(typing);
      if (!firstRender) announce(SCAN.looking);
      return;
    }

    rows = networkRows(networks);
    // The board's cooldown runs from a list it sent, not from a failed rescan
    // that kept the old one.
    if (newList || listArrivedAt === null) listArrivedAt = Date.now();
    armRescan();
    if (rows.length === 0) {
      listArea.append(para("No networks found nearby. Scan again, or type the name below."));
      picked = null;
      typing = true;
      showNameField(true);
      other.hidden = true;  // the name field is open already
      if (!firstRender) announce("No networks found.");
      return;
    }
    // Keep the pick across a new scan; after a refused password, the same name again.
    if (picked !== null && !rows.some((row) => row.ssid === picked)) picked = null;
    if (picked === null && !typing) picked = rows.find((row) => row.ssid === lastSsid)?.ssid ?? null;
    // A name typed before (a refused password, a hidden network) that is not
    // in the list stays visible in the name field.
    if (firstRender && picked === null && ssid.value !== "") typing = true;
    const list = h("ul", { class: "networks" });
    for (const row of rows) {
      const access = row.secure ? "password needed" : "open network";
      const rowButton = h(
        "button",
        { "aria-pressed": "false", class: "network", "data-measure-private": "", type: "button" },
        h("span", { class: "network-name" }, row.ssid),
        h("span", { class: "sr-only" }, `, ${signalWords(row.level)}, ${access}`),
        h("span", { "aria-hidden": "true", class: "network-meta" }, row.secure ? lockMark() : null, signalBars(row.level)),
      );
      rowButton.addEventListener("click", () => pick(row));
      rowButtons.push(rowButton);
      list.append(h("li", {}, rowButton));
    }
    listArea.append(list);
    markPicked();
    // The hint follows what is picked, also when the pick comes back by itself
    // (the same network again after a refused password).
    passwordHint.textContent = passwordHintFor(picked !== null && !typing ? (rows.find((row) => row.ssid === picked) ?? null) : null);
    showNameField(typing);
    if (!firstRender) announce(rows.length === 1 ? "1 network found." : `${rows.length} networks found.`);
    if (focusInList) (rowButtons[rows.findIndex((row) => row.ssid === picked)] ?? rowButtons[0])?.focus();
  };
  render(snapshot);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const fromList = picked !== null && Boolean(nameField.hidden);
    const check = checkWifiForm(fromList ? (picked as string) : ssid.value, password.value, { picked: fromList });
    lastSsid = check.ssid;
    if (!check.ok) {
      if (check.field === "ssid" && nameField.hidden) {
        // Nothing picked yet: point at the list.
        const message = "Choose your network, or pick Other network.";
        markField(null, message);
        listArea.setAttribute("aria-describedby", "wifi-error");
        const target = rowButtons[0] ?? other;
        if (document.activeElement === target) announce(message);
        else target.focus();
        return;
      }
      const target = check.field === "ssid" ? ssid : password;
      markField(target, check.message);
      if (document.activeElement === target) announce(check.message);
      else target.focus();
      return;
    }
    markField(null, null);
    let secret = takeFieldValue(password);
    runner.send({ password: secret, ssid: check.ssid, type: "WIFI_ENTERED" });
    secret = "";
  });
  return {
    body: [
      ...(recovery && !home ? keepWifiPart(ctx, snapshot, KEEP_WIFI.change) : []),
      para(
        home
          ? HOME_STEP.intro
          : recovery
          ? "Pick the new network. The board keeps its current one until the new one works."
          : "Your board uses this network to reach AddOne. The password goes only to the board, over the cable.",
      ),
      form,
    ],
    focus: wifiError && homeError !== "not_found" ? password : undefined,
    key: `wifi:${home ? "home" : flow}:${wifiError ?? ""}`,
    title: home ? HOME_STEP.title : recovery ? (flashed ? KEEP_WIFI.titleUpdated : KEEP_WIFI.title) : "Connect your board to Wi-Fi",
    update: render,
  };
}

function waitingScreen(ctx: PageContext, snapshot: RunnerSnapshot): Screen {
  const line = h("p", { class: "body" });
  const hint = h("p", { class: "note" });
  const slow = h("p", { class: "note", hidden: true }, WAITING.slow);
  const clock = h("span", { "aria-hidden": "true", class: "waited" });
  const change = button(WAITING.change, () => ctx.runner.send({ type: "CHANGE_WIFI" }), "secondary");
  const lost = h("p", { class: "note warn" }, "Board disconnected. Plug it back in: it carries on by itself, and this page follows along.");
  let lastLine = "";
  // Still working: the time runs, and after a minute the page says it can be slow.
  const started = Date.now();
  let joined = false;
  const tick = () => {
    const waited = Date.now() - started;
    clock.textContent = waitedFor(waited);
    slow.hidden = joined || waited < 60_000;
  };
  const timer = setInterval(() => (clock.isConnected ? tick() : clearInterval(timer)), 1000);
  const update = (next: RunnerSnapshot) => {
    const event: BoardEvent | null = next.state.ctx.boardEvent;
    const text = waitingLine(event, lastSsid);
    if (text !== lastLine) {
      lastLine = text;
      line.textContent = text;
      announce(text);
    }
    const tip = waitingHint(event);
    hint.hidden = !tip;
    hint.textContent = tip ?? "";
    lost.hidden = !next.state.ctx.linkLost;
    joined = event?.event === "wifi_connected" || event?.event === "claim_retry";
    // Offered once a first try has failed: before that, waiting is the way.
    change.hidden = event?.event !== "wifi_failed" || next.state.ctx.linkLost;
    tick();
  };
  update(snapshot);
  return {
    body: [
      line,
      hint,
      slow,
      lost,
      h("p", { class: "note working" }, h("span", { "aria-hidden": "true", class: "spinner" }), clock),
      h(
        "div",
        { class: "actions" },
        change,
        button(
          "Cancel",
          () => {
            cancelledNote = true;
            ctx.runner.cancel();
          },
          "quiet",
        ),
      ),
    ],
    key: "waiting",
    title: snapshot.state.ctx.flow === "recovery" ? "Switching to the new Wi-Fi" : "Connecting your board",
    update,
  };
}

// View memory for the habit step: what was picked, so a redraw (an error, a
// sign-in in between) loses nothing. Both ways start as DEFAULT_SETUP_HABIT
// (Goal, "Main habit"); `startedFor` is the one it started as.
// Reset when the setup ends or is left (finished, Start over, sign-out): the
// next person must not find someone else's habit filled in.
const habitForm: { mode: HabitMode; name: string; startedFor: "account" | "local" | null; weeklyTarget: number } = {
  mode: "simple",
  name: DEFAULT_SETUP_HABIT.name,
  startedFor: null,
  weeklyTarget: DEFAULT_WEEKLY_TARGET,
};

function fillHabitForm(habit: HabitDraft) {
  habitForm.mode = habitMode(habit);
  habitForm.name = habit.name;
  habitForm.weeklyTarget = habit.weeklyTarget ?? DEFAULT_WEEKLY_TARGET;
}

function startHabitForm(kind: "account" | "local", habit = DEFAULT_SETUP_HABIT) {
  if (habitForm.startedFor === kind) return;
  fillHabitForm(habit);
  habitForm.startedFor = kind;
}

// The drawing follows what is picked on the form.
let habitPicked: () => void = () => undefined;

function clearHabitForm() {
  fillHabitForm(DEFAULT_SETUP_HABIT);
  habitForm.startedFor = null;
}

// The states where no habit is being picked: the form starts over after them.
const HABIT_FORM_CLEARED_IN: ReadonlySet<string> = new Set(["choose_path", "unsupported_browser", "creating_session", "done", "failed"]);

// The habit's own fields: the name, the mode (Simple or Goal) and, for Goal,
// the days a week. They show and keep habitForm. Used by the habit step of an
// account and by setup without one.
function habitFields(daysHint: string, onMode: () => void) {
  const name = h("input", {
    "aria-describedby": "habit-name-hint",
    autocapitalize: "sentences",
    autocomplete: "off",
    id: "habit-name",
    maxlength: String(HABIT_NAME_MAX_LENGTH),
    name: "habit-name",
    required: true,
    type: "text",
  });
  name.value = habitForm.name;
  name.addEventListener("input", () => (habitForm.name = name.value));

  // The mode: two radios in a fieldset (a radio group), each with its line.
  const modeRadios: Record<HabitMode, HTMLInputElement> = {
    // Named by its word alone, described by its line.
    goal: h("input", { "aria-describedby": "habit-mode-goal-hint", "aria-labelledby": "habit-mode-goal-label", id: "habit-mode-goal", name: "habit-mode", type: "radio", value: "goal" }),
    simple: h("input", { "aria-describedby": "habit-mode-simple-hint", "aria-labelledby": "habit-mode-simple-label", id: "habit-mode-simple", name: "habit-mode", type: "radio", value: "simple" }),
  };
  const modeOption = (mode: HabitMode) =>
    h(
      "label",
      { class: "option", for: `habit-mode-${mode}` },
      modeRadios[mode],
      h("span", {}, h("strong", { id: `habit-mode-${mode}-label` }, HABIT_MODES[mode].label), h("span", { class: "hint", id: `habit-mode-${mode}-hint` }, HABIT_MODES[mode].hint)),
    );
  const modeSet = h(
    "fieldset",
    { class: "mode-set" },
    h("legend", { class: "field-label" }, HABIT_STEP.modeLegend),
    modeOption("goal"),
    modeOption("simple"),
  );

  // Days a week (Goal only): seven radios, so arrow keys move between them.
  const days = h("div", { class: "days" });
  const radios: HTMLInputElement[] = [];
  for (let day = 1; day <= 7; day += 1) {
    const radio = h("input", { id: `habit-days-${day}`, name: "habit-days", type: "radio", value: String(day) });
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      habitForm.weeklyTarget = day;
      habitPicked();
    });
    radios.push(radio);
    days.append(h("label", { class: "day", for: `habit-days-${day}` }, radio, h("span", {}, String(day))));
  }
  const daysSet = h(
    "fieldset",
    { "aria-describedby": "habit-days-hint", class: "days-set" },
    h("legend", { class: "field-label" }, HABIT_STEP.daysLegend),
    days,
    h("p", { class: "hint", id: "habit-days-hint" }, daysHint),
  );

  // The form shows habitForm.
  const showForm = () => {
    name.value = habitForm.name;
    modeRadios.simple.checked = habitForm.mode === "simple";
    modeRadios.goal.checked = habitForm.mode === "goal";
    for (const [index, radio] of radios.entries()) radio.checked = index + 1 === habitForm.weeklyTarget;
    daysSet.hidden = habitForm.mode !== "goal";
  };
  for (const mode of ["simple", "goal"] as const) {
    modeRadios[mode].addEventListener("change", () => {
      if (!modeRadios[mode].checked) return;
      habitForm.mode = mode;
      daysSet.hidden = mode !== "goal";
      habitPicked();
      onMode();
    });
  }
  showForm();

  const nameField = field("habit-name", HABIT_STEP.nameLabel, name, "");
  const fieldError = h("p", { class: "error", hidden: true, id: "habit-error" });
  const inputs: Record<HabitField, HTMLElement> = { mode: modeSet, name, weekly_target: daysSet };
  const hints: Record<HabitField, string | null> = { mode: null, name: "habit-name-hint", weekly_target: "habit-days-hint" };
  // The error line sits right under the field it is about.
  const fieldBlocks: Record<HabitField, HTMLElement> = { mode: modeSet, name: nameField, weekly_target: daysSet };
  const markField = (target: HabitField | null, text: string | null) => {
    if (target && text) fieldBlocks[target].after(fieldError);
    for (const key of Object.keys(inputs) as HabitField[]) {
      const element = inputs[key];
      const described = [key === target && text ? "habit-error" : null, hints[key]].filter(Boolean).join(" ");
      if (key === target && text) element.setAttribute("aria-invalid", "true");
      else element.removeAttribute("aria-invalid");
      if (described) element.setAttribute("aria-describedby", described);
      else element.removeAttribute("aria-describedby");
    }
    fieldError.textContent = text ?? "";
    fieldError.hidden = !text;
  };
  const focusField = (target: HabitField, text: string) => {
    const element =
      target === "weekly_target"
        ? (radios.find((radio) => radio.checked) ?? radios[0])
        : target === "mode"
          ? modeRadios[habitForm.mode]
          : (inputs[target] as HTMLInputElement);
    if (document.activeElement === element) announce(text);
    else element.focus();
  };
  return { daysSet, focusField, markField, modeRadios, modeSet, name, nameField, radios, showForm };
}

// Setup without an account: one form, saved to the board over the cable. One
// screen for typing and sending, so focus stays where it was.
// Focus order: name, modes, days (Goal only), when the day starts, Save.
function localScreen(ctx: PageContext, snapshot: RunnerSnapshot): Screen {
  const { runner } = ctx;
  const { info, local } = snapshot.state.ctx;
  // What the board runs already, or what was sent and refused.
  startHabitForm("local");
  if (local) fillHabitForm(local.habit);
  const fields = habitFields(LOCAL_STEP.daysHint, () => undefined);
  const dayReset = h("input", { "aria-describedby": "day-reset-hint", id: "day-reset", name: "day-reset", required: true, type: "time" });
  dayReset.value = local?.dayReset ?? "00:00";
  const timezone = browserTimezone();
  const submit = h("button", { class: "btn btn-primary", type: "submit" }, LOCAL_STEP.save);
  const account = ctx.auth ? button(LOCAL_STEP.account, () => runner.send({ type: "USE_ACCOUNT" }), "quiet") : null;
  const errorArea = h("div", { class: "save-error" });
  const form = h(
    "form",
    { class: "choice", novalidate: true },
    fields.nameField,
    fields.modeSet,
    fields.daysSet,
    field("day-reset", LOCAL_STEP.dayResetLabel, dayReset, LOCAL_STEP.dayResetHint(clockTime(new Date(2026, 0, 1, 3)))),
    timezone ? para(localClockLine(timezone, clockTime(new Date())), "note") : null,
    errorArea,
    h("div", { class: "actions" }, submit, account, button("Start over", () => runner.cancel(), "quiet")),
  );
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (snapshot.state.name !== "local_setup") return;
    habitForm.name = fields.name.value;
    runner.send({
      dayReset: dayReset.value,
      habit: { mode: habitForm.mode, name: habitForm.name, weeklyTarget: habitForm.mode === "goal" ? habitForm.weeklyTarget : null },
      timezone,
      type: "LOCAL_ENTERED",
    });
  });

  const showError = (target: LocalField | null, text: string) => {
    if (target && target !== "day_reset") {
      fields.markField(target, text);
      fields.focusField(target, text);
      return;
    }
    errorArea.append(alertText(text));
    (target === "day_reset" ? dayReset : submit).focus();
  };
  let shownError: unknown = null;
  const update = (next: RunnerSnapshot) => {
    snapshot = next;
    const busy = next.state.name === "sending_local";
    for (const element of [fields.name, fields.modeRadios.simple, fields.modeRadios.goal, ...fields.radios, dayReset, submit]) element.disabled = busy;
    if (account) account.disabled = busy;
    submit.textContent = busy ? "Saving" : LOCAL_STEP.save;
    const { localError } = next.state.ctx;
    if (localError === shownError) return;
    shownError = localError;
    fields.markField(null, null);
    errorArea.textContent = "";
    if (localError) showError(localError.field, localErrorMessage(localError.code));
  };
  update(snapshot);
  return { body: [para(info?.standalone ? LOCAL_STEP.introAgain : LOCAL_STEP.intro), form], key: "local", title: LOCAL_STEP.title, update };
}

// The habit step of a new board, on one screen: the name ("Main habit" to
// start), the mode (Simple or Goal, Goal to start), and for Goal the days
// a week (3 to start). The machine checks the entry (lib/setup/habit.ts); the
// page points at the field. One screen for naming, saving and finalizing, so
// focus stays in the form while the cloud works.
// Focus order: name, the two modes (one tab stop, arrows move), the days (Goal
// only, one tab stop), Finish setup, Skip for now.
function namingScreen(ctx: PageContext, snapshot: RunnerSnapshot): Screen {
  const { runner } = ctx;
  const resumed = snapshot.state.ctx.namingResumed;
  const boardUid = snapshot.state.ctx.namingBoardUid;
  // The board waiting is the one plugged in (signed in again mid-step, or set up earlier).
  const thisBoard = resumed && boardUid !== null && boardUid === snapshot.state.ctx.hardwareUid;

  startHabitForm("account", suggestedHabit(snapshot.state.ctx));

  // The opening line follows the mode picked.
  const intro = para("");
  const showIntro = () => {
    intro.textContent = habitIntro({ mode: habitForm.mode, resumed, resumedThisBoard: thisBoard, simpleUnsupported: snapshot.state.ctx.simpleUnsupported });
  };
  const fields = habitFields(HABIT_STEP.daysHint, showIntro);
  const { daysSet, focusField, markField, modeRadios, modeSet, name, nameField, radios, showForm } = fields;
  showIntro();

  const shownBefore = shownBeforeNote(ctx, snapshot.state.name !== "naming");
  const submit = h("button", { class: "btn btn-primary", type: "submit" }, HABIT_STEP.finish);
  // This board's own step: finish with the suggested habit.
  const skip = resumed
    ? null
    : button(
        HABIT_STEP.skip,
        () => {
          if (snapshot.state.name !== "naming") return;
          // The form shows what is sent, so a Try again sends the same.
          fillHabitForm(suggestedHabit(snapshot.state.ctx));
          if (snapshot.state.ctx.simpleUnsupported) habitForm.mode = "goal";
          showForm();
          runner.send({ type: "KEEP_DEFAULTS" });
        },
        "quiet",
      );
  const notNow = resumed ? button("Not now", () => runner.send({ type: "SKIP_NAMING" }), "quiet") : null;
  // After a refusal trying again cannot change (not the owner any more, the
  // session gone): the only way on.
  const goOn = button("Continue without it", () => runner.send({ type: "SKIP_NAMING" }), "secondary");
  goOn.hidden = true;
  // A failed save: a new element each time, read out once.
  const saveArea = h("div", { class: "save-error" });
  const busyLine = h("p", { class: "note", hidden: true }, "");

  const form = h(
    "form",
    { class: "choice", novalidate: true },
    nameField,
    modeSet,
    daysSet,
    shownBefore.element,
    saveArea,
    busyLine,
    h("div", { class: "actions" }, submit, skip, notNow, goOn),
  );

  // Simple refused (old firmware): the form switches to Goal itself and
  // Simple can no longer be picked; focus goes to the days.
  const useGoal = () => {
    habitForm.mode = "goal";
    showForm();
    showIntro();
    (radios.find((radio) => radio.checked) ?? radios[0]).focus();
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (snapshot.state.name !== "naming") return;
    habitForm.name = name.value;
    runner.send({
      habit: { mode: habitForm.mode, name: habitForm.name, weeklyTarget: habitForm.mode === "goal" ? habitForm.weeklyTarget : null },
      type: "HABIT_ENTERED",
    });
  });

  let shownError: unknown = undefined;
  const update = (next: RunnerSnapshot) => {
    snapshot = next;
    const { habitError } = next.state.ctx;
    const final = habitError?.code === "not_owner" || habitError?.code === "session_gone";
    const busy = next.state.name !== "naming";
    // The board turned out not to run Simple: the intro no longer says it does.
    showIntro();
    for (const element of [name, modeRadios.simple, modeRadios.goal, ...radios]) element.disabled = busy || final;
    if (next.state.ctx.simpleUnsupported) modeRadios.simple.disabled = true;
    shownBefore.setBusy(busy || final);
    submit.disabled = busy;
    submit.hidden = final;
    goOn.hidden = !final;
    for (const quiet of [skip, notNow]) {
      if (!quiet) continue;
      quiet.disabled = busy;
      quiet.hidden = final;
    }
    busyLine.hidden = !busy;
    busyLine.textContent = next.state.name === "finalizing" ? "Finishing setup…" : busy ? "Saving your habit…" : "";
    submit.textContent = busy ? "Saving" : habitError && (habitError.code === "save_failed" || habitError.code === "finalize_failed") ? "Try again" : HABIT_STEP.finish;
    if (busy) {
      if (shownError !== null) markField(null, null);
      saveArea.textContent = "";
      shownError = null;
      return;
    }
    if (habitError === shownError) return;
    shownError = habitError;
    saveArea.textContent = "";
    if (!habitError) {
      markField(null, null);
      return;
    }
    if (habitError.code === "simple_unsupported") {
      markField(null, null);
      saveArea.append(alertText(habitSaveMessage("simple_unsupported")));
      useGoal();
      return;
    }
    if (habitError.code === "not_owner" || habitError.code === "session_gone" || habitError.code === "save_failed" || habitError.code === "finalize_failed") {
      markField(null, null);
      saveArea.append(alertText(habitSaveMessage(habitError.code)));
      (final ? goOn : submit).focus();
      return;
    }
    const text = habitEntryMessage(habitError.code);
    markField(habitError.field, text);
    if (habitError.field) focusField(habitError.field, text);
  };
  update(snapshot);

  return {
    body: [
      intro,
      // Which board is being finished, when it is not the one plugged in.
      resumed && boardUid && !thisBoard ? h("dl", { class: "facts" }, h("dt", {}, "Board ID"), h("dd", { class: "mono" }, boardUid)) : null,
      form,
    ].filter(Boolean) as HTMLElement[],
    key: `naming:${resumed}:${boardUid ?? ""}`,
    title: HABIT_STEP.title,
    update,
  };
}

function link(label: string, href: string, kind: "primary" | "secondary" = "primary") {
  return h("a", { class: `btn btn-${kind}`, href, rel: "noopener noreferrer", target: href.startsWith("..") ? "_self" : "_blank" }, label);
}

// A QR code as one path, black on a white plate with the border it needs.
function qrPicture(text: string, label: string): SVGElement | null {
  const squares = qrSquares(text);
  if (!squares) return null;
  const ns = "http://www.w3.org/2000/svg";
  const size = squares.length + 8;
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
  svg.setAttribute("class", "qr");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", label);
  svg.setAttribute("shape-rendering", "crispEdges");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", squares.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x + 4} ${y + 4}h1v1h-1z` : ""))).join(""));
  svg.append(path);
  return svg;
}

// The app for a board in an account: a code that opens the App Store, and the browser.
function appPart(ctx: PageContext): HTMLElement[] {
  const web = ctx.webAppUrl ? link("Open the web app", ctx.webAppUrl, IPHONE_APP_URL ? "secondary" : "primary") : null;
  if (!IPHONE_APP_URL) return web ? [h("div", { class: "actions" }, web)] : [];
  const email = ctx.auth?.isSignedIn() ? ctx.auth.email() : null;
  return [
    h("h2", { class: "sub" }, APP_PART.title),
    h(
      "div",
      { class: "home" },
      qrPicture(IPHONE_APP_URL, "QR code that opens the AddOne app in the App Store"),
      h("div", { class: "stack" }, para(APP_PART.phone(email)), web ? para(APP_PART.web, "note") : null, web ? h("div", { class: "actions" }, web) : null),
    ),
    h("p", { class: "note" }, h("a", { href: IPHONE_APP_URL, rel: "noopener noreferrer", target: "_blank" }, "Open the App Store page")),
  ];
}

// "Want the AddOne app too?" on the last screen of a board without an account.
function addToApp(ctx: PageContext, linkLost: boolean): HTMLElement {
  if (!ctx.auth) return h("section", { class: "offer" }, h("h2", { class: "sub" }, LOCAL_DONE.appTitle), para(LOCAL_DONE.appBody), h("p", { class: "note" }, ...rich(LOCAL_DONE.elsewhere)));
  const email = ctx.auth.isSignedIn() ? ctx.auth.email() : null;
  return h(
    "section",
    { class: "offer" },
    h("h2", { class: "sub" }, LOCAL_DONE.appTitle),
    para(LOCAL_DONE.appBody),
    !linkLost ? para(email ? WAY_STEP.signedInAs(email) : LOCAL_DONE.how, "note") : null,
    linkLost ? para(LOCAL_DONE.replug, "note") : h("div", { class: "actions" }, button(LOCAL_DONE.add, () => ctx.runner.send({ type: "USE_ACCOUNT" }), "secondary")),
  );
}

// The board on the home Wi-Fi: a code for the phone, and under "does not open" the
// two addresses and the way to another Wi-Fi. The link carries a key made for it, so the page
// opens without the code on the lights.
function homePart(ctx: PageContext, home: HomeInfo, linkLost: boolean): HTMLElement[] {
  const change = (label: string) => (linkLost ? null : button(label, () => ctx.runner.send({ type: "CHANGE_HOME_WIFI" }), "quiet"));
  if (!home.address) {
    return [para(`${home.network}: ${HOME_STEP.noAddress}`, "note warn"), h("div", { class: "actions" }, change(HOME_STEP.another))];
  }
  const address = `http://${home.address}/${home.key ? `#k=${home.key}` : ""}`;
  const picture = qrPicture(address, "QR code that opens your board on a phone");
  const facts = h("dl", { class: "facts" }, h("dt", {}, "Wi-Fi"), h("dd", {}, home.network), h("dt", {}, "Address"), h("dd", {}, home.name ? `http://${home.name}` : "", home.name ? h("br") : null, `http://${home.address}`));
  return [
    h("h2", { class: "sub" }, LOCAL_DONE.pageTitle),
    h("div", { class: "home" }, picture, h("div", { class: "stack" }, para(HOME_STEP.phone), h("div", { class: "actions" }, link(HOME_STEP.open, address)))),
    h("details", { class: "note" }, h("summary", {}, HOME_STEP.help), facts, para(HOME_STEP.trouble), para(HOME_STEP.wifiChanged), h("div", { class: "actions" }, change(HOME_STEP.another))),
  ];
}

// Who sees the board. Someone who answered before gets the same again, and the habit step
// says so (the last screen, after a "Keep private"). Everyone else is asked once, after the habit is saved and before the last screen;
// until they answer, the board stays hidden. "none" too when the call fails or the community
// is off: the page then says nothing, and the app asks.
const showing = perSignIn<BoardShowing>();
// Someone else may be signed in since: the question is not for them.
let questionDropped = false;
// Draws the screen again: the question is the page's own step, the machine is done.
let redraw: () => void = () => undefined;
// On the habit step, for someone who answered "Show" before.
function shownBeforeNote(ctx: PageContext, busy: boolean) {
  const element = h("div", {});
  const fill = () => {
    const now = showing.get();
    if (!now || !maySayShowing(now, { busy, said: element.childElementCount > 0 })) return;
    now.seen = true;
    element.replaceChildren(para(newBoardShown(now.name), "note"));
  };
  // Too late once the habit is saved and this step is gone.
  void showing.read(() => readShowing(ctx.auth)).then(() => element.isConnected && fill());
  fill();
  return {
    element,
    setBusy(next: boolean) {
      busy = next;
      fill();
    },
  };
}

// First and last name, and the @username: each only where the person has none yet. They write
// to `now`, so they survive a new drawing of the step.
function nameFields(now: BoardShowing, onChange: () => void) {
  const make = (id: string, value: string, extra: Record<string, string>, onInput: (value: string) => void) => {
    const input = h("input", { id, name: id, type: "text", ...extra });
    input.value = value;
    input.addEventListener("input", () => {
      onInput(input.value);
      onChange();
    });
    return input;
  };
  const suggest = () => {
    if (now.usernameSaved || now.usernameTyped) return;
    now.username = suggestUsername(now.first, now.last);
    username.value = now.username ? `@${now.username}` : "";
  };
  const first = make("first-name", now.first, { autocomplete: "given-name", maxlength: "40" }, (value) => {
    now.first = value;
    suggest();
  });
  const last = make("last-name", now.last, { autocomplete: "family-name", maxlength: "40" }, (value) => {
    now.last = value;
    suggest();
  });
  const username = make("username", now.username ? `@${now.username}` : "", { autocapitalize: "none", autocomplete: "off", maxlength: "30", spellcheck: "false" }, (value) => {
    now.username = normalizeHandleInput(value);
    now.usernameTyped = now.username !== "";
  });
  const all = [first, last, username];
  const error = h("div", { id: "names-error" });
  const mark = (target: HTMLInputElement | null, text: string | null) => {
    for (const input of all) {
      if (input === target) {
        input.setAttribute("aria-invalid", "true");
        input.setAttribute("aria-describedby", "names-error");
      } else {
        input.removeAttribute("aria-invalid");
        input.removeAttribute("aria-describedby");
      }
    }
    error.replaceChildren(...(text ? [alertText(text)] : []));
    target?.focus();
  };
  const askUsername = !now.usernameSaved;
  return {
    // What was typed (names: null when they have one already), or null after saying what is missing.
    check(): { names: { first: string; last: string; shown: string } | null } | null {
      const names = checkNames(now.first, now.last);
      if (now.needsName && (!names.ok || names.shown === null)) {
        mark(names.ok || names.field === "first" ? first : last, names.ok || names.problem !== "tooLong" ? SHOWING.missing : NAME_PROBLEMS.tooLong);
        return null;
      }
      const problem = now.usernameSaved ? null : validateHandle(now.username);
      if (problem) {
        mark(username, problem);
        return null;
      }
      mark(null, null);
      return { names: now.needsName && names.ok && names.shown !== null ? { first: names.first, last: names.last, shown: names.shown } : null };
    },
    element: h(
      "div",
      { class: "names" },
      now.needsName ? h("div", { class: "name-row" }, field("first-name", SHOWING.first, first), field("last-name", SHOWING.last, last)) : null,
      askUsername ? field("username", SHOWING.username, username) : null,
      error,
    ),
    refused: () => mark(first, SHOWING.refused),
    setBusy(busy: boolean) {
      for (const input of all) input.disabled = busy || (input === username && now.usernameSaved);
    },
    // They have one already, chosen elsewhere: it stays, and nothing is shared before their yes.
    theirs() {
      username.value = `@${now.username}`;
      username.disabled = true;
      error.replaceChildren(alertText(SHOWING.theirs(now.username)));
      onChange();
    },
    // Somebody has it: the next idea goes into the field, for a yes or another one.
    taken() {
      const was = now.username;
      const next = now.usernameIdeaUsed ? "" : suggestUsername(was, "", 10 + Math.floor(Math.random() * 90));
      now.usernameIdeaUsed = next !== "";
      if (next) {
        now.username = next;
        username.value = `@${next}`;
      }
      mark(username, SHOWING.taken(was, next));
      onChange();
    },
  };
}

// What others will see: the person's board after its first day, with the name and the username
// as they are typed.
function sharingPicture(now: BoardShowing, habit: string | null) {
  const weekday = (new Date().getDay() + 6) % 7;
  const lights = (pixels: readonly BoardPixel[], todayAt: number) => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "mini-board");
    svg.setAttribute("viewBox", "0 0 214 84");
    const lit = new Map(pixels.map((pixel) => [`${pixel.col}:${pixel.row}`, pixel.color]));
    for (let col = 0; col < 21; col += 1) {
      for (let row = 0; row < 8; row += 1) {
        const color = lit.get(`${col}:${row}`);
        const rect = document.createElementNS(ns, "rect");
        rect.setAttribute("x", String(col * 10 + 3));
        rect.setAttribute("y", String(row * 10 + 3));
        rect.setAttribute("width", "8");
        rect.setAttribute("height", "8");
        rect.setAttribute("rx", "2");
        rect.setAttribute("fill", color ?? "#1d1e21");
        if (color && col === 0 && row === todayAt) rect.setAttribute("class", "today");
        svg.append(rect);
      }
    }
    return svg;
  };
  const ownName = h("span", {});
  const ownUsername = h("span", { class: "person-username" });
  const ownFace = h("span", { "aria-hidden": "true", class: "face" });
  const update = () => {
    const name = now.needsName ? `${now.first} ${now.last}`.replace(/\s+/g, " ").trim() : now.name;
    ownName.textContent = name || SHOWING.exampleName;
    ownFace.textContent = [...(name || SHOWING.exampleName)][0]?.toUpperCase() ?? "";
    ownUsername.textContent = now.username ? `@${now.username}` : "";
  };
  update();
  const element = h(
    "div",
    { class: "person" },
    ownFace,
    h("div", { class: "person-who" }, h("p", { class: "person-name" }, ownName, ownUsername), h("p", { class: "person-habit" }, habit ?? SHOWING.exampleHabit)),
    lights(practicePixels({ history: false, pressed: true, weekday, weeklyTarget: 7 }), weekday),
  );
  return { element, update };
}

// The question before the last screen, or null when there is nothing (more) to ask. While
// the account is being asked whether it was answered, a short wait.
const SHOWING_WAIT_MS = 5_000;
let showingWait: ReturnType<typeof setTimeout> | null = null;

function forgetShowing(dropQuestion: boolean) {
  showing.clear();
  questionDropped = dropQuestion;
  if (showingWait) clearTimeout(showingWait);
  showingWait = null;
}

function showingScreen(ctx: PageContext, habit: string | null, daysRestored: boolean): Screen | null {
  if (questionDropped || !ctx.auth?.isSignedIn()) return null;
  const now = showing.get();
  if (!now) {
    void showing.read(() => readShowing(ctx.auth)).then(() => redraw());
    // No answer in time: the board stays hidden, and the app asks.
    showingWait ??= setTimeout(() => {
      showingWait = null;
      if (!showing.get()) questionDropped = true;
      redraw();
    }, SHOWING_WAIT_MS);
    return { body: workingBody(DAYS_STEP.checking), key: "showing:wait", title: DAYS_STEP.title };
  }
  if (showingWait) clearTimeout(showingWait);
  showingWait = null;
  if (now.kind !== "ask") return null;

  // After a sign-out or another sign-in, also in another tab, it must not act for the next person.
  const isTheirs = () => showing.get() === now;
  const leave = (kind: "none" | "shown" | "private") => {
    if (!isTheirs()) return;
    now.kind = kind;
    now.seen = kind !== "none";
    now.answeredNow = kind !== "none";
    redraw();
  };
  const several = now.boards > 1;
  const picture = sharingPicture(now, habit);
  const names = now.needsName || !now.usernameSaved ? nameFields(now, () => picture.update()) : null;
  if (now.refused) names?.refused();
  const errorArea = h("div", {});
  const show = button(several ? SHOWING.showSeveral : SHOWING.show, () => void onShow());
  const keep = button(SHOWING.keep, () => void onKeep(), "secondary");
  // Only after neither answer could be saved: the way on.
  const goOn = button("Continue", () => leave("none"), "quiet");
  goOn.hidden = true;
  const setBusy = (busy: boolean) => {
    names?.setBusy(busy);
    for (const element of [show, keep, goOn]) element.disabled = busy;
    if (busy) errorArea.replaceChildren();
  };
  const say = (text: string) => {
    setBusy(false);
    errorArea.replaceChildren(alertText(text));
  };
  const onShow = async () => {
    const typed = names ? names.check() : null;
    if (names && !typed) return;
    setBusy(true);
    let outcome: ReturnType<typeof shownOutcome> = "failed";
    try {
      if (typed?.names) await ctx.auth?.saveOwnName(typed.names.first, typed.names.last);
      if (!isTheirs()) return;
      // Before the board shows: without one the server would make one up.
      if (!now.usernameSaved) {
        const saved = (await ctx.auth?.saveOwnUsername(now.username)) ?? null;
        if (!isTheirs()) return;
        if (saved === null) {
          setBusy(false);
          return names?.taken();
        }
        // Another one, if they chose it in the app in the meantime: they see it before sharing.
        const same = saved === now.username;
        now.username = saved;
        now.usernameSaved = true;
        if (!same) {
          setBusy(false);
          return names?.theirs();
        }
      }
      outcome = await sharePressed(ctx.auth, now, typed?.names?.shown ?? null, isTheirs);
    } catch {
      // The name or username was not saved, so nothing is shared yet.
    }
    if (!isTheirs()) return;
    if (outcome === "shown") {
      now.name = typed?.names?.shown ?? now.name;
      return leave("shown");
    }
    if (outcome === "refused") {
      setBusy(false);
      if (names && now.needsName) return names.refused();
      // The name they had can't be shown: ask for another.
      now.needsName = true;
      now.refused = true;
      return redraw();
    }
    say(outcome === "tooMany" ? SHOWING.tooMany : now.unsure ? SHOWING.unsure : SHOWING.failed);
    show.focus();
  };
  const onKeep = async () => {
    setBusy(true);
    const saved = await Promise.resolve(ctx.auth?.rpc("set_my_boards_shown", { p_display_name: null, p_shown: false }))
      .then((answer) => shownOutcome(answer) === "shown")
      .catch(() => false);
    if (!isTheirs()) return;
    if (saysPrivate(saved, now)) return leave("private");
    say(SHOWING.keepFailed);
    goOn.hidden = false;
    keep.focus();
  };
  return {
    body: [
      para(SHOWING.intro),
      picture.element,
      names ? names.element : null,
      errorArea,
      h("div", { class: "actions" }, show, keep, goOn),
      h("p", { class: "note" }, SHOWING.whatShared(several, daysRestored), h("br"), SHOWING.whatPrivate(several), now.appHabit ? h("br") : null, now.appHabit ? SHOWING.whatAppHabit : null),
    ].filter(Boolean) as HTMLElement[],
    key: `showing:ask:${now.needsName}`,
    title: several ? SHOWING.titleSeveral : SHOWING.title,
  };
}

// On the last screen: what was answered, now or before.
function shownNote(daysRestored: boolean): HTMLElement | null {
  const now = showing.get();
  const kind = showingNote(now, daysRestored);
  if (!kind) return null;
  const note = para(kind === "shown" ? newBoardShown(now?.name ?? "") : SHOWING.private);
  note.dataset.shownNote = "";
  return note;
}

function wiredAfter(): HTMLElement {
  return h("div", { class: "note" }, h("strong", {}, WIRED_AFTER.title), h("ol", { class: "next" }, ...WIRED_AFTER.steps.map((step) => h("li", {}, ...rich(step)))));
}

// The end of the practice copy: the pretend button, and what a board looks like after a while.
const practiceDays = { history: false, pressed: false };
let practiceChanged = () => {};

function practiceDoneScreen(ctx: PageContext): Screen {
  const change = (next: Partial<typeof practiceDays>) => {
    Object.assign(practiceDays, next);
    practiceChanged();
  };
  return {
    body: [
      para(PRACTICE.body),
      h(
        "div",
        { class: "actions" },
        button(PRACTICE.press, () => change({ pressed: !practiceDays.pressed })),
        button(PRACTICE.history, () => change({ history: true }), "secondary"),
      ),
      h("div", { class: "actions" }, link(PRACTICE.build, REPOSITORY_URL, "secondary"), button(PRACTICE.again, () => location.reload(), "quiet")),
    ],
    key: "done:practice",
    title: PRACTICE.title,
  };
}

function doneScreen(ctx: PageContext, snapshot: RunnerSnapshot): Screen {
  const { flow, habit } = snapshot.state.ctx;
  // Its habit is saved, or its days are on their way: one question is left.
  const question = asksShowing(snapshot.state) ? showingScreen(ctx, habit?.name ?? null, snapshot.state.ctx.daysRestored) : null;
  if (question) return question;
  if (isPracticeCopy(document)) return practiceDoneScreen(ctx);
  const { local, localAck } = snapshot.state.ctx;
  if (local && localAck) {
    const { home, linkLost } = snapshot.state.ctx;
    const network = home?.network ? home : null;
    return {
      body: [
        para(LOCAL_STEP.done),
        ...(network ? homePart(ctx, network, linkLost) : []),
        // On the Wi-Fi it asks for the time by itself.
        network ? null : localAck.keepsTime ? para(LOCAL_STEP.keepsTime) : para(LOCAL_STEP.losesTime, "note"),
        network ? null : para(LOCAL_STEP.doneAgain),
        addToApp(ctx, linkLost),
        wiredAfter(),
        h(
          "div",
          { class: "actions" },
          home && !network && !linkLost ? button(HOME_STEP.later, () => ctx.runner.send({ type: "CHANGE_HOME_WIFI" }), "secondary") : null,
          button("Set up another board", () => ctx.runner.cancel(), network ? "quiet" : "secondary"),
        ),
      ].filter(Boolean) as HTMLElement[],
      key: `done:local:${linkLost}:${ctx.auth?.email() ?? ""}`,
      title: LOCAL_DONE.title,
    };
  }
  if (snapshot.state.ctx.keptWifi) {
    return {
      body: [
        para(KEEP_WIFI.doneBody),
        wiredAfter(),
        h("div", { class: "actions" }, ctx.webAppUrl ? link("Open the web app", ctx.webAppUrl) : null, button("Set up another board", () => ctx.runner.cancel(), ctx.webAppUrl ? "quiet" : "secondary")),
      ],
      key: "done:kept",
      title: snapshot.state.ctx.flashed ? KEEP_WIFI.doneTitleUpdated : KEEP_WIFI.doneTitle,
    };
  }
  const another = button("Set up another board", () => ctx.runner.cancel(), habit && (IPHONE_APP_URL || ctx.webAppUrl) ? "quiet" : "secondary");
  if (habit) {
    // A new board with its habit: where to use it from now on.
    return {
      body: [
        h("dl", { class: "facts" }, h("dt", {}, "Habit"), h("dd", {}, habit.name), h("dt", {}, "Mode"), h("dd", {}, habitModeLine((snapshot.state.ctx.savedMode ?? habit).weeklyTarget))),
        para(APP_PART.days),
        shownNote(false),
        ...appPart(ctx),
        wiredAfter(),
        h("div", { class: "actions" }, another),
      ].filter(Boolean) as HTMLElement[],
      key: "done:habit",
      title: APP_PART.ready,
    };
  }
  if (snapshot.state.ctx.daysRestored) {
    return {
      body: [para(snapshot.state.ctx.daysFromApp ? DAYS_STEP.fromApp : DAYS_STEP.restored), shownNote(true), ...appPart(ctx), wiredAfter(), h("div", { class: "actions" }, another)].filter(Boolean) as HTMLElement[],
      key: "done:days",
      title: APP_PART.ready,
    };
  }
  const recovery = flow === "recovery";
  // The habit step ended on a refusal (Continue without it).
  const refusal = snapshot.state.ctx.habitError?.code;
  if (refusal === "not_owner" || refusal === "session_gone") {
    return {
      body: [
        para(
          refusal === "not_owner"
            ? "This board is no longer in your account. Whoever owns it now can name its habit in the AddOne app."
            : "Its habit was not named here. Open the AddOne app to see your boards.",
        ),
        h("div", { class: "actions" }, another),
      ].filter(Boolean) as HTMLElement[],
      key: `done:${refusal}`,
      title: refusal === "not_owner" ? "Setup ended" : "Setup ended here",
    };
  }
  return {
    body: [
      para(recovery ? RECOVERY_DONE.body : "Open the AddOne app to name your habit."),
      h("div", { class: "actions" }, another),
      wiredAfter(),
    ].filter(Boolean) as HTMLElement[],
    key: `done:${recovery}`,
    title: recovery ? RECOVERY_DONE.title : "Your board is set up",
  };
}

function screenFor(ctx: PageContext, snapshot: RunnerSnapshot): Screen {
  const { runner } = ctx;
  const { state } = snapshot;
  const startOver = () => button("Start over", () => runner.cancel(), "quiet");
  switch (state.name) {
    case "choose_path":
      return intro(ctx, snapshot);
    case "unsupported_browser": {
      const message = UNSUPPORTED[ctx.verdict as keyof typeof UNSUPPORTED] ?? UNSUPPORTED.no_serial;
      const { accountChecked, signedIn, unfinished } = state.ctx;
      // Naming a board's habit needs no USB: offered here too.
      if (signedIn && unfinished) {
        return {
          body: [
            para("A board in your account still needs its habit. Until it has one, the AddOne app does not show it. Naming it needs no USB."),
            h("div", { class: "actions" }, button("Name the habit", () => runner.send({ type: "RESUME_NAMING" }))),
            para(message.body, "note"),
          ],
          key: "unsupported:unfinished",
          title: "Finish setting up your board",
        };
      }
      const finishPart = !ctx.auth
        ? null
        : signedIn
          ? accountChecked
            ? para("No board in your account is waiting for its habit.", "note")
            : null
          : h(
              "div",
              { class: "stack" },
              para("Started setting up a board on a computer and closed the page before naming its habit? You can finish that here."),
              h("div", { class: "actions" }, button("Sign in to finish a board", () => runner.send({ type: "SIGN_IN_TO_FINISH" }), "secondary")),
            );
      return {
        body: [para(message.body), ctx.verdict === "ios" ? h("p", { class: "body" }, ...rich(FINISHED_BOARD)) : null, finishPart].filter(Boolean) as HTMLElement[],
        key: `unsupported:${signedIn}:${accountChecked}`,
        title: message.title,
      };
    }
    case "connecting":
      return {
        body: [para("Pick it in the list your browser shows. If it is not there, try another cable."), h("div", { class: "actions" }, startOver())],
        key: "connecting",
        title: "Choose your board",
      };
    case "probing":
      return {
        body: workingBody("The page goes on by itself. Nothing is changed on your board yet.", () => runner.cancel()),
        key: "probing",
        title: "Checking your board",
      };
    case "plan_ready":
      return state.ctx.plan
        ? state.ctx.eraseStep === "asking"
          ? eraseOwnScreen(ctx, state.ctx.plan, state.ctx.owner === "mine")
          : state.ctx.eraseStep === "waiting"
            ? { body: workingBody("This takes a moment.", () => runner.cancel()), key: "erase-own:waiting", title: ERASE_OWN.waiting }
            : planScreen(ctx, state.ctx.plan, state.ctx.choiceError)
        : { body: [h("div", { class: "actions" }, startOver())], key: "plan-missing", title: "Something went wrong" };
    case "flashing":
      return flashingScreen(snapshot);
    case "reading_board":
      return { body: workingBody("Waiting for it to answer. Keep it plugged in."), key: "reading", title: "Starting your board" };
    case "testing":
      return testingScreen(ctx, snapshot);
    case "local_setup":
    case "sending_local":
      return localScreen(ctx, snapshot);
    case "checking_home":
      return { body: workingBody("This takes a few seconds."), key: "home:checking", title: "Asking your board" };
    case "home_wifi":
      return wifiScreen(ctx, snapshot);
    case "joining_home":
      return {
        body: [...workingBody(`Joining ${lastSsid}. This takes up to a minute. Keep it plugged in.`), h("div", { class: "actions" }, button("Stop", () => runner.send({ type: "SKIP_HOME_WIFI" }), "quiet"))],
        key: "home:joining",
        title: HOME_STEP.connecting,
      };
    case "signing_in":
      return signInScreen(ctx, snapshot);
    case "creating_session":
    case "binding":
      return {
        body: workingBody("This takes a moment. Nothing is sent to the board yet.", () => runner.cancel()),
        key: "linking",
        title: "Adding the board to your account",
      };
    case "choosing_wifi":
      return wifiScreen(ctx, snapshot);
    case "sending":
      return { body: workingBody("Keep the board plugged in."), key: "sending", title: "Sending the Wi-Fi details" };
    case "waiting_for_board":
      return waitingScreen(ctx, snapshot);
    case "checking_claim":
      return { body: workingBody("This takes a moment."), key: "checking-claim", title: "Asking whether your board has joined" };
    case "checking_account":
      return { body: workingBody("This takes a moment."), key: "checking", title: "Checking your account" };
    case "checking_days": {
      const failed = state.ctx.habitError !== null;
      if (state.ctx.daysChoice === "ask") {
        return {
          body: [
            para(DAYS_STEP.ask),
            h(
              "div",
              { class: "actions" },
              button(DAYS_STEP.keep, () => ctx.runner.send({ type: "KEEP_BOARD_DAYS" })),
              button(DAYS_STEP.bringBack, () => ctx.runner.send({ type: "BRING_DAYS_BACK" }), "secondary"),
            ),
            para(DAYS_STEP.bringBackNote, "note"),
          ],
          key: "days:ask",
          title: DAYS_STEP.askTitle,
        };
      }
      return {
        body: failed
          ? [alertText(DAYS_STEP.failed), h("div", { class: "actions" }, button("Try again", () => ctx.runner.send({ type: "RETRY" })))]
          : workingBody(DAYS_STEP.checking),
        key: `days:${failed}`,
        title: DAYS_STEP.title,
      };
    }
    case "naming":
    case "saving_habit":
    case "finalizing":
      return namingScreen(ctx, snapshot);
    case "done":
      return doneScreen(ctx, snapshot);
    case "failed": {
      const failure = state.failure;
      const code = failure?.code ?? "";
      if (failure !== lastFailure) {
        lastFailure = failure;
        failures.set(code, (failures.get(code) ?? 0) + 1);
      }
      const message = failureMessage(code, snapshot.fault, failure?.message ?? null, state.ctx.flow, {
        again: (failures.get(code) ?? 0) > 1,
        everyPort,
        linux: /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent),
      });
      // The primary button is the step the message recommends.
      const canRetry = Boolean(failure?.retryTo) && !message.noRetry;
      const retryFirst = canRetry && message.primary !== "start_over";
      const otherAccount = message.primary === "other_account" && ctx.auth !== null && state.ctx.info !== null;
      const email = otherAccount ? ctx.auth?.email() : null;
      const useOther = () => {
        // Signed out here at once; the server hears of it in its own time.
        void ctx.auth?.signOut();
        runner.send({ type: "OTHER_ACCOUNT" });
      };
      return {
        body: [
          h("p", { class: "body", role: "alert" }, `${email ? `${OTHER_ACCOUNT.signedInAs(email)} ` : ""}${message.body}`),
          message.more ? h("p", { class: "body" }, ...rich(message.more)) : null,
          h(
            "div",
            { class: "actions" },
            retryFirst ? button("Try again", () => runner.retry()) : null,
            otherAccount ? button(OTHER_ACCOUNT.button, useOther) : null,
            // The way around the filtered list (a hidden USB chip).
            snapshot.fault === "no_port" && canRetry && !everyPort
              ? button(PORT_WINDOW.everyPort, () => {
                  everyPort = true;
                  runner.retry();
                }, "secondary")
              : null,
            button("Start over", () => runner.cancel(), retryFirst || otherAccount ? "quiet" : "primary"),
            !retryFirst && canRetry ? button("Try again", () => runner.retry(), "quiet") : null,
          ),
          h("p", { class: "note" }, HELP.before, h("a", { class: "link", href: helpMail(message.title) }, HELP.email), HELP.after),
        ].filter(Boolean) as HTMLElement[],
        key: `failed:${ctx.auth?.email() ?? ""}:${code}:${snapshot.fault ?? ""}:${failures.get(code) ?? 0}`,
        title: message.title,
      };
    }
    default:
      return {
        body: [para("This step is not part of this version of the page."), h("div", { class: "actions" }, startOver())],
        key: `other:${state.name}`,
        title: "Not available yet",
      };
  }
}

// --- Rendering ------------------------------------------------------------------------------

function mount(ctx: PageContext) {
  const root = document.getElementById("app") as HTMLElement;
  root.textContent = "";
  // Left (on a phone: on top): the board and the steps on one panel. Right: the
  // current step alone.
  const caption = h("p", { class: "board-caption" });
  const board = createBoardView();
  const steps = h("ol", { "aria-label": STEPS_LABEL, class: "steps" });
  const phoneStep = h("span", { "aria-hidden": "true", class: "phone-step" });
  const account = h("div", { class: "account" });
  const top = document.querySelector<HTMLElement>("header.top") ?? h("header", { class: "top" });
  top.append(phoneStep, account);
  // The copy the web app serves: the way back to it.
  if (ctx.webAppUrl.startsWith("..")) top.append(h("a", { class: "link top-back", href: ctx.webAppUrl }, BACK_TO_APP));
  const bench = h(
    "aside",
    { "aria-labelledby": "bench-title", class: "bench" },
    h("h2", { class: "sr-only", id: "bench-title" }, BOARD_PANEL_LABEL),
    board.element,
    caption,
    steps,
  );
  const panel = h("section", { "aria-labelledby": "screen-title", class: "panel" });
  const status = h("div", { "aria-live": "polite", class: "sr-only", role: "status" });
  const foot = document.querySelector<HTMLElement>("footer.foot");
  const side = h("main", { class: "side" }, panel, foot);
  announce = (text) => {
    status.textContent = text;
  };
  root.append(top, bench, side, status);

  // Who is signed in, with a way out. Never shows a token.
  const showAccount = () => {
    account.textContent = "";
    const email = ctx.auth?.isSignedIn() ? ctx.auth.email() : null;
    account.hidden = !ctx.auth?.isSignedIn();
    if (!ctx.auth?.isSignedIn()) return;
    account.append(
      h("span", {}, email ? `Signed in as ${email}` : "Signed in"),
      h("button", { class: "link", onclick: () => void ctx.auth?.signOut(), type: "button" }, "Sign out"),
    );
  };
  showAccount();
  ctx.auth?.onAuthChange((change) => {
    showAccount();
    // The next person may be someone else.
    forgetShowing(ctx.runner.snapshot().state.name === "done");
    // The one on the page: a redraw of the same screen builds a note that is never put there.
    document.querySelector<HTMLElement>("[data-shown-note]")?.remove();
    if (change !== "signed_in") clearHabitForm();
    if (change === "signed_out") {
      // Somebody else may use this computer next: no email, network or habit stays
      // in the tab. Before the machine hears of it: its answer draws the next form.
      lastEmail = "";
      lastSsid = "";
    }
    if (change === "signed_in") ctx.runner.send({ type: "SIGNED_IN" });
    else ctx.runner.send({ expired: change === "expired", type: "SIGNED_OUT" });
    if (change === "signed_out") {
      // A screen that stays, such as the home Wi-Fi without an account, keeps its fields.
      for (const id of ["wifi-password", "wifi-ssid"]) {
        const field = document.getElementById(id) as HTMLInputElement | null;
        if (field) field.value = "";
      }
      const { ctx: now, name } = ctx.runner.snapshot().state;
      if (name === "done" && !now.localAck) ctx.runner.cancel();
    }
  });

  if (isPracticeCopy(document)) {
    bench.before(
      h(
        "div",
        { class: "practice", role: "note" },
        h("span", {}, PRACTICE.note),
        h("a", { class: "link", href: REPOSITORY_URL, rel: "noopener noreferrer", target: "_blank" }, PRACTICE.build),
      ),
    );
  } else if (ctx.fakeScenario) {
    const select = h("select", { id: "scenario" });
    for (const scenario of ctx.fakeScenarios) {
      const option = h("option", { value: scenario }, scenario.replace(/_/g, " "));
      if (scenario === ctx.fakeScenario) option.selected = true;
      select.append(option);
    }
    select.addEventListener("change", () => {
      const url = new URL(location.href);
      url.searchParams.set("scenario", select.value);
      location.assign(url.href);
    });
    bench.before(
      h(
        "div",
        { class: "practice", role: "note" },
        h("span", {}, "Practice board. Nothing is written to a real device."),
        h("label", { for: "scenario" }, "Scenario "),
        select,
      ),
    );
  }

  // Leaving while the board is being written, or while it is joining the
  // Wi-Fi, asks first (the browser's own words).
  const holdPage = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = "";
  };
  let holding = false;

  let currentKey = "";
  let shownBefore = false;
  let current: Screen | null = null;
  // A failure stays on the step where it happened, with the same bar.
  let lastStep: StepLabel = "Connect";
  let lastLabels: StepLabel[] | null = null;
  let latest: RunnerSnapshot | null = null;
  let measured = "";
  const live = liveBoard(ctx.auth, () => drawBoard());
  const drawBoard = () => {
    if (!latest) return;
    const { name } = latest.state;
    const { ctx: stateCtx } = latest.state;
    const refusal = stateCtx.habitError?.code;
    const onForm = name === "local_setup" || name === "sending_local" || name === "naming" || name === "saving_habit" || name === "finalizing";
    const saved = stateCtx.habit ? (stateCtx.savedMode ?? stateCtx.habit) : stateCtx.localAck ? (stateCtx.local?.habit ?? null) : null;
    // The board's days are worth asking for once it is known to be in the account.
    live.watch(
      name === "done" || (name === "plan_ready" && stateCtx.owner === "mine") || stateCtx.flow === "recovery"
        ? (stateCtx.namingBoardUid ?? stateCtx.hardwareUid ?? (stateCtx.owner === "mine" ? stateCtx.ownerUid : null))
        : null,
    );
    const picture = boardPicture(name, {
      boardEvent: stateCtx.boardEvent,
      daysRestored: stateCtx.daysRestored,
      flow: stateCtx.flow,
      habit: onForm ? { weeklyTarget: habitForm.mode === "goal" ? habitForm.weeklyTarget : null } : saved,
      info: stateCtx.info,
      linkLost: stateCtx.linkLost,
      live: live.days(),
      namingResumed: stateCtx.namingResumed,
      namingThisBoard: stateCtx.namingBoardUid !== null && stateCtx.namingBoardUid === stateCtx.hardwareUid,
      plan: stateCtx.plan,
      refused: refusal === "not_owner" || refusal === "session_gone",
      usbUnavailable: stateCtx.usbUnavailable,
      wifiSent: stateCtx.provisionSent,
    });
    if (name === "done" && isPracticeCopy(document)) {
      const weeklyTarget = saved?.weeklyTarget ?? null;
      board.draw({ by: "board", caption: "days", pixels: practicePixels({ ...practiceDays, weekday: (new Date().getDay() + 6) % 7, weeklyTarget }) });
      const words = practiceDays.history ? `${PRACTICE.days}${weeklyTarget === null ? "" : ` ${PRACTICE.goalLight}`}` : practiceDays.pressed ? PRACTICE.today : PRACTICE.dark;
      if (caption.dataset.caption !== words) {
        caption.dataset.caption = words;
        caption.replaceChildren(h("span", {}, words));
        if (practiceDays.pressed || practiceDays.history) announce(words);
      }
      return;
    }
    board.draw(picture);
    if (caption.dataset.caption === picture.caption) return;
    caption.dataset.caption = picture.caption;
    caption.replaceChildren(h("span", {}, BOARD_CAPTIONS[picture.caption]));
  };
  habitPicked = drawBoard;
  practiceChanged = drawBoard;

  const draw = (snapshot: RunnerSnapshot) => {
    const { name } = snapshot.state;
    latest = snapshot;
    if (!ctx.fakeScenario && name !== measured) {
      measured = name;
      if (name === "failed") measure("setup_failed", { reason: COUNTED_FAILURES.has(snapshot.state.failure?.code ?? "") ? snapshot.state.failure!.code : "other", step: name });
      else measure(name === "done" ? "setup_done" : "setup_step", { step: name });
    }
    if (HABIT_FORM_CLEARED_IN.has(name)) {
      clearHabitForm();
      // The last screen still needs the answer.
      if (name !== "done") forgetShowing(false);
    }
    if (holdsPage(name) !== holding) {
      holding = holdsPage(name);
      if (holding) window.addEventListener("beforeunload", holdPage);
      else window.removeEventListener("beforeunload", holdPage);
    }
    if (name === "choose_path") {
      if (cancelledNote) cancelledShown = true;
    } else if (name !== "waiting_for_board") {
      cancelledShown = false;
    }
    if (name !== "waiting_for_board") cancelledNote = false;
    const { ctx: stateCtx } = snapshot.state;
    const wifiSent = stateCtx.provisionSent;
    const account = accountStep(name, { connected: stateCtx.path !== null, hasSignIn: ctx.auth !== null, usbUnavailable: stateCtx.usbUnavailable, way: stateCtx.way });
    const bar = stepBar(
      name,
      { flow: stateCtx.flow, habit: stateCtx.habit, usbUnavailable: stateCtx.usbUnavailable,
        account,
        noBoard: stateCtx.path === null && name !== "choose_path" && account === null,
        signInStep: stateCtx.signInStep,
        // Expected until the board turns out to be set up, or to have no test.
        test: stateCtx.test !== null || (stateCtx.info === null && stateCtx.path !== "demo" && (stateCtx.plan === null || stateCtx.plan.erasePreTicked)),
        withoutAccount: withoutAccount(name, { hasSignIn: ctx.auth !== null, localDone: stateCtx.localAck !== null, signedIn: stateCtx.signedIn, way: stateCtx.way }),
      },
      { labels: lastLabels, step: lastStep },
    );
    if (bar.step) {
      lastStep = bar.step;
      lastLabels = bar.labels;
    }
    // The steps: each with what the board (or the person) confirmed.
    // Network and habit names are the user's text: text nodes only.
    const ssid = wifiSent && lastSsid ? lastSsid : null;
    const screen = screenFor(ctx, snapshot);
    const statusFacts = {
      asking: screen.key.startsWith("showing:"),
      flashed: stateCtx.flashed,
      foundVersion: stateCtx.plan?.boardVersion ?? null,
      habitName: stateCtx.habit?.name ?? (stateCtx.localAck ? (stateCtx.local?.habit.name ?? null) : null),
      linkLost: stateCtx.linkLost,
      plan: stateCtx.plan,
      testPassed: stateCtx.test ? testPassed(stateCtx.test) : null,
      ssid: stateCtx.home?.network || ssid,
      way: stateCtx.way,
      wifiSkipped: stateCtx.localAck !== null && !stateCtx.home?.network,
    };
    steps.textContent = "";
    for (const entry of bar.items) {
      const said = stepStatus(entry.label, entry.mark, name, statusFacts);
      const item = h(
        "li",
        { class: entry.mark === "todo" ? "" : entry.mark },
        h("span", { class: "step-name" }, entry.label),
        said ? h("span", { class: "sr-only" }, ": ") : null,
        said ? h("span", { class: "step-status" }, stepStatusWords(said.key, said.text)) : null,
      );
      if (entry.mark === "current") item.setAttribute("aria-current", "step");
      if (entry.mark === "current" && isWorking(name)) item.dataset.working = "true";
      if (entry.mark === "current" && name === "failed") item.dataset.failed = "true";
      steps.append(item);
    }
    steps.hidden = bar.items.length === 0;
    const position = stepPosition(bar.items);
    phoneStep.textContent = position && account !== "open" ? stepOfWords(position.index, position.count) : "";
    // After the screen, which may have put a saved habit on the form.
    drawBoard();
    if (screen.key === currentKey && current) {
      current.update?.(snapshot);
      return;
    }
    root.dataset.wide = String(screen.wide === true);
    // The cable and the Wi-Fi are done by then.
    const foot = document.querySelector<HTMLElement>(".foot");
    if (foot) foot.hidden = screen.key.startsWith("showing:");
    // Same plan with a new choice error: keep the user in the form.
    const samePlan = currentKey.split(":").slice(0, 2).join(":") === screen.key.split(":").slice(0, 2).join(":") && screen.key.startsWith("plan:");
    currentKey = screen.key;
    current = screen;
    const heading = h("h1", { id: "screen-title", tabindex: "-1" }, screen.title);
    // A click inside the old screen (Start over, Cancel) loses its button here.
    const focusWasInPanel = panel.contains(document.activeElement);
    panel.textContent = "";
    // The first screen is simply there; the ones after it come in softly.
    panel.append(h("div", { class: shownBefore && !samePlan ? "screen enter" : "screen" }, heading, ...screen.body));
    shownBefore = true;
    if (name !== "failed" && !screen.focus) announce(screen.title);
    // Move focus to the new screen so keyboard and screen-reader users follow.
    if (screen.focus) {
      screen.focus.focus();
    } else if (samePlan) {
      panel.querySelector<HTMLElement>("input")?.focus();
    } else if (focusWasInPanel || document.activeElement !== document.body || name !== "choose_path") {
      heading.focus({ preventScroll: false });
    }
  };
  redraw = () => {
    const snapshot = ctx.runner.snapshot();
    if (snapshot.state.name === "done") draw(snapshot);
  };
  ctx.runner.subscribe(draw);

  if (!isSupported(ctx.verdict)) ctx.runner.start();
  // A sign-in kept from earlier in this tab.
  if (ctx.auth?.isSignedIn()) ctx.runner.send({ type: "SIGNED_IN" });
}

createContext().then(mount, () => {
  const root = document.getElementById("app");
  if (root) root.textContent = "This page could not start. Reload it to try again.";
});
