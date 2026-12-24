import { AccessibilityInfo } from "react-native";

let region: HTMLElement | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Says a short result to people who use a screen reader. iPhone has no live regions, and a browser reads only one that was already on the page. */
export function announce(text: string) {
  if (process.env.EXPO_OS !== "web") {
    AccessibilityInfo.announceForAccessibility(text);
    return;
  }

  if (!region) {
    region = document.createElement("div");
    region.setAttribute("aria-live", "polite");
    region.style.cssText = "position:fixed;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap";
    document.body.appendChild(region);
  }
  const target = region;
  // Emptied first: the same words twice in a row are otherwise not a change.
  target.textContent = "";
  clearTimeout(timer);
  timer = setTimeout(() => {
    target.textContent = text;
    // Read by now. Left there, it would be found later at the end of any page.
    timer = setTimeout(() => {
      target.textContent = "";
    }, 5_000);
  }, 100);
}
