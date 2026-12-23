// Browsers only; see `share-image.web.ts`. Phones use react-native-view-shot and expo-sharing.
export async function shareViewAsImage(_view: unknown, _options: { fileName: string; title: string }): Promise<void> {
  throw new Error("shareViewAsImage is for browsers.");
}
