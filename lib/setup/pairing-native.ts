// The phone app's pairing crypto: the noble port with expo-crypto's native
// CSPRNG (SecRandomCopyBytes on iOS, SecureRandom on Android) as the only
// source of randomness. Kept apart from pairing-noble.ts so the node tests
// load the port without expo-crypto.

import { getRandomValues } from "expo-crypto";

import type { PairingCrypto } from "./pairing";
import { createNoblePairingCrypto } from "./pairing-noble";

// getRandomValues, not getRandomBytes: expo-crypto 55.0.19's getRandomBytes
// falls back to Math.random in __DEV__ under a remote JS debugger
// (build/Crypto.js); getRandomValues always calls the native module.
// The pairing draws at most 48 bytes per call (limit 65536).
export function createAppPairingCrypto(): PairingCrypto {
  return createNoblePairingCrypto({ randomBytes: (length) => getRandomValues(new Uint8Array(length)) });
}
