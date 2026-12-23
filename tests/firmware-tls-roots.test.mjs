import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

const header = readFileSync(new URL("../firmware/include/tls_roots.h", import.meta.url), "utf8");

// Published by the certificate authorities:
// https://letsencrypt.org/certificates/ and https://pki.goog/repository/
const PUBLISHED = {
  "ISRG Root X1": ["96bcec06264976f37460779acf28c5a7cfe8a3c0aae11a8ffcee05c0bddf08c6", "2035-06-04"],
  "ISRG Root X2": ["69729b8e15a86efc177a57afb7171dfc64add28c2fca8cf1507e34453ccb1470", "2040-09-17"],
  "GTS Root R1": ["d947432abde7b7fa90fc2e6b59101b1280e0e1c7e4e40fa3c6887fff57a7f4cf", "2036-06-22"],
  "GTS Root R4": ["349dfa4058c5e263123b398ae795573c4e1313c83fe68f93556cd5e8031b3c7d", "2036-06-22"],
};

for (const [name, [fingerprint, expires]] of Object.entries(PUBLISHED)) {
  test(`the board's copy of ${name} is the published certificate`, () => {
    const macro = `ADDONE_TLS_ROOT_${name.replaceAll(" ", "_").toUpperCase()}_PEM`;
    const lines = new RegExp(`#define ${macro} \\\\\n((?:  ".*\\\\n"(?: \\\\)?\n)+)`).exec(header)?.[1];
    const pem = lines?.replace(/^  "(.*)\\n"(?: \\)?$/gm, "$1");
    assert.ok(pem, `${macro} is missing`);
    const certificate = new X509Certificate(pem);
    assert.equal(certificate.fingerprint256.replaceAll(":", "").toLowerCase(), fingerprint);
    assert.match(certificate.subject, new RegExp(`CN=${name}$`, "m"));
    assert.equal(new Date(certificate.validTo).toISOString().slice(0, 10), expires);
  });
}
