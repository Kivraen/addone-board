import { Linking } from "react-native";

import { APP_STORE_URL } from "@/lib/app-version";
import { showProblem } from "@/lib/problem-dialog";

export function openAppStore() {
  void Linking.openURL(APP_STORE_URL).catch((error: unknown) => showProblem("The App Store didn’t open", "Open the App Store and search for AddOne.", error));
}
