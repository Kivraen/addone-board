// What a notification says. The database decides who gets one and when (claim_notifications).
// No habit name in it: a lock screen is read by others too.

export type Phone = { token: string; app: string; sandbox: boolean };
export type Claimed = { id: string; phones: Phone[]; device_id?: string; in_app?: boolean } & (
  | { kind: "week" | "restart" }
  // `week`: the Monday of the week they completed.
  | { kind: "people"; people: { user_id: string; name: string; week: string }[] }
  | { kind: "checkins"; people: { user_id: string; name: string; day: string }[] }
  | { kind: "followers" | "cheer" | "nudged"; people: { name: string }[] }
  // `message`: in the words of that friend.
  | { kind: "nudge"; people: { name: string; message: string }[] }
);

function shortName(name: string) {
  const letters = [...name.replace(/\s+/g, " ").trim()];
  return letters.length > 24 ? `${letters.slice(0, 23).join("").trim()}…` : letters.join("");
}

/** "Mia", "Mia and Noah", "Mia, Noah and Ines", "Mia, Noah and 3 others". */
export function nameList(names: string[]) {
  const short = names.map(shortName);
  if (short.length > 3) return `${short[0]}, ${short[1]} and ${short.length - 2} others`;
  if (short.length === 1) return short[0];
  return `${short.slice(0, -1).join(", ")} and ${short[short.length - 1]}`;
}

export function notificationText(claimed: Claimed): { title: string; body: string } {
  const act = claimed.in_app ? "One check-in" : "One press";
  switch (claimed.kind) {
    case "week":
      return { title: "One light left", body: `${act} today completes your week.` };
    case "restart":
      return { title: "A new week starts today", body: `All your days are still here. ${act} adds the next.` };
    case "people":
      return { title: `${nameList(claimed.people.map((person) => person.name))} completed the week`, body: "" };
    case "followers":
      return { title: `${nameList(claimed.people.map((person) => person.name))} ${claimed.people.length === 1 ? "follows" : "follow"} you now`, body: "" };
    case "checkins":
      return { title: `${nameList(claimed.people.map((person) => person.name))} checked in today`, body: "" };
    case "cheer":
      return { title: `${nameList(claimed.people.map((person) => person.name))} cheered you`, body: "" };
    case "nudge":
      return { title: `${nameList(claimed.people.map((person) => person.name))} nudged you`, body: claimed.people[claimed.people.length - 1].message };
    case "nudged":
      return { title: `${nameList(claimed.people.map((person) => person.name))} did it`, body: "Your nudge landed." };
  }
}

const DAY_MS = 86_400_000;

/**
 * The message for Apple. With `cheers`, one that names people who did something offers a Cheer for them: the category
 * "cheerable", `cheer`, their ids, and `days`, what it tells of each: their day or the Monday of their week. App 2.3.0 looks for the category and the field "people", and its Cheer is gone:
 * those names must not come back. Only what is current can be cheered: not the week before, which Sunday's message
 * also names for those it hasn't named yet.
 */
export function applePayload(claimed: Claimed, cheers = false, now = Date.now()) {
  const { body, title } = notificationText(claimed);
  const current =
    claimed.kind === "checkins"
      ? claimed.people.map(({ day, user_id }) => ({ day, user_id }))
      : claimed.kind === "people"
        ? claimed.people.filter(({ week }) => now - Date.parse(week) < 9 * DAY_MS).map(({ user_id, week }) => ({ day: week, user_id }))
        : [];
  // As many as cheer_people takes at once.
  const cheerable = cheers ? current.slice(0, 20) : [];
  return {
    aps: {
      alert: body ? { title, body } : { title },
      "thread-id": claimed.kind,
      ...(cheerable.length > 0 ? { category: "cheerable" } : {}),
      // The week can't wait, nor can a nudge and its answer, and whoever turned on check-ins wants to see them now. The
      // others are there when the phone is picked up. Only the week has a sound.
      "interruption-level": ["week", "checkins", "nudge", "nudged"].includes(claimed.kind) ? "active" : "passive",
      ...(claimed.kind === "week" ? { sound: "default" } : {}),
    },
    // Where Expo's module looks for the data of a notification. `person`: the only one who checked in; a tap opens their boards.
    body: {
      kind: claimed.kind,
      ...(claimed.device_id ? { deviceId: claimed.device_id } : {}),
      ...(claimed.kind === "checkins" && claimed.people.length === 1 ? { person: claimed.people[0].user_id } : {}),
      ...(cheerable.length > 0 ? { cheer: cheerable.map((person) => person.user_id), days: cheerable.map((person) => person.day) } : {}),
    },
  };
}

/** Until when Apple may still deliver it to a phone that was off, in seconds. */
export function validFor(kind: Claimed["kind"]) {
  // A nudge comes until 22:00 at the latest, and means that day.
  return kind === "week" || kind === "nudge" ? 2 * 3600 : 12 * 3600;
}
