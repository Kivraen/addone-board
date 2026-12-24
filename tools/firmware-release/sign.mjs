// Signs a firmware file for updates over the internet, and checks one.
//
//   node tools/firmware-release/sign.mjs new-key <private.pem>
//       makes a key, writes the private half to the file, prints the public half for release_keys.h
//   node tools/firmware-release/sign.mjs sign <firmware.bin> <signed.bin> < private.pem
//   node tools/firmware-release/sign.mjs check <signed.bin>
//       checks it against firmware/include/release_keys.h
//
// The form of the last 96 bytes: firmware/src/ota_signature.h. Size and SHA-256 of the release
// row are those of the signed file.

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const TRAILER_BYTES = 96;
export const MAGIC = "ADDONE-OTA-SIG-1";

// The last 65 bytes of the DER form are the uncompressed point.
export function publicKeyHex(key) {
  return createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-65).toString("hex");
}

function publicKeyFromHex(hex) {
  const point = Buffer.from(hex, "hex");
  if (point.length !== 65 || point[0] !== 4) throw new Error("A public key is 130 hex digits and starts with 04.");
  return createPublicKey({
    format: "jwk",
    key: { crv: "P-256", kty: "EC", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") },
  });
}

function hasTrailer(file) {
  return file.length > TRAILER_BYTES && file.subarray(-TRAILER_BYTES, -TRAILER_BYTES + MAGIC.length).toString("latin1") === MAGIC;
}

export function signFirmware(image, privateKeyPem) {
  if (image[0] !== 0xe9) throw new Error("This is not an ESP32 firmware file.");
  if (hasTrailer(image)) throw new Error("This file is already signed.");
  const key = createPrivateKey(privateKeyPem);
  if (key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error("The key must be a P-256 key.");
  const signature = sign("sha256", image, key);
  const trailer = Buffer.alloc(TRAILER_BYTES);
  trailer.write(MAGIC, "latin1");
  trailer[MAGIC.length] = signature.length;
  signature.copy(trailer, MAGIC.length + 1);
  return Buffer.concat([image, trailer]);
}

export function checkFirmware(file, publicKeys) {
  if (!hasTrailer(file)) return false;
  const trailer = file.subarray(-TRAILER_BYTES);
  const end = MAGIC.length + 1 + trailer[MAGIC.length];
  if (end > TRAILER_BYTES || trailer.subarray(end).some((byte) => byte !== 0)) return false;
  const signature = trailer.subarray(MAGIC.length + 1, end);
  const image = file.subarray(0, -TRAILER_BYTES);
  return publicKeys.some((hex) => verify("sha256", image, publicKeyFromHex(hex), signature));
}

export function releaseKeys(header) {
  return [...header.matchAll(/^#define ADDONE_RELEASE(?:_SPARE)?_KEY "([0-9a-f]*)"$/gm)].map((match) => match[1]).filter(Boolean);
}

function main([command, from, to]) {
  if (command === "new-key" && from) {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    writeFileSync(from, privateKey.export({ format: "pem", type: "pkcs8" }), { flag: "wx", mode: 0o600 });
    console.log(publicKeyHex(privateKey));
  } else if (command === "sign" && from && to) {
    const signed = signFirmware(readFileSync(from), readFileSync(0));
    writeFileSync(to, signed, { flag: "wx" });
    console.log(`size_bytes ${signed.length}\nsha256     ${createHash("sha256").update(signed).digest("hex")}`);
  } else if (command === "check" && from) {
    const keys = releaseKeys(readFileSync(new URL("../../firmware/include/release_keys.h", import.meta.url), "utf8"));
    if (!keys.length) throw new Error("release_keys.h holds no key.");
    if (!checkFirmware(readFileSync(from), keys)) throw new Error("Not signed with a key from release_keys.h: boards refuse this file.");
    console.log("Signed with a key that boards know.");
  } else {
    throw new Error("Use: new-key <private.pem> | sign <firmware.bin> <signed.bin> < private.pem | check <signed.bin>");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
