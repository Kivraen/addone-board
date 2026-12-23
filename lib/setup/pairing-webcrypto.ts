// `PairingCrypto` (lib/setup/pairing.ts) on WebCrypto: the setup page in a
// browser (secure context). Not for the phone app: Hermes has no
// crypto.subtle or getRandomValues.
//
// ECDH P-256 keys are generated non-extractable; the shared secret is the
// 256-bit x-coordinate (deriveBits). Importing a raw peer key validates it
// against the curve.

import type { PairingCrypto, PairingKeyPair } from "./pairing";

// A fresh ArrayBuffer copy, so the DOM types accept it whatever buffer backs
// the Uint8Array.
function buffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.length);
  new Uint8Array(copy).set(bytes);
  return copy;
}

export function createWebCryptoPairingCrypto(webCrypto: Crypto = globalThis.crypto): PairingCrypto {
  if (!webCrypto?.subtle || typeof webCrypto.getRandomValues !== "function") {
    throw new Error("WebCrypto is not available here.");
  }
  const subtle = webCrypto.subtle;
  const ecdh = { name: "ECDH", namedCurve: "P-256" } as const;

  return {
    async aesGcmSeal(key, nonce, aad, plaintext) {
      const keyBuffer = buffer(key);
      const plainBuffer = buffer(plaintext);
      try {
        const cryptoKey = await subtle.importKey("raw", keyBuffer, { name: "AES-GCM" }, false, ["encrypt"]);
        const sealed = await subtle.encrypt(
          { additionalData: buffer(aad), iv: buffer(nonce), name: "AES-GCM", tagLength: 128 },
          cryptoKey,
          plainBuffer,
        );
        return new Uint8Array(sealed);
      } finally {
        new Uint8Array(keyBuffer).fill(0);
        new Uint8Array(plainBuffer).fill(0);
      }
    },

    async ecdhSharedX(privateKey, peerPublicKey) {
      const peer = await subtle.importKey("raw", buffer(peerPublicKey), ecdh, false, []);
      const bits = await subtle.deriveBits({ name: "ECDH", public: peer }, privateKey as CryptoKey, 256);
      return new Uint8Array(bits);
    },

    async generateKeyPair(): Promise<PairingKeyPair> {
      const pair = (await subtle.generateKey(ecdh, false, ["deriveBits"])) as CryptoKeyPair;
      const publicKey = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
      return { privateKey: pair.privateKey, publicKey };
    },

    async hmacSha256(key, data) {
      const keyBuffer = buffer(key);
      try {
        const cryptoKey = await subtle.importKey("raw", keyBuffer, { hash: "SHA-256", name: "HMAC" }, false, ["sign"]);
        return new Uint8Array(await subtle.sign("HMAC", cryptoKey, buffer(data)));
      } finally {
        new Uint8Array(keyBuffer).fill(0);
      }
    },

    randomBytes(length) {
      return webCrypto.getRandomValues(new Uint8Array(length));
    },

    async sha256(data) {
      return new Uint8Array(await subtle.digest("SHA-256", buffer(data)));
    },
  };
}
