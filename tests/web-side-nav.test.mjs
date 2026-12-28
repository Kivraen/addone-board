import assert from "node:assert/strict";
import test from "node:test";

import { hasSideNav, sideNavTab } from "../lib/web-layout.ts";

test("side navigation: every page belongs to a tab, and sign-in has none", () => {
  assert.equal(sideNavTab("/"), "/");
  assert.equal(sideNavTab("/devices/board-1/settings/routine"), "/");
  assert.equal(sideNavTab("/onboarding"), "/");
  assert.equal(sideNavTab("/friends-arrange"), "/friends");
  assert.equal(sideNavTab("/community/u/ava"), "/friends");
  assert.equal(sideNavTab("/community/profile"), "/profile");
  assert.equal(sideNavTab("/profile/edit"), "/profile");
  assert.equal(sideNavTab("/support"), "/profile");
  assert.equal(sideNavTab("/settings"), "/profile");
  assert.equal(hasSideNav("/sign-in"), false);
  assert.equal(hasSideNav("/auth/callback"), false);
  assert.equal(hasSideNav("/devices/board-1/history"), true);
});
