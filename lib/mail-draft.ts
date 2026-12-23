import * as Clipboard from "expo-clipboard";
import * as Linking from "expo-linking";

import { ADDONE_SUPPORT_EMAIL } from "@/constants/external-links";
import { showDialog } from "@/lib/dialog";

/** Opens a mail draft; without a mail app the address and the draft are copied. */
export function writeMail(url: string) {
  void Linking.openURL(url).catch(async () => {
    await Clipboard.setStringAsync(`${ADDONE_SUPPORT_EMAIL}\n${decodeURIComponent(url.split("&body=")[1] ?? "")}`);
    showDialog("No mail app opened", `The address and your draft are copied. Send them to ${ADDONE_SUPPORT_EMAIL}.`);
  });
}
