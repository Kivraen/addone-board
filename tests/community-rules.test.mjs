import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

// The community rules, links and RPC mappers are pure: transpile them side by
// side (they import each other only as types or by relative path) and load.
async function loadCommunityModules() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "addone-community-"));
  const files = ["types", "rules", "links", "community-rpc", "report-target"];
  for (const name of files) {
    const sourcePath = path.resolve(`lib/community/${name}.ts`);
    const source = await readFile(sourcePath, "utf8");
    const transpiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false },
      fileName: sourcePath,
    });
    const output = transpiled.outputText.replace(/from "\.\/([a-z-]+)"/g, 'from "./$1.mjs"');
    await writeFile(path.join(tempDir, `${name}.mjs`), output, "utf8");
  }
  const load = (name) => import(pathToFileURL(path.join(tempDir, `${name}.mjs`)).href);
  return {
    cleanup: () => rm(tempDir, { force: true, recursive: true }),
    rules: await load("rules"),
    links: await load("links"),
    rpc: await load("community-rpc"),
    reportTarget: await load("report-target"),
  };
}

const { cleanup, rules, links, rpc, reportTarget } = await loadCommunityModules();
test.after(cleanup);

function grid(fill = false) {
  return Array.from({ length: 21 }, () => Array.from({ length: 7 }, () => fill));
}

// ---------------------------------------------------------------------------
// Joining and profile rules
// ---------------------------------------------------------------------------

test("handles: lowercase, 3-20 letters, numbers or underscore", () => {
  assert.equal(rules.normalizeHandleInput(" @Ava_Moreno "), "ava_moreno");
  // Other characters stay so the field can say what is wrong.
  assert.ok(rules.validateHandle(rules.normalizeHandleInput("ava.moreno")));
  assert.equal(rules.validateHandle("ava"), null);
  assert.equal(rules.validateHandle("a_b_9"), null);
  assert.ok(rules.validateHandle("ab"));
  assert.ok(rules.validateHandle("x".repeat(21)));
  assert.ok(rules.validateHandle(""));
});

test("display name is required, trimmed and capped", () => {
  assert.equal(rules.validateDisplayName("Ava Moreno"), null);
  assert.ok(rules.validateDisplayName("   "));
  assert.ok(rules.validateDisplayName("x".repeat(rules.DISPLAY_NAME_MAX + 1)));
  assert.equal(rules.cleanDisplayName("  Ava   Moreno "), "Ava Moreno");
});

test("a handle can change once every 30 days", () => {
  const now = new Date("2026-12-13T12:00:00Z");
  assert.equal(rules.handleChangeAvailableOn(null, now), null);
  assert.equal(rules.handleChangeAvailableOn("2026-10-01T00:00:00Z", now), null);
  const next = rules.handleChangeAvailableOn("2026-12-01T00:00:00Z", now);
  assert.ok(next instanceof Date);
  assert.equal(next.toISOString().slice(0, 10), "2026-12-31");
});

test("every profile status has a message and a field", () => {
  for (const status of ["rate_limited", "unavailable", "not_joined", "handle_invalid", "handle_unavailable", "handle_change_too_soon", "display_name_invalid", "display_name_unavailable"]) {
    assert.ok(rules.profileStatusMessage(status), status);
  }
  assert.equal(rules.profileStatusMessage("ok"), null);
  assert.equal(rules.profileStatusField("handle_unavailable"), "handle");
  assert.equal(rules.profileStatusField("display_name_invalid"), "displayName");
  assert.match(rules.profileStatusMessage("rate_limited"), /too many/i);
});

// ---------------------------------------------------------------------------
// Visibility
// ---------------------------------------------------------------------------

test("a board is shown to everyone or hidden; by request counts as hidden", () => {
  assert.equal(rules.isShown("public"), true);
  for (const value of ["private", "by_request", null, undefined]) assert.equal(rules.isShown(value), false, String(value));
});

test("the question is asked once, and only of someone who has a board", () => {
  const choice = { answered: false, shown: false, boards: 1, needsName: false };
  assert.equal(rules.shouldAskToShow(choice), true);
  assert.equal(rules.shouldAskToShow({ ...choice, answered: true }), false);
  assert.equal(rules.shouldAskToShow({ ...choice, boards: 0 }), false);
  assert.equal(rules.shouldAskToShow(null), false, "not known yet: don't ask");
});

test("nothing of other people is read or shown before someone with a board has answered", () => {
  const choice = { answered: false, shown: false, boards: 1, needsName: false };
  const base = { available: true, choice, choiceFailed: false, isLoadingMe: false };
  const state = (change) => rules.peopleGateState({ ...base, ...change });
  assert.equal(state({}), "ask");
  assert.equal(state({ choice: { ...choice, answered: true } }), "open", "hidden is an answer too");
  assert.equal(state({ choice: { ...choice, answered: true, shown: true } }), "open");
  assert.equal(state({ choice: { ...choice, boards: 0 } }), "open", "no board, nothing to ask");
  assert.equal(state({ choice: null }), "loading");
  assert.equal(state({ choice: null, choiceFailed: true }), "failed", "a failed read doesn't open the page");
  assert.equal(state({ choiceFailed: true }), "ask", "what was read before still counts");
  assert.equal(state({ available: false, isLoadingMe: true }), "loading");
  assert.equal(state({ available: false, choice: null }), "open", "the community is off");
});

test("a first idea for the username comes from the name and always fits the server's rule", () => {
  const { suggestUsername, validateHandle } = rules;
  assert.equal(suggestUsername("Alex", "Rivers"), "alexrivers");
  assert.equal(suggestUsername("Zo\u00eb de Vries", ""), "zoedevries");
  assert.equal(suggestUsername("alexrivers", "", 27), "alexrivers27");
  for (const [first, last, taken] of [["A".repeat(20), "B".repeat(19), 42], ["Jo", "O'Neil-Smith", null], ["Al", "B", null]]) {
    assert.equal(validateHandle(suggestUsername(first, last, taken)), null, `${first} ${last}`);
  }
  assert.equal(suggestUsername("\u674e", "\u96f7"), "", "nothing a username can hold: the person types one");
  assert.equal(suggestUsername("\u674e", "\u96f7", 27), "");
  assert.equal(rules.usernameTakenCopy("alex", "alex27"), "@alex is not available. Is @alex27 OK?");
  assert.equal(rules.maybeSharedCopy("You're offline", "board"), "You're offline. Your board may be shared already. Try again, or keep it private.");
  assert.equal(rules.usernameTakenCopy("alex", ""), "@alex is not available. Try another one.");
});

test("the question says what each answer means", () => {
  assert.match(rules.sharingMeans("board", { hasDays: false }).shared, /everyone on AddOne sees this and your photo/);
  assert.match(rules.sharingMeans("boards", { hasDays: true }).private, /^Private: only people you follow and friends you already share with/);
  assert.match(rules.sharingMeans("board", { hasDays: true }).shared, /this with all its days, and your photo/);
  assert.match(rules.sharingMeans("habit", { hasDays: false }).shared, /people who look you up/, "a habit isn't listed under Everyone");
});

test("setup asks who sees the board once; the answer holds for later boards", () => {
  const choice = { answered: false, shown: false, boards: 1, needsName: false };
  assert.equal(rules.newBoardVisibility(choice), "ask");
  assert.equal(rules.newBoardVisibility({ ...choice, needsName: true }), "ask", "the question asks for the name too");
  assert.equal(rules.newBoardVisibility({ ...choice, boards: 2 }), "ask", "also with boards from before");
  assert.equal(rules.newBoardVisibility({ ...choice, answered: true, shown: false }), "hidden");
  assert.equal(rules.newBoardVisibility({ ...choice, answered: true, shown: true }), "shown");
  assert.equal(rules.newBoardVisibility(null), "unknown", "community off, or not known: hidden, and People asks");
});

test("someone with a hidden board is told before every follow, also while it isn't known", () => {
  const base = { appHabit: false, choice: { answered: true, shown: false, boards: 1, needsName: false }, hiddenBoard: "yes", name: "Morgan" };
  assert.equal(rules.followShowsBoardCopy(base).title, "Morgan will see your board");
  assert.match(rules.followShowsBoardCopy(base).body, /^Your board is hidden/);
  assert.match(rules.followShowsBoardCopy({ ...base, choice: null, hiddenBoard: "unknown" }).body, /also when it is hidden/);
  assert.equal(rules.followShowsBoardCopy({ ...base, hiddenBoard: "no" }), null);
  // Several, and the hidden one is seen too.
  const several = { ...base, choice: { ...base.choice, boards: 3 } };
  assert.deepEqual(rules.followShowsBoardCopy(several), { title: "Morgan will see your boards", body: "You hide a board, but the people you follow can see it." });
  assert.match(rules.followShowsBoardCopy({ ...several, hiddenBoard: "unknown" }).body, /also when they are hidden/);
  assert.equal(rules.followShowsBoardCopy({ ...base, choice: { ...base.choice, boards: 0 }, hiddenBoard: "unknown" }), null);
  // A habit in the app is no board, and the people followed see it all the same.
  const inApp = { ...base, appHabit: true, choice: { ...base.choice, boards: 0 } };
  assert.equal(rules.followShowsBoardCopy(inApp).title, "Morgan will see your habit");
  assert.equal(rules.followShowsBoardCopy({ ...inApp, hiddenBoard: "unknown" }).title, "Morgan will see your habit", "not known whether it is hidden");
  assert.equal(rules.followShowsBoardCopy({ ...inApp, choice: null, hiddenBoard: "unknown" }).title, "Morgan will see your habit");
  assert.equal(rules.followShowsBoardCopy({ ...inApp, hiddenBoard: "no" }), null);
  assert.equal(rules.followShowsBoardCopy({ ...inApp, choice: base.choice, hiddenBoard: "habit" }).title, "Morgan will see your habit", "the board is shown anyway");
});

test("only a board quiet for days says when it was last active", () => {
  const now = Date.parse("2026-12-20T12:00:00Z");
  assert.equal(rules.quietBoardText("2026-12-19T00:00:00Z", now), null);
  assert.equal(rules.quietBoardText("2026-12-17T12:00:00Z", now), "Last active 3 days ago");
  assert.equal(rules.quietBoardText("2026-11-20T12:00:00Z", now), "Last active 4 weeks ago");
  assert.equal(rules.quietBoardText(null, now), null);
});

test("search starts at two characters", () => {
  assert.equal(rules.searchText(" a "), null);
  assert.equal(rules.searchText("  Ana   Lee "), "Ana Lee");
  assert.deepEqual(rpc.communityRpc.searchCommunityBoards.args({ query: "Ana" }), { p_query: "Ana" });
});

test("people lists show a person once, however many boards", () => {
  const rows = [{ userId: "a", boardId: "1" }, { userId: "b", boardId: "2" }, { userId: "a", boardId: "3" }];
  assert.deepEqual(rules.onePerPerson(rows).map((row) => row.boardId), ["1", "2"]);
});

test("a new follower has a mark for a week, or until I follow them", () => {
  const now = Date.parse("2026-12-27T12:00:00Z");
  const row = (userId, since, source = "community") => ({ userId, since, source });
  const recent = "2026-12-26T12:00:00Z";
  const rows = [
    row("new", recent), row("followed", recent), row("new", "2026-12-25T12:00:00Z"), row("old", "2026-12-20T12:00:00Z"), row("unknown", null),
    row("share code", recent, "legacy"),
  ];
  assert.deepEqual(rules.newFollowers(rows, new Set(["followed"]), now).map((person) => person.userId), ["new"]);
});

test("a new board doesn't make an old follower new", () => {
  const now = Date.parse("2026-12-27T12:00:00Z");
  const added = { userId: "a", since: "2026-12-26T12:00:00Z", source: "community" };
  assert.deepEqual(rules.newFollowers([added, { ...added, since: "2026-06-01T12:00:00Z" }], new Set(), now), []);
  assert.deepEqual(rules.newFollowers([added, { ...added, since: "2026-06-01T12:00:00Z", source: "legacy" }], new Set(), now), []);
});

// ---------------------------------------------------------------------------
// Cap and limit messages
// ---------------------------------------------------------------------------

test("cap and limit messages", () => {
  assert.deepEqual(rules.followStatusMessage("rate_limited", "Morgan"), { tone: "error", text: "Too many requests today. Try again tomorrow." });
  assert.match(rules.followStatusMessage("following_limit", "Morgan").text, /up to 100 boards/);
  // With the real numbers: what you follow now and what this follow adds.
  assert.equal(
    rules.followStatusMessage("following_limit", "Morgan", { following: 98, adding: 3 }).text,
    "You follow 98 of the 100 boards allowed, and this adds 3. There is room for 2. Unfollow 1 to make room.",
  );
  assert.match(rules.followStatusMessage("following_limit", "Morgan", { following: 100, adding: 1 }).text, /100 of the 100 .* adds 1\. Unfollow one/);
  // The list here can be older than the server's.
  assert.match(rules.followStatusMessage("following_limit", "Morgan", { following: 9, adding: 2 }).text, /^You can follow up to 100/);
  assert.match(rules.followStatusMessage("request_limit", "Morgan").text, /100 requests/);
  assert.equal(rules.followStatusMessage("following", "Morgan").tone, "success");
  assert.match(rules.followStatusMessage("requested", "Morgan").text, /after they approve/);
  assert.equal(rules.followStatusMessage("join_required", "Morgan").tone, "error");
  assert.equal(rules.followStatusMessage("unavailable", "Morgan").tone, "error");
});

test("errors become one of the screens, from the server's real messages", () => {
  // Hourly limits (search, Everyone, flash switches) raise 'rate_limited' 54000.
  const hourly = rules.classifyCommunityError({ code: "54000", message: "rate_limited" });
  assert.equal(hourly.kind, "rate_limited");
  assert.equal(hourly.title, "Too many requests. Try again in an hour.");
  assert.equal(hourly.canRetry, false);
  // The daily one says so itself.
  assert.equal(
    rules.classifyCommunityError({ code: "P0001", message: "Too many requests today. Try again tomorrow." }).title,
    "Too many requests today. Try again tomorrow.",
  );
  // Approve or decline on a request that is gone.
  for (const message of ["Follow request not found.", "Follow not found."]) {
    const gone = rules.classifyCommunityError({ code: "P0001", message });
    assert.equal(gone.kind, "request_gone");
    assert.equal(gone.title, "This request is no longer open.");
  }
  assert.equal(rules.classifyCommunityError({ code: "P0001", message: "Authentication required." }).kind, "signed_out");
  assert.equal(rules.classifyCommunityError({ code: "P0001", message: "You cannot block this account." }).title, "You can't block this account.");
  assert.equal(rules.classifyCommunityError(new TypeError("Network request failed")).kind, "offline");
  assert.equal(rules.classifyCommunityError(new TypeError("Failed to fetch")).canRetry, true);
  assert.equal(
    rules.classifyCommunityError({ code: "42501", message: "join_required", hint: "Join the community before sharing a board." }).kind,
    "join_required",
  );
  assert.equal(rules.classifyCommunityError({ message: "community access suspended" }).kind, "suspended");
  assert.equal(rules.classifyCommunityError({ code: "P0001", message: "Profile not found." }).kind, "not_found");
  assert.equal(rules.classifyCommunityError({ code: "P0001", message: "Board not found." }).kind, "error");
  const other = rules.classifyCommunityError(new Error("boom"));
  assert.equal(other.kind, "error");
  assert.equal(other.canRetry, true);
});

test("hidden and suspended members get a notice; active gets none", () => {
  assert.equal(rules.memberNotice("active"), null);
  assert.match(rules.memberNotice("hidden").title, /hidden/i);
  assert.match(rules.memberNotice("suspended").title, /paused/i);
});

test("report needs a reason; the note is optional and capped", () => {
  assert.equal(rules.REPORT_REASONS.length, 9);
  assert.deepEqual(
    rules.REPORT_REASONS.map((reason) => reason.value),
    ["spam", "harassment", "hate", "sexual_content", "violence", "self_harm", "impersonation", "underage", "other"],
  );
  assert.equal(rules.reportFormState({ reason: null, note: "" }).canSubmit, false);
  assert.equal(rules.reportFormState({ reason: "spam", note: "" }).canSubmit, true);
  const long = rules.reportFormState({ reason: "spam", note: "x".repeat(rules.REPORT_NOTE_MAX + 1) });
  assert.equal(long.canSubmit, false);
  assert.equal(long.noteTooLong, true);
});

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

test("links: every form opens the person", () => {
  const person = { kind: "person", handle: "morganlee" };
  assert.deepEqual(links.parseCommunityLink("@MorganLee"), person);
  assert.deepEqual(links.parseCommunityLink("morganlee"), person);
  assert.deepEqual(links.parseCommunityLink("addone://community/u/morganlee"), person);
  assert.deepEqual(links.parseCommunityLink("addone://community/u/morganlee/"), person);
  assert.deepEqual(links.parseCommunityLink("https://app.justadd.one/community/u/morganlee"), person);
  assert.deepEqual(links.parseCommunityLink("https://example.test/u/morganlee#top"), person);
  assert.deepEqual(links.parseCommunityLink("/community/u/MorganLee"), person);
  // Older links with a board id still open the person; the id is dropped.
  assert.deepEqual(links.parseCommunityLink("https://app.justadd.one/community/u/morganlee?board=b-123&x=1"), person);
});

test("links: share codes, other paths and bad handles are not person links", () => {
  assert.equal(links.parseCommunityLink(""), null);
  assert.equal(links.parseCommunityLink("ABCD-1234"), null);
  assert.equal(links.parseCommunityLink("https://justadd.one/friends"), null);
  assert.equal(links.parseCommunityLink("https://app.justadd.one/community/u/no"), null);
  assert.equal(links.parseCommunityLink("https://app.justadd.one/community/u/bad%20handle"), null);
  assert.equal(links.parseCommunityLink("javascript:alert(1)"), null);
  assert.equal(links.parseCommunityLink("otherapp://community/u/morganlee"), null);
});

test("links: built links carry only the handle", () => {
  assert.equal(links.personRoute("MorganLee"), "/community/u/morganlee");
  assert.equal(links.personShareLink("morganlee"), "https://app.justadd.one/community/u/morganlee");
  assert.equal(links.personShareLink("morganlee", { origin: "http://localhost:8800/" }), "http://localhost:8800/community/u/morganlee");
  assert.equal(links.personAppLink("morganlee"), "addone://community/u/morganlee");
  for (const link of [links.personShareLink("morganlee"), links.personAppLink("morganlee")]) {
    assert.ok(!link.includes("?"), link);
    assert.ok(!/board/i.test(link), link);
  }
  assert.deepEqual(links.parseCommunityLink(links.personAppLink("morganlee")), { kind: "person", handle: "morganlee" });
});

// ---------------------------------------------------------------------------
// Tolerant RPC mappers
// ---------------------------------------------------------------------------

test("rpc: board rows survive missing fields and never keep device ids or time zones", () => {
  const board = rpc.mapBoardRow({
    board_id: "b1",
    owner_user_id: "u1",
    handle: "morganlee",
    display_name: "Morgan Lee",
    habit_name: "Stretch",
    weekly_target: 4,
    palette_preset: "amber",
    palette_custom: { dayOn: "#ffaa00", bad: "url(x)" },
    board_days: grid(true),
    today_row: 3,
    current_week_start: "2026-12-07",
    last_activity_at: "2026-12-13T08:00:00Z",
    is_following: true,
    device_id: "secret-device",
    time_zone: "Europe/Kyiv",
  });
  assert.equal(board.boardId, "b1");
  assert.equal(board.weeklyTarget, 4);
  assert.deepEqual(board.customPalette, { dayOn: "#ffaa00" });
  assert.equal(board.grid.todayRow, 3);
  assert.equal(board.grid.days.length, 21);
  assert.equal(board.isFollowing, true);
  assert.ok(!JSON.stringify(board).includes("secret-device"));
  assert.ok(!JSON.stringify(board).includes("Kyiv"));

  const thin = rpc.mapBoardRow({ board_id: "b2", owner_user_id: "u2" });
  assert.equal(thin.displayName, "AddOne User");
  assert.equal(thin.grid, null);
  assert.equal(thin.weeklyTarget, 3);
  assert.equal(thin.habitName, null);
  assert.equal(rpc.mapBoardRow({ owner_user_id: "u2" }), null);
  assert.equal(rpc.mapBoardRow({ board_id: "b3", owner_user_id: "u3", board_days: [[true]], today_row: 1 }).grid, null);
  assert.equal(rpc.mapBoardRow({ board_id: "b3", owner_user_id: "u3", board_days: grid(), today_row: 9 }).grid, null);
});

test("rpc: another person's avatar is only that person's own storage path, else initials", () => {
  const own = "https://abc.supabase.co/storage/v1/object/public/profile-avatars/u1/avatar";
  rpc.configureCommunityAvatarOrigin(null);
  assert.equal(rpc.safeAvatarUrl(own, "u1"), null, "no project origin known: no avatar");
  rpc.configureCommunityAvatarOrigin("https://abc.supabase.co/");
  assert.equal(rpc.safeAvatarUrl(own, "u1"), own);
  assert.equal(rpc.safeAvatarUrl(`${own}?v=1734000000`, "u1"), `${own}?v=1734000000`);
  assert.equal(rpc.safeAvatarUrl(own, "u2"), null, "someone else's path");
  assert.equal(rpc.safeAvatarUrl(`${own}?v=1&track=1`, "u1"), null);
  assert.equal(rpc.safeAvatarUrl("https://abc.supabase.co/storage/v1/object/public/profile-avatars/u1/a.jpg", "u1"), null);
  assert.equal(rpc.safeAvatarUrl("https://tracker.example/storage/v1/object/public/profile-avatars/u1/avatar", "u1"), null);
  assert.equal(rpc.safeAvatarUrl("http://abc.supabase.co/storage/v1/object/public/profile-avatars/u1/avatar", "u1"), null);
  assert.equal(rpc.safeAvatarUrl(null, "u1"), null);
  const rows = rpc.communityRpc.listMyFollowers.map([{ follower_user_id: "u1", handle: "a", avatar_url: "https://pravatar.cc/150?u=1" }]);
  assert.equal(rows[0].avatarUrl, null);
  rpc.configureCommunityAvatarOrigin(null);
});

test("rpc: follow and profile statuses fall back safely", () => {
  assert.deepEqual(rpc.communityRpc.followPerson.map({ status: "requested", followed_boards: 0 }), { status: "requested" });
  assert.deepEqual(rpc.communityRpc.followPerson.map({ status: "something_new" }), { status: "unavailable" });
  assert.deepEqual(rpc.communityRpc.followPerson.map(null), { status: "unavailable" });
  // How many are followed, so that the app can say when one is missing.
  assert.deepEqual(rpc.communityRpc.followBoards.map({ status: "following", followed_boards: 2 }), { status: "following", followed: 2 });
  assert.deepEqual(rpc.communityRpc.followBoards.map({ status: "rate_limited" }), { status: "rate_limited", followed: null });
  const profile = rpc.communityRpc.updateCommunityProfile;
  assert.equal(profile.map({ status: "handle_unavailable" }).status, "handle_unavailable");
  assert.equal(profile.map({ status: "ok", handle: "ava", display_name: "Ava" }).handle, "ava");
  assert.equal(profile.map({ status: "brand_new_status" }).status, "unknown");
  assert.ok(rules.profileStatusMessage("age_required"));
  assert.ok(rules.profileStatusMessage("unknown"));
  assert.equal(rpc.communityRpc.reportUser.map({ status: "rate_limited" }).status, "rate_limited");
  assert.deepEqual(rpc.communityRpc.reportUser.args({ userId: "u", reason: "spam", note: "  " }), { p_user_id: "u", p_reason: "spam", p_details: null });
});

test("rpc: flash switch sends only the switch", () => {
  assert.deepEqual(rpc.communityRpc.setFollowFlash.args({ boardId: "b1", enabled: true }), { p_board_id: "b1", p_enabled: true });
  assert.deepEqual(rpc.communityRpc.setFollowFlash.map({}, { boardId: "b1", enabled: false }), { boardId: "b1", flashEnabled: false });
});

test("rpc: following list keeps requests, drops rows it cannot use", () => {
  const entries = rpc.communityRpc.listFollowing.map([
    { owner_user_id: "u1", handle: "a", display_name: "A", status: "following", board_id: "b1", flash_enabled: true, flash_transition: "x" },
    { owner_user_id: "u2", handle: "b", display_name: "B", status: "requested", board_id: null },
    { owner_user_id: "u3", status: "following" },
    { handle: "nobody" },
  ]);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].flashEnabled, true);
  assert.equal(entries[1].status, "requested");
  assert.equal(entries[1].boardId, null);
  assert.ok(!("flashTransition" in entries[0]));
});

test("rpc: Everyone pages by last activity and stops on a short page", () => {
  const row = (id, at) => ({ board_id: id, owner_user_id: `o-${id}`, last_activity_at: at, board_days: grid(), today_row: 0 });
  const full = rpc.communityRpc.listCommunityBoards.map([row("b1", "2026-12-13"), row("b2", "2026-12-12")], { cursor: null, pageSize: 2 });
  assert.deepEqual(full.nextCursor, { beforeActivity: "2026-12-12", beforeBoardId: "b2" });
  const short = rpc.communityRpc.listCommunityBoards.map([row("b3", "2026-12-11")], { cursor: null, pageSize: 2 });
  assert.equal(short.nextCursor, null);
  assert.deepEqual(
    rpc.communityRpc.listCommunityBoards.args({ cursor: { beforeActivity: "2026-12-12", beforeBoardId: "b2" }, pageSize: 30 }),
    { p_before_activity: "2026-12-12", p_before_board_id: "b2" },
  );
});

test("rpc: a person with public boards, or null when not visible", () => {
  assert.equal(rpc.communityRpc.getCommunityPerson.map(null), null);
  const person = rpc.communityRpc.getCommunityPerson.map({
    user_id: "u1",
    handle: "leo",
    display_name: "Leo",
    has_request_boards: true,
    relation: "requested",
    public_boards: [{ board_id: "b1", habit_name: "Draw", board_days: grid(), today_row: 2 }, { habit_name: "no id" }],
  });
  assert.equal(person.publicBoards.length, 1);
  assert.equal(person.publicBoards[0].ownerUserId, "u1");
  assert.equal(person.publicBoards[0].handle, "leo");
  assert.equal(person.hasPublicBoards, true);
  assert.equal(person.hasRequestBoards, true);
  assert.equal(person.relation, "requested");
});

test("rpc: own profile and own board visibility", () => {
  assert.equal(rpc.mapOwnProfile(null).joined, false);
  const me = rpc.mapOwnProfile({ username: "ava", display_name: "Ava", community_joined_at: "2026-12-01", community_status: "hidden" });
  assert.equal(me.joined, true);
  assert.equal(me.status, "hidden");
  assert.equal(rpc.mapOwnProfile({ user_id: "u-me", community_joined_at: "2026-12-01" }).userId, "u-me");
  assert.equal(rpc.UNAVAILABLE_COMMUNITY.userId, null);
  assert.equal(rpc.mapOwnProfile({ community_status: "mystery" }).status, "active");
  assert.equal(rpc.isCommunityMissingError({ code: "42703", message: "column profiles.community_joined_at does not exist" }), true);
  assert.equal(rpc.isCommunityMissingError({ code: "PGRST116", message: "no rows" }), false);
  assert.deepEqual(rpc.mapOwnBoardVisibility([
    { id: "d1", board: { id: "b1", visibility: "public" } },
    { id: "d2", board: [{ id: "b2", visibility: "weird" }] },
    { id: "d3", board: null },
  ]), {
    d1: { boardId: "b1", visibility: "public" },
    d2: { boardId: "b2", visibility: "private" },
    d3: { boardId: null, visibility: "private" },
  });
});

test("rpc: the name list is the C1 function set, nothing pending", () => {
  assert.deepEqual(rpc.PENDING_RPC.functions, []);
  assert.deepEqual(rpc.PENDING_RPC.held, []);
  assert.deepEqual(rpc.PENDING_RPC.args, {});
  assert.deepEqual(
    [...rpc.COMMUNITY_RPC_NAMES].filter((name) => !rpc.isPendingRpc(name)).sort(),
    [
      "block_user",
      "follow_boards",
      "follow_person",
      "get_community_person",
      "get_my_board_choice",
      "list_blocked_users",
      "list_community_boards",
      "list_follower_boards",
      "list_following",
      "list_following_boards",
      "list_my_followers",
      "remove_all_board_followers",
      "remove_follower",
      "report_user",
      "search_community_boards",
      "set_board_flash_for_followers",
      "set_board_visibility",
      "set_follow_flash",
      "set_my_boards_shown",
      "show_app_habit",
      "unblock_user",
      "unfollow_person",
      "update_community_profile",
    ],
  );
});

// ---------------------------------------------------------------------------
// Follow-up rules (C1 fixes, C7, C8)
// ---------------------------------------------------------------------------

test("profile: others see first and last name, and a new photo alone never renames", () => {
  // Shown as "Ziggy" from before; first and last name are something else.
  const saved = { firstName: "Ava", lastName: "Moreno", username: "ziggy" };
  assert.equal(rules.communityChangeFromProfile({ draft: { ...saved }, joined: true, saved }), null);
  assert.equal(rules.communityChangeFromProfile({ draft: { ...saved, firstName: " Ava  " }, joined: true, saved }), null);
  // The username is sent only when it changed: after the first change it can change once in 30 days.
  const renamed = rules.communityChangeFromProfile({ draft: { ...saved, lastName: "Cruz" }, joined: true, saved });
  assert.deepEqual(renamed, { displayName: "Ava Cruz", handle: null });
  assert.deepEqual(rules.communityChangeFromProfile({ draft: { ...saved, username: " Ava_M " }, joined: true, saved }), { displayName: "Ava Moreno", handle: "ava_m" });
  // Not in People: the profile row alone is saved.
  assert.equal(rules.communityChangeFromProfile({ draft: { ...saved, lastName: "Cruz" }, joined: false, saved }), null);
  // The new name is on screen before it goes out.
  assert.equal(rules.shownNameNote({ change: renamed, shownName: "Ziggy" }), "Others see Ziggy now. After saving they see Ava Cruz.");
  assert.equal(rules.shownNameNote({ change: null, shownName: "Ziggy" }), "Others see your first and last name.");
});

test("visibility row says when it couldn't load", () => {
  assert.equal(rules.visibilityRowDetail({ isLoading: true, failed: false, visibility: null }), "Loading…");
  assert.equal(rules.visibilityRowDetail({ isLoading: false, failed: true, visibility: null }), "Couldn't load");
  assert.equal(rules.visibilityRowDetail({ isLoading: false, failed: false, visibility: "public" }), "Everyone");
  assert.equal(rules.visibilityRowDetail({ isLoading: false, failed: false, visibility: "by_request" }), "Hidden");
});

test("flash copy matches the server's limits, from one constants place", () => {
  assert.deepEqual({ ...rules.FLASH_LIMITS }, { perPersonPerDay: 5, perBoardPerDay: 20, settingChangesPerHour: 60 });
  const copy = rules.followFlashCopy("Morgan Lee");
  assert.equal(
    copy.body,
    "Morgan Lee's board shows on yours for a moment when they complete a day. At most 5 times a day.",
  );
  assert.equal(rules.FLASH_MAX_PER_DAY, undefined);
  // The per-board switch is the receiving side.
  assert.equal(rules.BOARD_FLASH_COPY.title, "Play flashes on this board from people I follow");
  assert.equal(rules.FOLLOWERS_FLASH_COPY, undefined);
  assert.equal(rules.classifyCommunityError({ code: "54000", message: "rate_limited" }).kind, "rate_limited");
});

test("hidden notice says it is temporary and never who reported", () => {
  const notice = rules.memberNotice("hidden");
  assert.match(notice.body, /7 days/);
  assert.ok(!/reported by|who reported/i.test(notice.body));
});

test("live cards find the owner's page through the following list", () => {
  const following = [
    { ownerUserId: "u1", boardId: "b1", handle: "morganlee", displayName: "Morgan Lee", status: "following" },
    { ownerUserId: "u2", boardId: "b2", handle: "jordanpark", displayName: "Jordan Park", status: "following" },
    { ownerUserId: "u3", boardId: null, handle: "norakim", displayName: "Nora Kim", status: "requested" },
    { ownerUserId: "u4", boardId: "b4", handle: null, displayName: "No Handle", status: "following" },
  ];
  assert.equal(rules.handleForSharedBoard({ ownerUserId: "u2", boardId: "zz" }, following), "jordanpark");
  assert.equal(rules.handleForSharedBoard({ ownerUserId: null, boardId: "b1" }, following), "morganlee");
  assert.equal(rules.handleForSharedBoard({ ownerUserId: "u3" }, following), null, "a request is not a follow");
  assert.equal(rules.handleForSharedBoard({ ownerUserId: "u4", boardId: "b4" }, following), null, "no handle, no page");
  assert.equal(rules.handleForSharedBoard({ ownerName: "Morgan Lee" }, following), null, "names match only in demo");
  assert.equal(rules.handleForSharedBoard({ ownerName: "Morgan Lee" }, following, { matchByName: true }), "morganlee");
});

test("rpc: board rows read the mode fields and default to Goal", () => {
  const simple = rpc.mapBoardRow({
    board_id: "b1",
    owner_user_id: "u1",
    recipe_id: "simple",
    anchor_date: "2026-10-01",
    day_log: { end: "2026-12-13", n: 8, bits: "ff" },
    board_days: grid(),
    today_row: 6,
    current_week_start: "2026-12-07",
  });
  assert.equal(simple.mode, "simple");
  assert.equal(simple.anchorDate, "2026-10-01");
  assert.deepEqual(simple.dayLog, { end: "2026-12-13", n: 8, bits: "ff" });
  const older = rpc.mapBoardRow({ board_id: "b2", owner_user_id: "u2", recipe_id: "something", anchor_date: "soon" });
  assert.equal(older.mode, "goal");
  assert.equal(older.anchorDate, null);
  assert.equal(older.dayLog, null);
});

test("rpc: the board flash switch (recipient side) is in use; missing-function errors only", () => {
  assert.equal(rpc.isPendingRpc(rpc.communityRpc.setBoardFlashForFollowers.name), false);
  assert.deepEqual(rpc.communityRpc.setBoardFlashForFollowers.args({ boardId: "b1", enabled: false }), { p_board_id: "b1", p_enabled: false });
  assert.deepEqual(rpc.communityRpc.setBoardFlashForFollowers.map(null, { boardId: "b1", enabled: true }), { enabled: true });
  assert.deepEqual(rpc.communityRpc.setBoardFlashForFollowers.map({ flash_for_following: false }, { boardId: "b1", enabled: true }), { enabled: false });
  assert.deepEqual(rpc.mapOwnBoardFlash([{ id: "d1", flash_for_following: true }, { id: "d2" }]), { d1: true, d2: null });
  assert.equal(rpc.isMissingRpcError({ code: "PGRST202", message: "Could not find the function public.join_community(p_age_confirmed, ...)" }), true);
  assert.equal(rpc.isMissingRpcError({ code: "54000", message: "rate_limited" }), false);
});

// ---------------------------------------------------------------------------
// Requests: what Approve shares, and the server's answers (M2, M3)
// ---------------------------------------------------------------------------

test("rpc: following says which follows came from a share code", () => {
  const entries = rpc.communityRpc.listFollowing.map([
    { owner_user_id: "u1", status: "following", board_id: "b1", source: "legacy" },
    { owner_user_id: "u2", status: "following", board_id: "b2" },
  ]);
  assert.deepEqual(entries.map((entry) => entry.source), ["legacy", "community"]);
});

test("rpc: the board choice; an unreadable answer never asks", () => {
  const read = rpc.communityRpc.getMyBoardChoice;
  assert.deepEqual(read.map({ answered: false, shown: false, boards: 1, needs_name: true, first_board: true }), { answered: false, shown: false, boards: 1, needsName: true });
  assert.equal(rules.shouldAskToShow(read.map(null)), false);
  assert.deepEqual(rpc.communityRpc.setMyBoardsShown.args({ shown: true, displayName: null }), { p_shown: true, p_display_name: null });
  assert.equal(rpc.communityRpc.setMyBoardsShown.map({ status: "display_name_invalid" }).status, "display_name_invalid");
});

test("rpc: followers' boards keep whether I follow back", () => {
  const boards = rpc.communityRpc.listFollowerBoards.map([
    { board_id: "b1", owner_user_id: "u1", display_name: "Riley", board_days: grid(), today_row: 0, is_following: true },
    { owner_user_id: "u2" },
  ]);
  assert.deepEqual(boards.map((board) => [board.boardId, board.isFollowing]), [["b1", true]]);
});

test("own cards and rows are recognised by user id, not handle", () => {
  assert.equal(rules.isOwn("u-me", { userId: "u-me" }), true);
  assert.equal(rules.isOwn("u-other", { userId: "u-me" }), false);
  assert.equal(rules.isOwn("u-me", { userId: null }), false);
  assert.equal(rules.isOwn(null, { userId: "u-me" }), false);
  const boards = [{ ownerUserId: "u-me" }, { ownerUserId: "u-other" }];
  assert.deepEqual(rules.otherPeoplesBoards(boards, "u-me"), [{ ownerUserId: "u-other" }], "Everyone shows other people only");
  assert.equal(rules.otherPeoplesBoards(boards, null).length, 2);
});

// ---------------------------------------------------------------------------
// Report after block (M4)
// ---------------------------------------------------------------------------

test("report: the person is handed over in memory, never in the URL, and needs no lookup", () => {
  reportTarget.clearReportTarget();
  assert.equal(reportTarget.reportTarget(), null);
  const route = reportTarget.openReportFor({ userId: "u-max", displayName: "Max Spammer", handle: "maxspam" });
  assert.equal(route, "/community/report");
  assert.ok(!route.includes("?"));
  assert.ok(!/u-max|maxspam/.test(route));
  assert.deepEqual(reportTarget.reportTarget(), { userId: "u-max", displayName: "Max Spammer", handle: "maxspam" });
  // A blocked person has no handle lookup left; the id alone is enough to report.
  reportTarget.openReportFor({ userId: "u-blocked", displayName: "Blocked Person", handle: null });
  assert.equal(reportTarget.reportTarget().userId, "u-blocked");
  assert.deepEqual(rpc.communityRpc.reportUser.args({ userId: reportTarget.reportTarget().userId, reason: "harassment", note: null }), {
    p_user_id: "u-blocked",
    p_reason: "harassment",
    p_details: null,
  });
  reportTarget.clearReportTarget();
  assert.equal(reportTarget.reportTarget(), null);
});

test("report screen reads no person (no get_community_person, no search budget)", async () => {
  const source = await readFile(path.resolve("components/community/report-screen.tsx"), "utf8");
  assert.ok(!/useCommunityPerson|getPerson|useLocalSearchParams/.test(source));
  for (const file of ["person-screen.tsx", "community-profile-screen.tsx"]) {
    const page = await readFile(path.resolve(`components/community/${file}`), "utf8");
    assert.ok(!/community\/report\?/.test(page), file);
    assert.match(page, /openReportFor\(/, file);
  }
});

// ---------------------------------------------------------------------------
// Reconciliation with the SQL: every RPC name and p_* argument the app sends
// exists in the newest definition in supabase/migrations, except the ones
// listed as pending in community-rpc.ts.
// ---------------------------------------------------------------------------

async function newestFunctionArgs() {
  const { readdir } = await import("node:fs/promises");
  const dir = path.resolve("supabase/migrations");
  const files = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();
  const newest = new Map();
  for (const file of files) {
    const sql = await readFile(path.join(dir, file), "utf8");
    // Creates and drops in file order: a dropped function stays gone unless created again.
    const events = [];
    const create = /create\s+(?:or\s+replace\s+)?function\s+public\.([a-z_0-9]+)\s*\(/gi;
    let match;
    while ((match = create.exec(sql))) {
      let depth = 1;
      let index = create.lastIndex;
      while (depth > 0 && index < sql.length) {
        if (sql[index] === "(") depth += 1;
        else if (sql[index] === ")") depth -= 1;
        index += 1;
      }
      const list = sql.slice(create.lastIndex, index - 1);
      const args = [...list.matchAll(/(?:^|,)\s*(p_[a-z_0-9]+)\s/gi)].map((arg) => arg[1].toLowerCase());
      events.push({ at: match.index, name: match[1].toLowerCase(), args });
    }
    const drop = /drop\s+function\s+(?:if\s+exists\s+)?public\.([a-z_0-9]+)\s*\(/gi;
    while ((match = drop.exec(sql))) {
      events.push({ at: match.index, name: match[1].toLowerCase(), args: null });
    }
    events.sort((left, right) => left.at - right.at);
    for (const event of events) {
      if (event.args) newest.set(event.name, { args: event.args, file });
      else newest.delete(event.name);
    }
  }
  return newest;
}

test("rpc: every function and p_* argument the app sends is in the newest migration definition", async () => {
  const functions = await newestFunctionArgs();
  // Arguments for each spec, from a sample input (every field present).
  const sample = new Proxy({}, { get: (_, key) => (key === "cursor" ? { beforeActivity: "t", beforeBoardId: "b" } : "x") });
  const problems = [];
  for (const [key, spec] of Object.entries(rpc.communityRpc)) {
    if (rpc.isPendingRpc(spec.name)) {
      continue;
    }
    const found = functions.get(spec.name);
    if (!found) {
      problems.push(`${key}: function ${spec.name} is not in supabase/migrations`);
      continue;
    }
    const pendingArgs = rpc.PENDING_RPC.args[spec.name] ?? [];
    for (const arg of Object.keys(spec.args(sample))) {
      if (!found.args.includes(arg) && !pendingArgs.includes(arg)) {
        problems.push(`${key}: ${spec.name} has no argument ${arg} (newest in ${found.file})`);
      }
    }
  }
  // The shared-board owners read the Friends cards use.
  if (!functions.has("list_shared_board_owners")) problems.push("list_shared_board_owners is missing");
  assert.deepEqual(problems, []);
});

test("rpc: the pending lists stay true", async () => {
  const functions = await newestFunctionArgs();
  for (const name of rpc.PENDING_RPC.functions) {
    assert.equal(functions.has(name), false, `${name} now exists: move it to PENDING_RPC.held or wire it up`);
  }
  // Held ones exist, and their arguments are checked like any other.
  for (const name of rpc.PENDING_RPC.held) {
    const found = functions.get(name);
    assert.ok(found, `${name} is held but not in the migrations: move it to PENDING_RPC.functions`);
    const spec = Object.values(rpc.communityRpc).find((entry) => entry.name === name);
    for (const arg of Object.keys(spec.args({ boardId: "b", enabled: true }))) {
      assert.ok(found.args.includes(arg), `${name} has no ${arg}`);
    }
  }
  for (const [name, args] of Object.entries(rpc.PENDING_RPC.args)) {
    const found = functions.get(name);
    assert.ok(found, `${name} missing`);
    for (const arg of args) {
      assert.equal(found.args.includes(arg), false, `${name}(${arg}) now exists: remove it from PENDING_RPC.args`);
    }
  }
});

// ---------------------------------------------------------------------------
// Round two: community follows leave the shared-board read
// ---------------------------------------------------------------------------

const followingBoardRow = (overrides = {}) => ({
  board_id: "b-sam",
  owner_user_id: "u-sam",
  handle: "samrivera",
  display_name: "Sam Rivera",
  avatar_url: null,
  habit_name: "Guitar practice",
  weekly_target: 4,
  palette_preset: "rose",
  palette_custom: {},
  board_days: Array.from({ length: 21 }, () => [true, false, true, false, false, false, false]),
  current_week_start: "2026-12-14",
  today_row: 0,
  last_activity_at: "2026-12-14T15:00:00+00:00",
  recipe_id: "simple",
  day_log: null,
  anchor_date: "2026-10-01",
  flash_enabled: true,
  flash_transition: "column_wipe",
  flash_transition_speed: "fast",
  flash_dwell_seconds: 20,
  since: "2026-12-10T08:00:00+00:00",
  ...overrides,
});

test("rpc: list_following_boards rows become boards with my flash settings", () => {
  const [board, ...rest] = rpc.communityRpc.listFollowingBoards.map([
    followingBoardRow(),
    followingBoardRow({ board_id: null }),
    followingBoardRow({ board_id: "b-2", flash_dwell_seconds: 999, flash_enabled: null }),
  ]);
  assert.equal(rest.length, 1);
  assert.deepEqual(rpc.communityRpc.listFollowingBoards.args(undefined), {});
  assert.equal(board.boardId, "b-sam");
  assert.equal(board.handle, "samrivera");
  assert.equal(board.isFollowing, true);
  assert.equal(board.mode, "simple");
  assert.equal(board.flashEnabled, true);
  assert.equal(board.flashTransition, "column_wipe");
  assert.equal(board.flashTransitionSpeed, "fast");
  assert.equal(board.flashDwellSeconds, 20);
  assert.equal(board.since, "2026-12-10T08:00:00+00:00");
  // Out-of-range dwell and a missing switch fall back safely.
  assert.equal(rest[0].flashDwellSeconds, null);
  assert.equal(rest[0].flashEnabled, false);
  // No device id, time zone or presence is read.
  assert.ok(!("deviceId" in board) && !("timezone" in board) && !("lastSeenAt" in board));
});

test("rpc: the columns the following-boards mapper reads are the ones list_following_boards returns", async () => {
  const sql = await readFile(path.resolve("supabase/migrations/20261216109000_m2_community_reads_modes.sql"), "utf8");
  const start = sql.indexOf("create or replace function public.list_following_boards()");
  assert.ok(start >= 0);
  const header = sql.slice(start, sql.indexOf(")\nlanguage", start));
  for (const column of Object.keys(followingBoardRow())) {
    assert.match(header, new RegExp(`\\b${column}\\b`), column);
  }
});

test("following list: share-code boards first, community boards after, no board twice", () => {
  const legacy = [
    { id: "dev-morgan", boardId: "b-morgan", source: "legacy" },
    { id: "dev-jordan", boardId: "b-jordan", source: "legacy" },
  ];
  const community = [
    { id: "b-sam", boardId: "b-sam", source: "community" },
    // Followed through the community and shared by code: shows once, live.
    { id: "b-jordan", boardId: "b-jordan", source: "community" },
    { id: "b-leo-2", boardId: "b-leo-2", source: "community" },
    { id: "b-sam", boardId: "b-sam", source: "community" },
  ];
  const merged = rules.mergeFollowingBoards(legacy, community);
  assert.deepEqual(merged.map((board) => board.id), ["dev-morgan", "dev-jordan", "b-sam", "b-leo-2"]);
  assert.equal(merged.find((board) => board.boardId === "b-jordan").source, "legacy");
  // A share-code board from the old read without a board id is still kept.
  assert.deepEqual(rules.mergeFollowingBoards([{ id: "dev-x" }], []).map((board) => board.id), ["dev-x"]);
  assert.deepEqual(rules.mergeFollowingBoards([], community.slice(0, 1)).map((board) => board.id), ["b-sam"]);
});

test("following list: past the hourly read limit the last list stays, silently", () => {
  const previous = [{ boardId: "b-sam" }];
  const limited = { code: "54000", message: "rate_limited" };
  assert.deepEqual(rules.followingBoardsAfterError(previous, limited), { keep: previous });
  // Nothing to keep yet: an error like any other.
  assert.deepEqual(rules.followingBoardsAfterError(undefined, limited), { fail: limited });
  const offline = new TypeError("Network request failed");
  assert.deepEqual(rules.followingBoardsAfterError(previous, offline), { fail: offline });
  // About once a minute, well inside 360 reads an hour.
  assert.equal(rules.FOLLOWING_BOARDS_POLL_MS, 60_000);
  assert.ok(3_600_000 / rules.FOLLOWING_BOARDS_POLL_MS <= 360 / 4);
});

test("flash path: community follows use set_follow_flash, share-code boards the membership update", () => {
  assert.equal(rules.flashPathFor({ source: "community" }), "set_follow_flash");
  assert.equal(rules.flashPathFor({ source: "legacy" }), "membership");
  assert.equal(rules.flashPathFor({}), "membership");
  // Only what changes is sent.
  assert.deepEqual(rpc.communityRpc.setFollowFlash.args({ boardId: "b1", transition: "column_wipe" }), {
    p_board_id: "b1",
    p_transition: "column_wipe",
  });
  assert.deepEqual(
    rpc.communityRpc.setFollowFlash.args({ boardId: "b1", enabled: false, transitionSpeed: "fast", dwellSeconds: 20 }),
    { p_board_id: "b1", p_enabled: false, p_transition_speed: "fast", p_dwell_seconds: 20 },
  );
});

// ---------------------------------------------------------------------------
// The one off switch
// ---------------------------------------------------------------------------

test("switch: only a server that answers true has a community", () => {
  assert.equal(rpc.communitySwitch.isOn({ data: true, error: null }), true);
  assert.equal(rpc.communitySwitch.isOn({ data: false, error: null }), false);
  assert.equal(rpc.communitySwitch.isOn({ data: null, error: null }), false);
  assert.equal(rpc.communitySwitch.isOn({ data: null, error: { code: "PGRST202" } }), false);
  assert.equal(rpc.UNAVAILABLE_COMMUNITY.available, false);
  assert.equal(rpc.UNAVAILABLE_COMMUNITY.joined, false);
});

test("switch: a closed community is closed, whatever the profile that was asked for at the same time says", async () => {
  const source = await readFile(path.resolve("lib/community/cloud-backend.ts"), "utf8");
  const fetchMe = source.slice(source.indexOf("async fetchMe(userId)"), source.indexOf("fetchBoardChoice:"));
  assert.ok(fetchMe.indexOf("communitySwitch.isOn") > 0);
  // Together, because friends on Home wait for both.
  assert.match(fetchMe, /Promise\.all\(\[\s*rpcCall\(communitySwitch\.name\),\s*client\(\)\.from\("profiles"\)/);
  assert.ok(fetchMe.indexOf("return UNAVAILABLE_COMMUNITY") < fetchMe.indexOf("if (error)"));
  assert.ok(fetchMe.indexOf("communitySwitch.isOn") < fetchMe.indexOf("mapOwnProfile(data)"));
});

test("switch: every page a link can open says the community is closed", async () => {
  for (const file of ["board-visibility-screen.tsx", "community-profile-screen.tsx", "people-screen.tsx", "person-screen.tsx"]) {
    const page = await readFile(path.resolve(`components/community/${file}`), "utf8");
    assert.match(page, /<CommunityClosedCard \/>/, file);
  }
});

// ---------------------------------------------------------------------------
// Hooks hand out stable lists (a new [] per render looped the Friends tab)
// ---------------------------------------------------------------------------

test("stable empties: the same empty list and record every time", () => {
  assert.equal(rules.listOrEmpty(undefined), rules.listOrEmpty(null));
  assert.equal(rules.listOrEmpty(undefined).length, 0);
  const data = [1, 2];
  assert.equal(rules.listOrEmpty(data), data);
  assert.equal(rules.recordOrEmpty(undefined), rules.recordOrEmpty(null));
  const record = { a: 1 };
  assert.equal(rules.recordOrEmpty(record), record);
});

test("stable empties: no hook returns a fresh `?? []` or `?? {}` as a value", async () => {
  for (const file of ["hooks/use-community.ts", "hooks/use-friends.ts"]) {
    const source = await readFile(path.resolve(file), "utf8");
    const offenders = source
      .split("\n")
      .map((line, index) => ({ line, number: index + 1 }))
      // A returned property (`entries: query.data ?? [],`) or a returned expression.
      .filter(({ line }) => /^\s+\w+:\s.*\?\?\s*(\[\]|\{\})\s*,?\s*$/.test(line) || /^\s*return\s.*\?\?\s*(\[\]|\{\})\s*;?\s*$/.test(line));
    assert.deepEqual(offenders.map(({ number, line }) => `${file}:${number}: ${line.trim()}`), []);
  }
});

// ---------------------------------------------------------------------------
// Simulator pass fixes
// ---------------------------------------------------------------------------

test("community boards: no synthetic id or board id reaches a device call", async () => {
  const reveal = await readFile(path.resolve("hooks/use-board-reveal.ts"), "utf8");
  assert.match(reveal, /sourceDeviceId: board\.source === "community" \? undefined : board\.id/);
  const friends = await readFile(path.resolve("hooks/use-friends.ts"), "utf8");
  // The flash update refuses a community id it can't route, before the membership update.
  const flash = friends.slice(friends.indexOf("const setSharedBoardCelebrationMutation"));
  assert.ok(flash.indexOf("COMMUNITY_MEMBERSHIP_PREFIX") < flash.indexOf("setSharedBoardCelebrationPreferencesFromRepository("));
});

test("removing a follower says who still sees the board", () => {
  assert.match(rules.removeFollowerCopy(true), /still see your board/);
  assert.match(rules.removeFollowerCopy(false), /shown to everyone, they can still see it/);
  assert.match(rules.removeFollowerCopy(true, 2), /still see your boards/);
  assert.match(rules.removeFollowerCopy(false, 2), /can still see and follow again/);
});

test("a follower who picked boards of mine says which", () => {
  const mine = [{ boardId: "gym", habit: "Gym" }, { boardId: "read", habit: "Read" }, { boardId: "yoga", habit: "Yoga" }];
  assert.equal(rules.followsOnly(mine, ["yoga", "gym"]), "Follows only Gym, Yoga");
  assert.equal(rules.followsOnly(mine, ["yoga", "gym", "read"]), null);
  assert.equal(rules.followsOnly(mine.slice(0, 1), ["gym"]), null);
  // Not one of my boards of today.
  assert.equal(rules.followsOnly(mine, ["put-away", null]), null);
});

test("a read that never answers fails after a while, with its own words", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "addone-read-limit-"));
  try {
    const source = await readFile("lib/read-limit.ts", "utf8");
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } });
    await writeFile(path.join(dir, "read-limit.mjs"), outputText, "utf8");
    const { NoAnswerError, withReadLimit } = await import(pathToFileURL(path.join(dir, "read-limit.mjs")).href);
    assert.equal(await withReadLimit(Promise.resolve(3), 20), 3);
    await assert.rejects(withReadLimit(Promise.reject(new Error("refused")), 20), /refused/);
    const failed = await withReadLimit(new Promise(() => {}), 20).catch((error) => error);
    assert.ok(failed instanceof NoAnswerError);
    const problem = rules.classifyCommunityError(failed);
    assert.equal(problem.title, "Couldn’t reach AddOne");
    assert.equal(problem.canRetry, true);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
