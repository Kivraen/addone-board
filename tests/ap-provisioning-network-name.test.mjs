import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import ts from "typescript";

// Which network name the app sends to the board (lib/ap-provisioning.ts).

const read = (name) => readFile(new URL(`../lib/${name}.ts`, import.meta.url), "utf8");
const toUrl = (source) => {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  });
  return `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`;
};
const codecUrl = toUrl(await read("ap-provisioning-codec"));
const envUrl = toUrl('export const runtimeConfig = { apProvisioningBaseUrl: "http://192.168.4.1" };');
const { buildApProvisioningRequest } = await import(
  toUrl((await read("ap-provisioning")).replace("@/lib/ap-provisioning-codec", codecUrl).replace("@/lib/env", envUrl))
);

const sentName = (draft) =>
  buildApProvisioningRequest({
    claimToken: "token",
    draft: { wifiPassword: "password", ...draft },
    onboardingSessionId: "session",
  }).payload.wifi_ssid;

test("a network picked from the board's list keeps its exact name", () => {
  assert.equal(sentName({ isPicked: true, wifiSsid: "Home " }), "Home ");
});

test("a typed name loses the space a keyboard adds", () => {
  assert.equal(sentName({ isPicked: false, wifiSsid: "Home " }), "Home");
  assert.equal(sentName({ wifiSsid: " Home" }), "Home");
});
