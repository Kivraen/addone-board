import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { MAGIC, TRAILER_BYTES, checkFirmware, publicKeyHex, releaseKeys, signFirmware } from "../tools/firmware-release/sign.mjs";

const newKey = () => generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
const pem = (key) => key.export({ format: "pem", type: "pkcs8" });
const image = Buffer.concat([Buffer.from([0xe9]), Buffer.alloc(5000, 7)]);

test("a signed file is taken with either key, and any change to it is refused", () => {
  const [main, spare, stranger] = [newKey(), newKey(), newKey()];
  const keys = [publicKeyHex(main), publicKeyHex(spare)];
  for (const key of [main, spare]) {
    const signed = signFirmware(image, pem(key));
    assert.equal(signed.length, image.length + TRAILER_BYTES);
    assert.ok(signed.subarray(0, image.length).equals(image));
    assert.equal(checkFirmware(signed, keys), true);
    for (const at of [0, image.length - 1, image.length + 3, image.length + MAGIC.length + 9, signed.length - 1]) {
      const changed = Buffer.from(signed);
      changed[at] ^= 1;
      assert.equal(checkFirmware(changed, keys), false, `byte ${at}`);
    }
  }
  assert.equal(checkFirmware(signFirmware(image, pem(stranger)), keys), false);
  assert.equal(checkFirmware(image, keys), false);
});

test("the tool refuses a signed file, another kind of file and another kind of key", () => {
  const key = pem(newKey());
  assert.throws(() => signFirmware(signFirmware(image, key), key), /already signed/);
  assert.throws(() => signFirmware(Buffer.alloc(5000), key), /not an ESP32/);
  const other = generateKeyPairSync("ec", { namedCurve: "P-384" }).privateKey;
  assert.throws(() => signFirmware(image, pem(other)), /P-256/);
});

test("tool and firmware agree on the form, and the keys are none or two different ones", () => {
  const header = readFileSync("firmware/src/ota_signature.h", "utf8");
  assert.match(header, new RegExp(`kMagic = "${MAGIC}"`));
  assert.match(header, new RegExp(`kTrailerBytes = ${TRAILER_BYTES};`));
  const keys = releaseKeys(readFileSync("firmware/include/release_keys.h", "utf8"));
  assert.ok(keys.length === 0 || (keys.length === 2 && keys[0] !== keys[1]));
  for (const key of keys) assert.match(key, /^04[0-9a-f]{128}$/);
});
