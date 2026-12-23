// Page only: loads the vendored esptool-js bundle from this page's own host
// (CSP script-src 'self') the first time a board is read or written, and hands
// it to flasher-tool.ts. The build copies the bundle to ESPTOOL_BUNDLE_PATH.

import { UsbError } from "../../../lib/setup/adapters/usb";
import type { OpenLoader } from "../../../lib/setup/adapters/usb";
import { createEsptoolLoader } from "./flasher-tool";
import type { EsptoolModule } from "./flasher-tool";

// Relative to the page. Must match ESPTOOL_VERSION in web/setup/build.mjs (tested).
export const ESPTOOL_BUNDLE_PATH = "vendor/esptool-js-0.7.1/bundle.js";

let opener: Promise<OpenLoader> | null = null;

function loadOpener(): Promise<OpenLoader> {
  if (!opener) {
    const url = new URL(ESPTOOL_BUNDLE_PATH, document.baseURI).href;
    opener = (import(url) as Promise<EsptoolModule>).then((esptool) => createEsptoolLoader(esptool));
    opener.catch(() => {
      opener = null; // try again on the next click
    });
  }
  return opener;
}

export const openRealLoader: OpenLoader = async (port) => {
  let open: OpenLoader;
  try {
    open = await loadOpener();
  } catch {
    throw new UsbError("flasher_missing", "The flashing tool could not be loaded.");
  }
  return open(port);
};
