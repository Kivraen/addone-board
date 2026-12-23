// `PairingCrypto` (lib/setup/pairing.ts) on @noble/curves, @noble/hashes and
// @noble/ciphers (pure JS, pinned 2.4.0): the phone app on Hermes, which has
// no WebCrypto.
//
// Key material comes only from the injected `randomBytes` (expo-crypto's
// getRandomValues in the app, see lib/setup/pairing-native.ts; node:crypto in
// the tests): key generation passes an explicit seed, and nothing else here
// draws. Noble itself still draws from its default RNG (globalThis.crypto)
// for scalar-blinding randomness inside point multiplication: the p256
// multiplier probes globalThis.crypto.getRandomValues once when the module
// loads and, when present, draws 16 blinding bytes per secret multiply
// (getPublicKey, getSharedSecret). Where globalThis.crypto is absent (Hermes
// without a polyfill) the probe fails and noble uses its unblinded
// constant-time path; no secret ever comes from that source either way.
//
// Point checks: a peer key must be 65 bytes, prefix 0x04, both coordinates
// canonical (< p), on the curve and not the identity. lib/setup/pairing.ts
// checks the same before it calls the port; noble's Point.fromBytes and
// assertValidity check again here, independently.
//
// Private keys are single use: the secret scalar is zeroed after its one
// ECDH (the pairing never uses a key twice). JS cannot promise that no copy
// of a BigInt survives in memory; this is best effort, like the CryptoKey drop
// in the WebCrypto port.
//
// This port compares no secrets itself (pairing.ts compares the status MAC in
// constant time; GCM tag checks would be noble's, but the phone only seals).

import { gcm } from "@noble/ciphers/aes.js";
import { p256 } from "@noble/curves/nist.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";

import type { PairingCrypto, PairingKeyPair } from "./pairing";

export interface NoblePairingCryptoOptions {
  // Cryptographically strong bytes, exactly `length` of them.
  randomBytes: (length: number) => Uint8Array;
}

// What PairingKeyPair.privateKey holds for this port. Opaque to pairing.ts.
interface NoblePrivateKey {
  readonly kind: "noble-p256";
  secretKey: Uint8Array;
}

const POINT_BYTES = 65;
const COORDINATE_BYTES = 32;
const KEY_BYTES = 32;
const GCM_NONCE_BYTES = 12;

function isNoblePrivateKey(value: unknown): value is NoblePrivateKey {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as NoblePrivateKey).kind === "noble-p256" &&
    (value as NoblePrivateKey).secretKey instanceof Uint8Array
  );
}

// Throws unless `bytes` is a valid uncompressed P-256 public key.
export function assertNobleP256PublicKey(bytes: unknown): asserts bytes is Uint8Array {
  if (!(bytes instanceof Uint8Array) || bytes.length !== POINT_BYTES || bytes[0] !== 0x04) {
    throw new Error("Not an uncompressed P-256 point.");
  }
  // fromBytes: canonical coordinates (Fp.fromBytes refuses >= p) and the
  // curve equation; assertValidity: not the identity, on the curve.
  const point = p256.Point.fromBytes(bytes);
  point.assertValidity();
  if (point.is0()) throw new Error("The identity is not a public key.");
}

// A key pair from a known secret scalar (tests and vectors only; the app
// always uses generateKeyPair()).
export function nobleKeyPairFromSecret(secretKey: Uint8Array): PairingKeyPair {
  if (!p256.utils.isValidSecretKey(secretKey)) throw new Error("Not a valid P-256 secret key.");
  const copy = Uint8Array.from(secretKey);
  const privateKey: NoblePrivateKey = { kind: "noble-p256", secretKey: copy };
  return { privateKey, publicKey: p256.getPublicKey(copy, false) };
}

export function createNoblePairingCrypto(options: NoblePairingCryptoOptions): PairingCrypto {
  if (typeof options?.randomBytes !== "function") {
    throw new Error("A randomBytes source is required.");
  }

  const draw = (length: number): Uint8Array => {
    const bytes = options.randomBytes(length);
    if (!(bytes instanceof Uint8Array) || bytes.length !== length) {
      throw new Error("The random source returned the wrong number of bytes.");
    }
    return bytes;
  };

  return {
    async aesGcmSeal(key, nonce, aad, plaintext) {
      if (!(key instanceof Uint8Array) || key.length !== KEY_BYTES) throw new Error("AES-256-GCM needs a 32-byte key.");
      if (!(nonce instanceof Uint8Array) || nonce.length !== GCM_NONCE_BYTES) throw new Error("GCM needs a 12-byte nonce.");
      // Noble returns ciphertext || 16-byte tag, as the WebCrypto port.
      return gcm(key, nonce, aad).encrypt(plaintext);
    },

    async ecdhSharedX(privateKey, peerPublicKey) {
      if (!isNoblePrivateKey(privateKey)) throw new Error("Not a key from this port.");
      assertNobleP256PublicKey(peerPublicKey);
      const secret = privateKey.secretKey;
      if (secret.every((byte) => byte === 0)) throw new Error("This private key was already used.");
      try {
        const shared = p256.getSharedSecret(secret, peerPublicKey, false); // 0x04 || X || Y
        const x = shared.slice(1, 1 + COORDINATE_BYTES);
        shared.fill(0);
        return x;
      } finally {
        secret.fill(0); // single use
      }
    },

    async generateKeyPair(): Promise<PairingKeyPair> {
      const seed = draw(p256.lengths.seed ?? 48);
      try {
        // randomSecretKey(seed) maps 48 random bytes to [1, n-1] with negligible bias.
        const secretKey = p256.utils.randomSecretKey(seed);
        const privateKey: NoblePrivateKey = { kind: "noble-p256", secretKey };
        return { privateKey, publicKey: p256.getPublicKey(secretKey, false) };
      } finally {
        seed.fill(0);
      }
    },

    async hmacSha256(key, data) {
      return hmac(sha256, key, data);
    },

    randomBytes(length) {
      return draw(length);
    },

    async sha256(data) {
      return sha256(data);
    },
  };
}
