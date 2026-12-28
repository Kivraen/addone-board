import "react-native-url-polyfill/auto";

import { createClient, Session } from "@supabase/supabase-js";

import { keepSignInOnServerFaults, neverWithoutSignIn } from "@/lib/auth-fetch";
import { connectionFetch } from "@/lib/connection-fetch";
import { runtimeConfig } from "@/lib/env";
import { Database } from "@/lib/supabase/database.types";
import { supabaseStorage } from "@/lib/supabase-storage";

let supabaseClient: ReturnType<typeof createClient<Database>> | null = null;

export function getSupabaseClient() {
  if (!runtimeConfig.isSupabaseConfigured) {
    return null;
  }

  if (!supabaseClient) {
    supabaseClient = createClient<Database>(runtimeConfig.supabaseUrl, runtimeConfig.supabaseAnonKey, {
      auth: {
        autoRefreshToken: true,
        detectSessionInUrl: false,
        flowType: "implicit",
        persistSession: true,
        storage: supabaseStorage,
      },
      // The app repeats failed reads itself. The library's own repeats (three more
      // tries over 7 seconds) would come on top, and "Couldn't reach AddOne" far too late.
      db: { retry: false },
      global: {
        fetch: neverWithoutSignIn(keepSignInOnServerFaults(connectionFetch), {
          hasStoredSignIn: async () => Boolean(await readStoredSession()),
          publicKey: runtimeConfig.supabaseAnonKey,
        }),
        headers: {
          "X-Client-Info": process.env.EXPO_OS === "web" ? "addone-web" : "addone-mobile",
        },
      },
    });
  }

  return supabaseClient;
}

/**
 * The sign-in kept on this device, without asking the server. supabase-js answers "no session"
 * when it can't reach the server to renew one, although the person is still signed in.
 * Throws when the phone can't read it now, which is not the same as "nothing there".
 */
export async function readStoredSession(): Promise<Session | null> {
  const client = getSupabaseClient();
  if (!client) {
    return null;
  }

  const { storageKey } = client.auth as unknown as { storageKey: string };
  const value = await supabaseStorage.getItem(storageKey);
  try {
    const session = value ? (JSON.parse(value) as Session) : null;
    return session?.refresh_token && session.user?.id ? session : null;
  } catch {
    return null;
  }
}
