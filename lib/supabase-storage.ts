import AsyncStorage from "@react-native-async-storage/async-storage";
import { SupportedStorage } from "@supabase/supabase-js";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

import { failures } from "@/lib/observability";
import { createSessionStore, KeyValueStore } from "@/lib/session-store";

function secureStore(options: SecureStore.SecureStoreOptions): KeyValueStore {
  return {
    get: (key) => SecureStore.getItemAsync(key, options),
    remove: (key) => SecureStore.deleteItemAsync(key, options),
    set: (key, value) => SecureStore.setItemAsync(key, value, options),
  };
}

const browserOrAppStorage: KeyValueStore = {
  get: (key) => AsyncStorage.getItem(key),
  remove: (key) => AsyncStorage.removeItem(key),
  set: (key, value) => AsyncStorage.setItem(key, value),
};

const store =
  Platform.OS === "web"
    ? browserOrAppStorage
    : createSessionStore({
        fallback: browserOrAppStorage,
        onFault: (step, error) => failures.note(error, `sign-in storage: ${step}`),
        previous: secureStore({}),
        // Its own entry, because iOS keeps the old access rule when an entry is only updated.
        // Readable while the phone is locked: a refresh can finish just after locking.
        secure: secureStore({
          keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
          keychainService: "addone.session",
        }),
      });

export const supabaseStorage: SupportedStorage = {
  getItem: (key) => store.get(key),
  removeItem: (key) => store.remove(key),
  setItem: (key, value) => store.set(key, value),
};
