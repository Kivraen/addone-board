import { usePathname, useSegments } from "expo-router";
import { useEffect } from "react";

import { webTitle } from "@/lib/web-titles";

/** Names the browser tab after the screen. React Navigation would show route names. */
export function WebDocumentTitle() {
  const segments = useSegments() as string[];
  const pathname = usePathname();

  useEffect(() => {
    const title = webTitle(segments, /^\/community\/u\/@?([a-z0-9_]+)/i.exec(pathname)?.[1]);
    document.title = title;
    // The navigators set their own title after a transition; put ours back.
    const observer = new MutationObserver(() => {
      if (document.title !== title) document.title = title;
    });
    observer.observe(document.head, { characterData: true, childList: true, subtree: true });
    return () => observer.disconnect();
  }, [pathname, segments]);

  return null;
}
