import html2canvas from "html2canvas";

/**
 * Draws a view to a PNG, then opens the browser's share sheet where it takes files
 * (most phones) and downloads the picture everywhere else. react-native-view-shot
 * and expo-sharing do not work with current React Native for Web.
 */
export async function shareViewAsImage(view: unknown, { fileName, title }: { fileName: string; title: string }) {
  const canvas = await html2canvas(view as HTMLElement, { backgroundColor: null, logging: false, scale: 2, useCORS: true });
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("The picture could not be drawn.");

  const file = new File([blob], fileName, { type: "image/png" });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title });
      return;
    } catch (error) {
      const name = error instanceof Error ? error.name : "";
      // Closing the share sheet is a choice, not a failure. NotAllowedError means the
      // drawing took longer than the browser's window for a tap: download instead.
      if (name === "AbortError") return;
      if (name !== "NotAllowedError") throw error;
    }
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
