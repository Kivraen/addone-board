// Every word the page shows. Short sentences, sentence case, no jargon.
// Failure messages follow design 5.4: what happened, then what to do.

import { classifySessionRefusal } from "../../../lib/device-session-binding";
import type { SessionRefusalKind } from "../../../lib/device-session-binding";
import type { HomeError } from "../../../lib/setup/machine";
import { WIFI_REASONS } from "../../../lib/setup/types";
import { localEntryMessage } from "../../../lib/setup/local";
import type { LocalEntryError, LocalSendError } from "../../../lib/setup/local";
import type { BoardEvent, SetupFlowKind } from "../../../lib/setup/types";
import type { SupportVerdict } from "./browser-support";
import type { BoardCaption } from "./page-rules";
import type { AuthErrorKind } from "./supabase-lite";

export const ERASE_EXPLAINED =
  "Erasing clears everything on the board: its ID, Wi-Fi, settings and the days stored on it. " +
  "The board comes back as a new board. If it was in your account, the old entry stays until you remove it. " +
  "Your history in the cloud is not deleted.";

// Text with links in it.
export type RichText = readonly (string | { readonly href: string; readonly text: string })[];

const GUIDE_URL = "https://github.com/Kivraen/addone-board/blob/main/hardware/README.md";

// The parts list's board has the CH340, so it comes first. The makers' own pages.
export const DRIVER_HINT: RichText = [
  "On Windows, the board may need a driver. The board in our parts list needs the ",
  { href: "https://www.wch-ic.com/downloads/CH341SER_EXE.html", text: "CH340 driver" },
  ". Some others need the ",
  { href: "https://www.silabs.com/developers/usb-to-uart-bridge-vcp-drivers", text: "CP210x driver" },
  ". Then plug the board in again.",
];

const ASK_FOR_HELP: RichText = [
  "Still nothing? Ask in ",
  { href: "https://github.com/Kivraen/addone-board/discussions", text: "Discussions" },
  " and say which step you are at.",
];

export interface Message {
  body: string;
  // A second paragraph, with links.
  more?: RichText;
  // The button the message points to; "Try again" when not set.
  primary?: "start_over";
  // Trying again cannot help (the answer will be the same): no Try again.
  noRetry?: boolean;
  title: string;
}

// For a board that runs other firmware: we do not know what it holds.
export const ERASE_FOREIGN = "Erasing clears everything on the board, including the data we found. It cannot be undone.";

// The browsers we promise, named the same way on every screen. Others that
// can reach USB (browser-support.ts) are let in, but nobody checks them.
export const USB_BROWSERS = "Chrome or Edge";

// A phone is pointed at a computer: the board connects with a USB cable.
export const UNSUPPORTED: Record<Exclude<SupportVerdict, "ok" | "ok_android">, Message> = {
  firefox_old: {
    body: `Setting up over USB needs ${USB_BROWSERS}, on a computer. Open this page there.`,
    title: "Use Chrome or Edge",
  },
  insecure: {
    body: "Your browser allows USB only on secure pages. Open this page from its https:// address.",
    title: "Open the secure address",
  },
  ios: {
    body: `Setting up over USB needs ${USB_BROWSERS}, on a computer. Open this page there and plug the board into it. You need the computer only for setup.`,
    title: "Use a computer",
  },
  no_serial: {
    body: `Setting up over USB needs ${USB_BROWSERS}, on a computer. Open this page there.`,
    title: "This browser cannot reach USB",
  },
};

export const ANDROID_NOTE = "Setting up from an Android phone has not been tested yet. A computer is the safer choice.";

// The start page. Its main line names no device, so it reads right on a phone too.
export const START = {
  // Shown on a narrow screen that is not Android (Android has its own note).
  narrowNote: "On a phone? Open this page on a computer instead: the board connects to it with a USB cable.",
  plugIn: "Plug the board in with a USB data cable, then connect.",
  // Two supplies must not meet. In plain sight, because most boards arrive here already wired.
  supply: "Unplug the board's 5 V supply before you plug in USB.",
  // Only while building: a finished board keeps its plugs on.
  building: "Building a new board? Leave the panel's 5V and GPIO 5 plugs off for now. The guide says when they go on.",
} as const;

// The practice copy (build.mjs --practice): for somebody who has no board.
export const PRACTICE = {
  again: "Start over",
  body: "On a real board, this is the moment you put it on a shelf. From now on you press its button on the days you do your habit.",
  build: "Build a real one",
  code: "A real setup sends a code to your email. Here it is on the page.",
  dark: "The board is dark, because it has no days yet.",
  days: "Five months of made-up days. Every light is a day.",
  goalLight: "The bottom light is for the week: green when you reach your goal, red-orange when you don't.",
  history: "Show five months",
  intro: "This is what setting up a new board looks like, from the first cable to the first light. It takes about two minutes here.",
  note: "This is a practice page with a pretend board. Nothing is installed or sent. Any made-up email and Wi-Fi password will do.",
  press: "Press the button",
  real: "With a real board, you now unplug its 5 V supply and plug in a USB cable, and the browser asks which board to use.",
  title: "That was the whole setup",
  today: "Today's light is on. Press again to take it back.",
} as const;

// Said on the last screen of a setup over USB.
// name: what others see. Empty when it could not be read.
export function newBoardShown(name: string): string {
  return name ? `Everyone can see this board, under the name ${name}. Hide it in its settings.` : "Everyone can see this board. Hide it in its settings.";
}

export const SHOWING = {
  failed: "Your board is still hidden. Try again, or show it later in the app.",
  first: "First name",
  hint: "Everyone on AddOne sees your first and last name with this board. Leave both empty to keep the board hidden.",
  last: "Last name",
  refused: "That name cannot be used, so your board is still hidden. Try another name.",
  save: "Show my board",
  tooMany: "Too many tries for now, so your board is still hidden. Try again in an hour, in the app.",
} as const;

export const WIRED_AFTER: { readonly steps: readonly RichText[]; readonly title: string } = {
  steps: [
    ["Unplug USB."],
    // Before the supply: people follow the list from the top.
    [
      "First build? Leave the 5 V supply out and go on with ",
      { href: "https://justadd.one/#power", text: "Connect the last three wires" },
      " on the website, or ",
      { href: `${GUIDE_URL}#first-power-on`, text: "First power-on" },
      " in the full guide. Both measure the supply before the panel's plugs go on.",
    ],
    ["Finished board? Plug in its 5 V supply."],
  ],
  title: "What comes next",
};

// The board needs 9 to 10 seconds. A lost answer on the cable is asked for again after 15.
export const SCAN = {
  long: "Still looking. You can wait, or choose Other network and type its name.",
  longAfterMs: 15_000,
  looking: "Looking for Wi-Fi networks. This takes about 10 seconds.",
} as const;

// The start page after Cancel while the board was joining the Wi-Fi.
export const CANCELLED_NOTE = "Setup was cancelled. Your board stopped joining the new Wi-Fi.";

// The done screen of a Wi-Fi change (its title says "on the new Wi-Fi").
export const RECOVERY_DONE = { body: "It stays in your account, with the same habit and days.", title: "Your board is on the new Wi-Fi" } as const;

// The note on the install screen for a board with a test ID.
// Before an erase of a board that is in the signed-in account (or may be).
export const ERASE_OWN = {
  back: "Go back",
  erase: "Erase and start as new",
  keep: "Keep its days",
  leave: "Leave it as it is",
  // An older board, another layout: this install cannot keep anything.
  mineCannotKeep: "This install cannot keep what is on it. Erased, it starts again as a new board, and the old one stays in the app as offline until you remove it.",
  mine: "Erased, it starts again as a new board. The old one stays in the app as offline until you remove it.",
  mineTitle: "This is already your board. Keep its days?",
  mineTitleCannotKeep: "This is already your board",
  unknown: "We could not check whether this board is in your account. Erased, it starts again as a new board, and its days do not come with it.",
  unknownTitle: "Keep what is on this board?",
  waiting: "Checking your account",
} as const;

// A board that is set up already and came for an update, or by mistake.
export const KEEP_WIFI = {
  button: "Done, keep my Wi-Fi",
  change: "Or change its Wi-Fi",
  doneBody: "It keeps its Wi-Fi, habit and days. You can unplug the USB cable.",
  doneTitle: "Nothing else to do",
  doneTitleUpdated: "Your board is updated",
  installed: "The new version is on your board. It keeps its Wi-Fi, habit and days.",
  runs: "Your board is set up. It keeps its Wi-Fi, habit and days.",
  signIn: "Or sign in to change its Wi-Fi",
  title: "Your board is set up",
  titleUpdated: "Your board is updated",
} as const;

// Under the list of networks.
export const BAND_HINT = "Yours is not here? The board sees only 2.4 GHz Wi-Fi, not 5 GHz. Turn on 2.4 GHz on your router, or move the board closer.";

export const BACK_TO_APP = "Back to the app";

export const TEST_ID_NOTE = "This board has a test ID. Installing gives it a new ID.";

// Failure title and next step, by machine failure code and, where it helps,
// the adapter's fault.
// `flow`: a new board or a Wi-Fi change, where the words differ.
// `seen`: what was tried already, so the page doesn't say the same twice.
export function failureMessage(
  code: string,
  fault: string | null,
  detail: string | null,
  flow: SetupFlowKind = "onboarding",
  seen: { again?: boolean; everyPort?: boolean; linux?: boolean } = {},
): Message {
  const reason = fault ?? detail;
  switch (code) {
    case "no_port":
      return {
        body: seen.everyPort
          ? "The window now lists every port of this computer. Your board is still not there? Try another USB cable, because some only charge, and another USB port. Then try again."
          : "Plug the board in with a data cable (some cables only charge), then try again. In the small window, click the line that says USB, then Connect. Not there? Click \"Show every port\".",
        more: DRIVER_HINT,
        title: "No board was chosen",
      };
    case "serial_blocked":
      return {
        body: "Allow access when your browser asks.",
        title: "Your browser blocked USB access",
      };
    case "port_busy":
      return {
        body:
          "Close other programs and tabs that use the board, such as Arduino IDE or a serial monitor. Then unplug the board, plug it in again, best into another USB port, and try again. Picked a different device by mistake? Click Start over and pick again." +
          (seen.linux ? " On Linux, your user also needs the right to use serial ports, often by joining the group \"dialout\" (\"uucp\" on Arch) and signing in again." : ""),
        title: "The USB port did not open",
      };
    case "disconnected":
      // detail: the step the cable came out in (the machine's state name).
      return {
        body:
          detail === "flashing"
            ? "Plug it back in, then try again. Stopping in the middle of writing is safe: it writes again."
            : "Plug it back in, then try again.",
        title: "Board disconnected",
      };
    case "probe_incomplete":
      if (reason === "no_bootloader") return BOOT_BUTTON;
      if (reason === "wrong_chip") return WRONG_CHIP;
      if (reason === "unknown_flash") return UNKNOWN_FLASH;
      if (reason === "flasher_missing") return FLASHER_MISSING;
      return { body: "Nothing was changed on the board. Try again. If it stops here again, use another cable or another USB port.", title: "We could not read the board" };
    case "flash_failed":
      if (reason === "no_bootloader") return BOOT_BUTTON;
      if (reason === "wrong_chip") return WRONG_CHIP;
      if (reason === "unknown_flash") return UNKNOWN_FLASH;
      if (reason === "flasher_missing") return FLASHER_MISSING;
      if (reason === "firmware_download") {
        return { body: "Check your internet connection, reload this page, then try again.", title: "The firmware could not be loaded" };
      }
      if (reason === "firmware_corrupt") {
        return { body: "Nothing was written. Reload this page and try again.", title: "The firmware files are damaged" };
      }
      return { body: "Try again. Writing again is safe. If it stops here again, use another cable or another USB port.", title: "Writing the firmware failed" };
    case "no_info":
      if (reason === "unreliable_link") {
        return { body: "Try another cable or another USB port, then try again.", title: "The connection is unreliable" };
      }
      if (seen.again) {
        return {
          body: "Try another USB cable and another USB port. If that doesn't help, click Start over and install again.",
          more: ASK_FOR_HELP,
          title: "The board still does not answer",
        };
      }
      return {
        body: "Unplug the USB cable, plug it back in, then try again. If it stays silent, use another cable or another USB port.",
        title: "The board did not answer",
      };
    case "identity_damaged":
      return {
        body: "Start over and choose to erase the board. That gives it a new ID and fixes the storage.",
        primary: "start_over",
        title: "This board's storage is damaged",
      };
    case "no_identity":
      return { body: "Try again. If it keeps happening, unplug the USB cable and plug it back in.", title: "The board has no ID yet" };
    case "version_mismatch":
      return { body: "Try again. Writing again is safe.", title: "The board did not start the new firmware" };
    case "no_release":
      return { body: "Reload this page later.", title: "No firmware is available right now" };
    case "invalid_release":
      return { body: "Nothing was written. Reload this page later.", title: "The firmware on this page is not valid" };

    // --- Account and Wi-Fi (S6) ---
    case "cloud_failed":
      if (detail === "cloud_unavailable") {
        return { body: "This copy of the page has no AddOne account service set up. Use the AddOne app to finish.", primary: "start_over", title: "Sign-in is not available here" };
      }
      return { body: "Check your internet connection, then try again.", title: "We could not start setup in your account" };
    case "bind_failed":
      return { body: "Check your internet connection, then try again. Nothing was sent to the board.", title: "We could not link this board to your account" };
    case "claim_token_invalid":
      return { body: "Try again. Nothing was sent to the board.", title: "Setup could not start" };
    case "owned_by_other_account":
      return OWNED_ELSEWHERE;
    case "claim_refused":
    case "claim_failed":
    case "session_failed":
      return refusalMessage(code, detail);
    case "session_expired":
      return { body: "Setup took too long. Try again to start a new one.", title: "Setup timed out" };
    case "session_cancelled":
      return { body: "Setup was cancelled, perhaps from the app or another tab. Try again to start a new one.", title: "Setup was cancelled" };
    case "wifi_failed":
      if (detail === "storage_failed") return BOARD_STORAGE;
      return {
        body: "It tried for 20 minutes. Check the network name (capitals count) and that the router is on and offers 2.4 GHz Wi-Fi, then try again. The board went back to its old Wi-Fi, if it had one.",
        title: "Your board could not join the Wi-Fi",
      };
    case "board_stopped":
      if (detail === "storage_failed") return BOARD_STORAGE;
      return {
        body: "The board stopped this setup before it finished, perhaps from its own hotspot or a restart. Try again to send the Wi-Fi details again.",
        title: "Setup stopped on the board",
      };
    case "no_result":
      // A new board stays hidden in the app until its habit is named; this
      // page offers that step after sign-in once the board gets there.
      return {
        body:
          flow === "recovery"
            ? "It tried for 20 minutes and did not report back. If it got there, it shows up in the AddOne app. If not, it went back to its old Wi-Fi. Check the network and try again."
            : "It tried for 20 minutes and did not report back. If it got there, sign in here again to name its habit. If not, check the network name, the password and the router, then try again.",
        title: "We did not hear from your board",
      };
    case "provision_refused":
      return provisionRefused(detail);
    case "unreliable_link":
    case "no_answer":
      return { body: "Try another cable or another USB port, then try again.", title: "The connection is unreliable" };
    case "provision_failed":
      return { body: "Try again. If it keeps happening, unplug the USB cable and plug it back in.", title: "The Wi-Fi details did not reach the board" };
    default:
      return { body: "Try again, or start over.", title: "Something went wrong" };
  }
}

/** Under every fault: Try again can lead to the same fault, and then this is the way on. */
export const HELP = { before: "Still stuck? Write to ", email: "support@justadd.one", after: " and say what this page shows." };

export const helpMail = (title: string) => `mailto:${HELP.email}?subject=${encodeURIComponent(`Board setup: ${title}`)}`;

const BOOT_BUTTON: Message = {
  body: "Hold the tiny BOOT button on the ESP32 itself (not the big button on top of the case), click Try again, and let go after a few seconds, once the page moves on. Picked a different device by mistake? Click Start over and pick again.",
  title: "The board did not let us in",
};

const WRONG_CHIP: Message = {
  body: "AddOne runs on a classic ESP32 board with 4 MB of memory. This board has a different chip. Nothing was changed on it.",
  primary: "start_over",
  title: "This board is not supported",
};

const UNKNOWN_FLASH: Message = {
  body: "Unplug the USB cable, plug it back in, then try again. If this keeps happening, its memory chip may be faulty. Nothing was changed on it.",
  title: "The board's memory could not be identified",
};

const FLASHER_MISSING: Message = {
  body: "Check your internet connection, reload this page, then try again. Nothing was changed on your board.",
  title: "The installer could not load",
};

const OWNED_ELSEWHERE: Message = {
  body: "Its owner can remove it in the AddOne app. Or start over and choose to erase the board: it then comes back as a new board.",
  noRetry: true,
  primary: "start_over",
  title: "This board belongs to another account",
};

// A refused or unconfirmed claim. The detail is the board's message or the
// session's last_error: only its class is read (classifySessionRefusal), and
// the page says it in its own words. Unknown text is never shown.
const REFUSALS: Record<SessionRefusalKind, Message> = {
  // After a restart a refused board looks like one that is set up; an erase clears that.
  account_registration_limit: {
    body: "This account has added the most new boards it can for now. When you try again later, pick \"Start fresh\" to erase the board first.",
    noRetry: true,
    primary: "start_over",
    title: "Board limit reached",
  },
  firmware_required: {
    body: "This board needs current firmware. Start over and install it, then set it up again.",
    primary: "start_over",
    title: "Firmware update needed",
  },
  owned_by_other_account: OWNED_ELSEWHERE,
  // Switched off for now: nobody knows for how long, so no day is named.
  registration_closed: {
    body: "New boards cannot join accounts for now. Your board works without one: sign out, start over, pick \"Start fresh\" to erase the board, then \"Set up without an account\".",
    noRetry: true,
    primary: "start_over",
    title: "New boards are paused",
  },
  registration_limit: {
    body: "Too many new boards joined today. Try again tomorrow. Until then your board works without one: sign out, start over, pick \"Start fresh\" to erase the board, then \"Set up without an account\".",
    noRetry: true,
    primary: "start_over",
    title: "New boards have to wait",
  },
};

function refusalMessage(code: string, detail: string | null): Message {
  const kind = classifySessionRefusal(detail);
  if (kind) return REFUSALS[kind];
  if (code === "claim_failed" && detail && /did not confirm/i.test(detail)) {
    return {
      body: "Your board got on the Wi-Fi, but AddOne did not confirm it within 20 minutes. Check that the network reaches the internet, then try again.",
      title: "AddOne did not confirm your board",
    };
  }
  return { body: "Try again, or start over.", title: "AddOne did not accept this board" };
}

// The board's answer to setup_provision (its error code, or a refusal).
function provisionRefused(code: string | null): Message {
  switch (code) {
    // Old firmware or a needed pairing: the board gives the same answer to a
    // second try, so there is no Try again.
    case "not_available":
      return {
        body: "Its firmware cannot take Wi-Fi over USB yet. Finish setup in the AddOne app, over the board's own Wi-Fi network.",
        noRetry: true,
        primary: "start_over",
        title: "This board cannot be set up here yet",
      };
    case "pairing_required":
      return {
        body: "Finish setup in the AddOne app: it pairs with the board over its own Wi-Fi network first.",
        noRetry: true,
        primary: "start_over",
        title: "This board needs pairing with the app",
      };
    case "busy":
      return {
        body: "It may be checking for an update or restarting. Wait a minute, then try again.",
        title: "Your board is busy right now",
      };
    case "storage_failed":
      return BOARD_STORAGE;
    case "invalid_payload":
      return {
        body: "Check the network name and password, then try again. If it keeps happening, start over.",
        title: "The board could not read the Wi-Fi details",
      };
    case "missing_claim":
      return { body: "Try again. Nothing was sent to the board.", title: "Setup could not start" };
    default:
      return { body: "Check the network name and password, then try again.", title: "Your board did not take the Wi-Fi details" };
  }
}

const BOARD_STORAGE: Message = {
  body: "Try again. If it keeps happening, unplug the USB cable, plug it back in and try once more.",
  title: "The board could not save the setup",
};

// --- Sign-in ---------------------------------------------------------------------------

export const AUTH_ERRORS: Record<AuthErrorKind, string> = {
  invalid_email: "Check the email address.",
  offline: "We could not reach AddOne. Check your internet connection, then try again.",
  other: "Something went wrong. Try again.",
  rate_limited: "Too many tries. Wait a minute, then try again.",
  unavailable: "AddOne is not answering right now. Try again in a minute.",
  wrong_code: "That code is not right, or it has expired. Check the newest email, or send a new code.",
};

// --- Waiting for the board -------------------------------------------------------------

// While the board keeps trying (a wifi_failed that is not final): what it
// ran into, from the radio's reason first, then the board's message class.
export function waitingHint(event: BoardEvent | null): string | null {
  if (event?.event !== "wifi_failed" || event.final) return null;
  if (event.wifi_reason === WIFI_REASONS.noApFound || /not found/i.test(event.message ?? "")) {
    return "Network not found yet. Is the router on, and is the name right?";
  }
  if (/refused the password/i.test(event.message ?? "")) return "The router has refused the password so far.";
  return "The board could not join the network yet.";
}

// One line for where the board is. The network name is the user's own text.
export function waitingLine(event: BoardEvent | null, ssid: string): string {
  const network = ssid ? `"${ssid}"` : "your Wi-Fi";
  switch (event?.event) {
    case "wifi_failed":
      return `Not on ${network} yet. Your board tries again every minute.`;
    case "wifi_connected":
      return `Your board is on ${network}. Adding it to your account.`;
    case "claim_retry":
      return `Your board is on ${network}. Waiting for AddOne to confirm it.`;
    default:
      return `Your board is joining ${network}. This usually takes under a minute, but can take up to five.`;
  }
}

export const WAITING = {
  change: "Try again or change network",
  slow: "This is slow, not broken. Keep the cable in: the page goes on by itself.",
} as const;

// How long the board has been at it, as "1:05".
export function waitedFor(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export const SIGN_IN_EXPIRED = "Your sign-in expired. Sign in again to carry on. Nothing was sent to the board.";

export const CHOICE_ERRORS: Record<string, string> = {
  downgrade_needs_erase: "Installing an older version needs a full erase. Tick the box to go ahead.",
  erase_required: "This board must be erased first. Tick the box to go ahead.",
  probe_incomplete: "We could not read the board. Start over.",
};

// --- The habit step ----------------------------------------------------------------------

// Where the board is used after setup. Each is set at build time here; an
// empty string hides its button on the done screen.
// The AddOne iPhone app (App Store record 6762540115, "AddOne — Habit Board").
export const REPOSITORY_URL = "https://github.com/Kivraen/addone-board";
export const IPHONE_APP_URL = "https://apps.apple.com/app/id6762540115";
// The AddOne web app.
export const WEB_APP_URL = "https://app.justadd.one/";

// The two modes (board recipes, "Words on screen": Simple and Goal).
export const HABIT_MODES = {
  goal: { hint: "Pick how many days count as a good week.", label: "Goal" },
  simple: { hint: "One light for every day you do it.", label: "Simple" },
} as const;

// The habit step's opening line: it follows the mode picked on the form, and
// says plainly when the board is the one plugged in or another one.
export function habitIntro(options: { mode: "simple" | "goal"; resumed: boolean; resumedThisBoard?: boolean; simpleUnsupported: boolean }): string {
  if (options.resumed) return options.resumedThisBoard ? HABIT_STEP.resumedThisBoardIntro : HABIT_STEP.resumedIntro;
  if (options.simpleUnsupported || options.mode === "goal") return HABIT_STEP.introNoSimple;
  return HABIT_STEP.intro;
}

// A board started over and set up again in the same account: no habit step.
export const DAYS_STEP = {
  ask: "This board was in your account before, then counted days on its own. Which days do you want to see?",
  askTitle: "Keep the days on this board?",
  bringBack: "Bring back my earlier days",
  bringBackNote: "Bringing back the earlier days replaces the ones on the board now.",
  keep: "Keep the days on the board",
  checking: "This takes a moment.",
  failed: "Your board is connected, but its setup could not be finished. Check the internet connection and try again.",
  restored: "Your board is connected again. Its habit and saved days come back by themselves in about a minute. If they don't, open the AddOne app.",
  title: "Finishing setup",
} as const;

export const HABIT_STEP = {
  daysLegend: "Days a week",
  daysHint: "You can change it later in the app.",
  finish: "Finish setup",
  intro: "Your board is ready. Give its habit a name. Simple has no goal: every day you do it counts.",
  introNoSimple: "Your board is ready. Give its habit a name and pick how many days a week count.",
  modeLegend: "Mode",
  nameLabel: "Habit name",
  resumedIntro: "This board is in your account, but its setup was not finished. Finish it here. The app shows the board once it is finished.",
  // The board plugged in is the one waiting (signed in again, or set up earlier).
  resumedThisBoardIntro: "Your board is in your account. Name its habit to finish setup. The app shows the board once it is finished.",
  skip: "Skip for now",
  title: "Your habit",
} as const;

// --- Setup without an account --------------------------------------------------------------

// The page foot when the page has no sign-in.
export const NO_ACCOUNT_ASSURANCE = "Setup happens over the cable. No account and no Wi-Fi needed.";

export const LOCAL_STEP = {
  account: "Use an account instead",
  daysHint: "You can change it later.",
  dayResetHint: "Up past midnight? Pick 03:00, and late hours count for the day before.",
  dayResetLabel: "Your day starts at",
  done: "Press the button on the board on each day you do it.",
  doneAgain: "To change the habit or set the clock, hold the button for 5 seconds until the light turns blue, and join the Wi-Fi that starts with AddOne on your phone. Its page opens by itself; if not, open http://192.168.4.1. You can add your home Wi-Fi there too.",
  intro: "The board starts counting today.",
  introAgain: "Your board is running. Change its habit here, or just save to set its clock. The days on it stay.",
  keepsTime: "The board found its clock chip. With a working battery in it, it keeps the time when the power is off.",
  losesTime: "The board found no clock chip. Not wired yet? That is fine. A board without one shows the time sign after a power cut and waits until you set the clock. Its days stay.",
  noAccount: "Set up without an account",
  save: "Continue",
  title: "Set up your habit",
} as const;

// The time zone line under the form: from the computer, with its clock now.
export function localClockLine(timezone: string, time: string): string {
  return `The board's clock is set from this computer: ${time}, ${timezone.replace(/_/g, " ")}.`;
}

// The home Wi-Fi of a board without an account: a step that can be skipped, and
// what the last screen says about it.
export const HOME_STEP = {
  // Shown only where this page can sign in.
  wantsApp: "Want the AddOne app too? Set the board up again here and sign in.",
  another: "Change Wi-Fi",
  connecting: "Connecting your board",
  help: "If the page does not open",
  intro: "Choose the Wi-Fi network your board should use. Then it opens on your phone and keeps its own clock.",
  join: "Connect",
  later: "Add it to your Wi-Fi",
  noAddress: "The board could not get on this Wi-Fi just now. It tries again by itself.",
  open: "Open on this computer",
  phone: "Scan this with your phone, on the same Wi-Fi. Then add the page to your home screen.",
  skip: "Use it without Wi-Fi",
  title: "Choose Wi-Fi",
  trouble: "Guest, office and hotel Wi-Fi often keep devices apart. A home Wi-Fi works.",
  wifiChanged: "New router or password? Hold the button for 5 seconds, join the Wi-Fi that starts with AddOne on your phone, and pick the new one.",
} as const;

export function homeErrorMessage(code: HomeError, network: string): string {
  switch (code) {
    case "password":
      return `${network} refused the password. Check it and try again.`;
    case "not_found":
      return `The board does not see ${network}. It needs 2.4 GHz Wi-Fi, not 5 GHz only. Move it closer, or pick another network.`;
    default:
      return `The board could not get on ${network}. Check the password. The Wi-Fi must be 2.4 GHz and must not need a sign-in page.`;
  }
}

export function localErrorMessage(code: LocalEntryError | LocalSendError): string {
  switch (code) {
    case "busy":
      return "The board is busy right now. Wait a minute, then save again.";
    case "has_account":
      return "This board is connected to an account. Use the account, or start over and erase the board.";
    case "date_check":
      return "This date is far from the board's own, and days on the board could be lost. Check the date on this computer. If it is right, save again.";
    case "storage_failed":
      return "The board could not save this. Save again. If it keeps happening, unplug the USB cable, plug it back in and try once more.";
    case "time_invalid":
      return "The board did not accept the time. Check the date and time on this computer, then save again.";
    case "timezone_unknown":
      return "The board does not know this computer's time zone. Pick a city near you in the computer's settings, then reload this page.";
    case "invalid_payload":
    case "send_failed":
      return "This did not reach the board. Check the cable, then save again.";
    default:
      return localEntryMessage(code);
  }
}

// How the done screen names the mode.
export function habitModeLine(weeklyTarget: number | null): string {
  if (weeklyTarget === null) return "Simple";
  return `Goal, ${weeklyTarget} ${weeklyTarget === 1 ? "day" : "days"} a week`;
}

// A saved habit or a finished setup that failed: what happened, what to do.
// What was typed stays in the form.
export type HabitSaveFailure = "save_failed" | "finalize_failed" | "not_owner" | "session_gone" | "simple_unsupported";

export function habitSaveMessage(code: HabitSaveFailure): string {
  switch (code) {
    case "not_owner":
      // Given away or removed since its setup: trying again cannot help.
      return "This board is no longer in your account, so its habit cannot be named here.";
    case "session_gone":
      return "This board's setup cannot be finished from here any more. Open the AddOne app to see your boards.";
    case "finalize_failed":
      return "Your habit is saved, but setup could not be finished. Check your internet connection, then try again.";
    case "simple_unsupported":
      // Old firmware (no modes): only Goal works until the board is updated.
      // The form switches to Goal itself.
      return "This board's firmware cannot do Simple yet, so Goal is picked. Choose the days a week, then finish setup.";
    default:
      return "Your habit could not be saved. Check your internet connection, then try again. What you typed is still here.";
  }
}

// --- The board panel ---------------------------------------------------------------------

// Under the drawing of the board: whose lights they are, and what they mean.
// (page-rules.ts boardPicture)
export const BOARD_CAPTIONS: Record<BoardCaption, string> = {
  checking: "Reading your board. Its lights can go off for a moment.",
  days: "Your board and its days.",
  empty: "This board is empty, so its lights are off.",
  installing: "Your board doesn't light up during this step. That's normal.",
  joined: "Your board is on the Wi-Fi.",
  joining: "Your board is joining the Wi-Fi.",
  keeps_days: "Your board keeps its days.",
  no_days: "Your board is dark because it has no days yet. That's normal.",
  not_connected: "Not connected yet.",
  press: "Your board is dark now. Press its button, and today's light comes on. Panel not plugged in yet? It stays dark.",
  setup: "Blue: your board is ready for setup. Panel not plugged in yet? It stays dark.",
  starting: "Your board is starting. These four lights come on first.",
  stopped: "Setup has stopped.",
  time: "The orange mark: your board does not know the time yet.",
  today_done: "Your board sent this. Today is done.",
  unknown: "Your board is connected.",
  unplugged: "The cable came out.",
};

export const INSTALLING_LINE = "Keep the board plugged in. This takes about two minutes.";

// The short status next to each step in the step list. `text` is the board's
// or the user's own words (a version, a network, a habit name): text only.
export function stepStatusWords(key: string, text: string | null): string {
  switch (key) {
    case "waiting": return "Not connected";
    case "choosing": return "Choosing";
    case "on_usb": return "On USB";
    case "unplugged": return "Unplugged";
    case "checking": return "Checking";
    case "found_version": return `AddOne ${text ?? ""}`.trim();
    case "found_empty": return "Empty";
    case "found_addone": return "AddOne";
    case "found_other": return "Other firmware";
    case "writing": return "Installing";
    case "restarting": return "Restarting";
    case "installed": return "Installed";
    case "up_to_date": return "Up to date";
    case "your_email": return "Your email";
    case "signed_in": return "Signed in";
    case "linking": return "Linking";
    case "picking": return "Choosing";
    case "sending": return "Sending";
    case "joining": return "Joining";
    case "on_wifi": return text ?? "On Wi-Fi";
    case "skipped": return "Skipped";
    case "naming": return "Naming";
    case "named": return text ?? "Named";
    case "saving": return "Saving";
    case "all_done": return "All done";
    case "stopped": return "Stopped";
    default: return "";
  }
}

// "Step 2 of 7" above the step title (and on a phone, in the top bar).
export function stepOfWords(index: number, count: number): string {
  return `Step ${index} of ${count}`;
}

// The heading of the board panel and the step list, for screen readers.
export const BOARD_PANEL_LABEL = "Your board";
export const STEPS_LABEL = "Setup steps";
