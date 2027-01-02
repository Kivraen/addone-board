import AsyncStorage from "@react-native-async-storage/async-storage";

import { ADDONE_PRIVACY_VERSION, ADDONE_TERMS_VERSION } from "@/constants/legal";
import { isAcceptanceOf } from "@/lib/legal-gate";

// The last acceptance the server confirmed on this device, for opening the app without a connection.
const LEGAL_ACCEPTANCE_STORAGE_KEY = "addone-legal-accepted";

function currentAcceptance(userId: string) {
  return [userId, ADDONE_TERMS_VERSION, ADDONE_PRIVACY_VERSION].join("|");
}

export async function hasRememberedLegalAcceptance(userId: string) {
  try {
    return (await AsyncStorage.getItem(LEGAL_ACCEPTANCE_STORAGE_KEY)) === currentAcceptance(userId);
  } catch {
    return false;
  }
}

/** These terms or earlier ones: enough to open the app while the server can't be asked, and nothing could be accepted either. */
export async function hasRememberedAnyLegalAcceptance(userId: string) {
  try {
    return isAcceptanceOf(await AsyncStorage.getItem(LEGAL_ACCEPTANCE_STORAGE_KEY), userId);
  } catch {
    return false;
  }
}

export async function rememberLegalAcceptance(userId: string) {
  try {
    await AsyncStorage.setItem(LEGAL_ACCEPTANCE_STORAGE_KEY, currentAcceptance(userId));
  } catch {
    // The next check asks the server again.
  }
}
