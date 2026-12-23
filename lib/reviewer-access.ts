import AsyncStorage from "@react-native-async-storage/async-storage";

const REVIEWER_PREVIEW_STORAGE_KEY = "addone-reviewer-preview-enabled";

export async function loadReviewerPreviewEnabled() {
  try {
    const value = await AsyncStorage.getItem(REVIEWER_PREVIEW_STORAGE_KEY);
    return value === "true";
  } catch {
    return false;
  }
}

export async function persistReviewerPreviewEnabled(enabled: boolean) {
  try {
    if (enabled) {
      await AsyncStorage.setItem(REVIEWER_PREVIEW_STORAGE_KEY, "true");
      return;
    }

    await AsyncStorage.removeItem(REVIEWER_PREVIEW_STORAGE_KEY);
  } catch {
    // Ignore local persistence failures and fall back to the in-memory flag.
  }
}
