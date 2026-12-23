import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// Source checks for the React wiring of the hotspot pairing, which the node
// tests cannot render: the hook, the transport, the RNG and the screens.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFile(path.join(ROOT, file), "utf8");
const code = (text) => text.replace(/\/\/.*$/gm, ""); // without line comments

test("plaintext is never the default: the transport is required and demo is an explicit flag", async () => {
  const hook = code(await read("hooks/use-setup-flow-controller.ts"));
  assert.match(hook, /\bhotspotHttp: HotspotHttp;/);
  assert.doesNotMatch(hook, /hotspotHttp\?:/);
  assert.doesNotMatch(hook, /hotspotHttp = null/);
  assert.doesNotMatch(hook, /!hotspotHttp/);
  assert.match(hook, /if \(isDemo\) \{\s*\n\s*await submitPlaintextProvisioning\(preparedRequest, null\);/);
  const ap = code(await read("hooks/use-device-ap.ts"));
  assert.match(ap, /hotspotHttp: requestDeviceAp,/);
  assert.match(ap, /isDemo: mode === "demo",/);
});

test("the app's pairing RNG is expo-crypto getRandomValues (never getRandomBytes, which can fall back to Math.random)", async () => {
  const native = code(await read("lib/setup/pairing-native.ts"));
  assert.match(native, /getRandomValues\(new Uint8Array\(length\)\)/);
  assert.doesNotMatch(native, /getRandomBytes/);
});

test("the hook ends the pairing when the app goes to the background or inactive", async () => {
  const hook = code(await read("hooks/use-setup-flow-controller.ts"));
  assert.match(
    hook,
    /AppState\.addEventListener\("change", \(nextState\) => \{\s*\n\s*if \(nextState === "background" \|\| nextState === "inactive"\) \{\s*\n\s*hotspotRef\.current\?\.appBackgrounded\(\);/,
  );
});

test("the transport honours the controller's AbortSignal", async () => {
  const client = code(await read("lib/device-ap-client.ts"));
  assert.match(client, /request\.signal/);
});

test("screens: They don't match on the press screen, polite announcements, no focus jump per flip, theme type only", async () => {
  const scene = code(await read("components/setup/hotspot-pairing-scene.tsx"));
  const bar = scene.slice(scene.indexOf("export function HotspotPairingActionBar"));
  const press = bar.slice(bar.indexOf('case "press":'), bar.indexOf('case "failure":'));
  assert.match(press, /label="They don't match" onPress=\{actions\.digitsDoNotMatch\}/);
  assert.match(scene, /They match is now available\./);
  assert.match(scene, /announceForAccessibilityWithOptions\(message, \{ queue: true \}\)/);
  // Focus moves on a screen change only.
  assert.match(scene, /AccessibilityInfo\.setAccessibilityFocus\(node\);\s*\n\s*\}\s*\n\s*\}, 120\);\s*\n\s*return \(\) => clearTimeout\(timeoutId\);\s*\n\s*\}, \[view\.screen\]\);/);
  assert.doesNotMatch(scene, /instructionKey/);
  // Flexible digit boxes, capped text scaling, theme typography only.
  assert.match(scene, /flex: 1,/);
  assert.match(scene, /maxWidth: 56,/);
  assert.match(scene, /aspectRatio: 0\.8,/);
  assert.match(scene, /maxFontSizeMultiplier=\{DIGIT_MAX_FONT_SCALE\}/);
  assert.match(scene, /maxFontSizeMultiplier=\{TEXT_MAX_FONT_SCALE\}/);
  assert.doesNotMatch(scene, /fontWeight/);
  assert.doesNotMatch(scene, /fontSize: \d/);
  assert.doesNotMatch(scene, /width: 52|height: 64/);
});
