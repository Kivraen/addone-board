// Loads the setup page's modules (and the lib/setup modules they import) for
// node tests, through the page's own build step (web/setup/build.mjs), into a
// temp folder. Not a test file itself.

import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { REPO_ROOT, transpileGraph } from "../web/setup/build.mjs";

const ENTRIES = [
  "lib/setup/run.ts",
  "lib/setup/adapters/usb.ts",
  "web/setup/src/fake-board.ts",
  "web/setup/src/browser-support.ts",
  "web/setup/src/release.ts",
  "web/setup/src/copy.ts",
  "web/setup/src/qr.ts",
  "web/setup/src/flasher-tool.ts",
  "lib/setup/cloud.ts",
  "web/setup/src/supabase-lite.ts",
  "web/setup/src/fake-cloud.ts",
  "web/setup/src/page-rules.ts",
  "lib/community/rules.ts",
  "web/setup/src/live-board.ts",
  "web/setup/src/port-window.ts",
];

export async function loadWebSetupModules() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "addone-web-setup-"));
  transpileGraph(
    ENTRIES.map((entry) => path.join(REPO_ROOT, entry)),
    tempDir,
    { extension: ".mjs" },
  );
  const load = (relative) => import(pathToFileURL(path.join(tempDir, relative.replace(/\.ts$/, ".mjs"))).href);
  return {
    browser: await load("web/setup/src/browser-support.ts"),
    cloud: await load("lib/setup/cloud.ts"),
    fakeCloud: await load("web/setup/src/fake-cloud.ts"),
    communityRules: await load("lib/community/rules.ts"),
    supabase: await load("web/setup/src/supabase-lite.ts"),
    types: await load("lib/setup/types.ts"),
    cleanup: () => rm(tempDir, { force: true, recursive: true }),
    copy: await load("web/setup/src/copy.ts"),
    qr: await load("web/setup/src/qr.ts"),
    fake: await load("web/setup/src/fake-board.ts"),
    flasher: await load("web/setup/src/flasher-tool.ts"),
    md5: await load("web/setup/src/md5.ts"),
    pageRules: await load("web/setup/src/page-rules.ts"),
    portWindow: await load("web/setup/src/port-window.ts"),
    protocol: await load("lib/setup/serial-protocol.ts"),
    live: await load("web/setup/src/live-board.ts"),
    machine: await load("lib/setup/machine.ts"),
    plan: await load("lib/setup/firmware-plan.ts"),
    release: await load("web/setup/src/release.ts"),
    repoRoot: REPO_ROOT,
    run: await load("lib/setup/run.ts"),
    usb: await load("lib/setup/adapters/usb.ts"),
  };
}
