// Loads lib/setup/pairing.ts and lib/setup/pairing-webcrypto.ts for the node
// tests, the same way tests/setup-test-loader.mjs loads the other setup
// modules (transpiled into a temp folder, relative imports get .mjs). Kept
// separate so the shared loader stays as it is. Not a test file itself.

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import ts from "typescript";

const SOURCES = ["lib/setup/pairing.ts", "lib/setup/pairing-webcrypto.ts"];

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export async function loadPairingModules() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "addone-pairing-"));
  for (const sourcePath of SOURCES) {
    const source = (await readFile(path.join(REPO_ROOT, sourcePath), "utf8")).replace(
      /from "(\.{1,2}\/[^"]+)"/g,
      (_, specifier) => `from "${specifier}.mjs"`,
    );
    const transpiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
      fileName: sourcePath,
    });
    const outPath = path.join(tempDir, sourcePath.replace(/\.ts$/, ".mjs"));
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, transpiled.outputText, "utf8");
  }
  const load = (name) => import(pathToFileURL(path.join(tempDir, `lib/setup/${name}.mjs`)).href);
  const vectors = JSON.parse(
    await readFile(path.join(REPO_ROOT, "firmware/test/vectors/pairing_p256_commit_sas_v1.json"), "utf8"),
  );
  return {
    cleanup: () => rm(tempDir, { force: true, recursive: true }),
    pairing: await load("pairing"),
    repoRoot: REPO_ROOT,
    vectors,
    webcrypto: await load("pairing-webcrypto"),
  };
}

// The WebCrypto port with the vectors' fixed phone key, and random bytes
// served from `randomQueue` in order (Na, then the GCM nonce).
export async function fixedPhoneCrypto(webcryptoModule, vectors, randomQueue) {
  const crypto = webcryptoModule.createWebCryptoPairingCrypto();
  const pub = Buffer.from(vectors.happy.app_pub_hex, "hex");
  const jwk = {
    crv: "P-256",
    d: Buffer.from(vectors.happy.app_private_hex, "hex").toString("base64url"),
    ext: false,
    kty: "EC",
    x: pub.subarray(1, 33).toString("base64url"),
    y: pub.subarray(33, 65).toString("base64url"),
  };
  const privateKey = await globalThis.crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits",
  ]);
  return {
    ...crypto,
    generateKeyPair: async () => ({ privateKey, publicKey: new Uint8Array(pub) }),
    randomBytes: (length) => {
      const next = randomQueue.shift();
      if (!next || next.length !== length) throw new Error(`scripted randomness: wanted ${length} bytes`);
      return new Uint8Array(next);
    },
  };
}
