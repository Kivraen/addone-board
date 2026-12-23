import { USB_SETUP_URL } from "@/lib/setup/hotspot-pairing";

// The app serves its own copy of the browser setup page (web/setup), which uses the app's
// sign-in. The web build sets its address; the public copy is on another host.
export const WEB_SETUP_URL = process.env.EXPO_PUBLIC_WEB_SETUP_URL || USB_SETUP_URL;

/**
 * Whether this browser has Web Serial: Chrome, Edge and Opera on a computer, Firefox 151
 * and later, and Chrome 148 and later on Android phones that expose wired serial ports.
 * No browser on an iPhone has it. The setup page checks the details.
 */
export function browserCanReachUsb(nav: object | undefined = globalThis.navigator) {
  return !!nav && "serial" in nav;
}
