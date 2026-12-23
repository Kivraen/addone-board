// DEV ONLY. Runs the phone's pairing crypto (lib/setup/pairing-native.ts) on
// the device's own JS engine against a few known answers from
// firmware/test/vectors/pairing_p256_commit_sas_v1.json, then one fresh key
// agreement with the device's random source, and shows what passed and how
// long it took. The values below are public test values, not secrets.
//
// Outside __DEV__ this route redirects to "/" and renders nothing else.
// Open it with exp://<host>:<port>/--/dev/pairing-crypto-check (Expo Go).

import { Redirect } from "expo-router";
import { useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";

import { theme } from "@/constants/theme";
import {
  buildAad,
  buildTranscript,
  computeCommitment,
  computeStatusMac,
  deriveCode,
  deriveSessionKey,
  deriveStatusKey,
  formatCode,
} from "@/lib/setup/pairing";
import { createAppPairingCrypto } from "@/lib/setup/pairing-native";
import { nobleKeyPairFromSecret } from "@/lib/setup/pairing-noble";

const V = {
  aesCt: "9f8ba4ce39a2a454c2010e4dd54dec71f88b38a5d173dab68b7a3bbba308f28d",
  appPrivate: "ee6cb1b6037186560d188504afa41fb768898c247812df4682cc1f9f47e85986",
  appPub:
    "042e07696a6302653accc11f09f6e84975caab310736b785db7706f322682907d321fd1b2bb50be5bb890d11332eedcf7bc38cde9206d142f026159f6611e2b85b",
  boardPub:
    "0449ae4e9e5f81b66faaf332868c57007f81b2508c9f88f93b78ebf99f8f0cf4b788a530f8be5b1404a86a57e508d2beb7e683a1baa3dad31a0b3754d08ca719c8",
  code: "62351",
  commit: "38c0ad4831b8cd2cdfaad41003027dab138b89bd0b95ecbb65a19ba3376ae4f3",
  gcmNonce: "d0d1d2d3d4d5d6d7d8d9dadb",
  k: "2ac2d8987cf9726b1951f99336c3ea1d02df7dc0f6936defa895de8924897579",
  kStatus: "1548c7e82a8320bf73cc30ac633338f15e12298b3538406efd471ec83025d37e",
  na: "a0a1a2a3a4a5a6a7a8a9aaabacadaeaf",
  nb: "b0b1b2b3b4b5b6b7b8b9babbbcbdbebf",
  pairId: "wMHCw8TFxsfIycrLzM3Ozw",
  pendingMac: "8c578412be32fa27df595b28f3e309c189ecd462ad2cacaf36573d6e16485a76",
  statusNonce: "606162636465666768696a6b6c6d6e6f",
  uid: "AK_97D32912D195EDB9315B1824",
  z: "c361a89dd09ffb8638b2e9842a9cab041626dd91fba767880e07980086033560",
};

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  return out;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

interface Row {
  ms: number;
  name: string;
  ok: boolean;
}

async function runChecks(): Promise<Row[]> {
  const crypto = createAppPairingCrypto();
  const rows: Row[] = [];
  const check = async (name: string, body: () => Promise<boolean>) => {
    const start = Date.now();
    let ok = false;
    try {
      ok = await body();
    } catch {
      ok = false;
    }
    rows.push({ ms: Date.now() - start, name, ok });
  };

  const appPub = fromHex(V.appPub);
  const boardPub = fromHex(V.boardPub);
  const na = fromHex(V.na);
  const nb = fromHex(V.nb);
  const z = fromHex(V.z);
  const transcript = buildTranscript(V.uid, appPub, boardPub, na, nb);

  await check("public key from a known private key", async () => toHex(nobleKeyPairFromSecret(fromHex(V.appPrivate)).publicKey) === V.appPub);
  await check("shared secret with the board key", async () => {
    const app = nobleKeyPairFromSecret(fromHex(V.appPrivate));
    return toHex(await crypto.ecdhSharedX(app.privateKey, boardPub)) === V.z;
  });
  await check("commitment", async () => toHex(await computeCommitment(crypto, appPub, na)) === V.commit);
  await check("session key", async () => toHex(await deriveSessionKey(crypto, z, transcript)) === V.k);
  await check("5-digit code", async () => formatCode(await deriveCode(crypto, transcript)) === V.code);
  await check("status check value", async () => {
    const key = await deriveStatusKey(crypto, z, transcript);
    if (toHex(key) !== V.kStatus) return false;
    return toHex(await computeStatusMac(crypto, key, V.pairId, "pending", fromHex(V.statusNonce))) === V.pendingMac;
  });
  await check("encryption (AES-256-GCM)", async () => {
    const plaintext = new TextEncoder().encode("addone-selfcheck");
    return toHex(await crypto.aesGcmSeal(fromHex(V.k), fromHex(V.gcmNonce), buildAad(V.pairId), plaintext)) === V.aesCt;
  });
  await check("fresh keys from the device's random source agree", async () => {
    const a = await crypto.generateKeyPair();
    const b = await crypto.generateKeyPair();
    const ab = toHex(await crypto.ecdhSharedX(a.privateKey, b.publicKey));
    const ba = toHex(await crypto.ecdhSharedX(b.privateKey, a.publicKey));
    return ab === ba && toHex(a.publicKey) !== toHex(b.publicKey) && toHex(crypto.randomBytes(16)) !== toHex(crypto.randomBytes(16));
  });
  return rows;
}

function PairingCryptoCheck() {
  const [rows, setRows] = useState<Row[] | null>(null);
  useEffect(() => {
    let live = true;
    void runChecks().then((result) => {
      if (live) setRows(result);
    });
    return () => {
      live = false;
    };
  }, []);

  const failed = rows?.filter((row) => !row.ok).length ?? 0;
  const total = rows?.reduce((sum, row) => sum + row.ms, 0) ?? 0;
  const summary = rows === null ? "Running…" : failed === 0 ? `ALL ${rows.length} PASSED in ${total} ms` : `${failed} FAILED`;

  return (
    <ScrollView
      contentContainerStyle={{ gap: 12, padding: 24, paddingTop: 96 }}
      style={{ backgroundColor: theme.colors.bgBase, flex: 1 }}
    >
      <Text style={{ ...theme.typography.title, color: theme.colors.textPrimary }}>Pairing crypto check</Text>
      <Text style={{ ...theme.typography.body, color: theme.colors.textPrimary }}>{summary}</Text>
      <View style={{ gap: 8 }}>
        {(rows ?? []).map((row) => (
          <Text key={row.name} style={{ ...theme.typography.body, color: theme.colors.textSecondary }}>
            {`${row.ok ? "PASS" : "FAIL"}  ${row.ms} ms  ${row.name}`}
          </Text>
        ))}
      </View>
    </ScrollView>
  );
}

export default function PairingCryptoCheckRoute() {
  if (!__DEV__) return <Redirect href="/" />;
  return <PairingCryptoCheck />;
}
