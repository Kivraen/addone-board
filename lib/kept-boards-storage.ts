import AsyncStorage from "@react-native-async-storage/async-storage";

import { createKeptBoards } from "@/lib/kept-boards";

/** One for the whole app. Emptied at sign-out (providers/auth-provider.tsx). */
export const keptBoards = createKeptBoards(AsyncStorage);
