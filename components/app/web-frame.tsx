import type { PropsWithChildren } from "react";

/** The side navigation around every page of the web app on a computer. The phone app has none. */
export function WebFrame({ children }: PropsWithChildren) {
  return <>{children}</>;
}
