import AsyncStorage from "@react-native-async-storage/async-storage";

import { createKeptFriends } from "@/lib/kept-friends";

/** One for the whole app. Emptied at sign-out (providers/auth-provider.tsx). */
export const keptFriends = createKeptFriends(AsyncStorage);
