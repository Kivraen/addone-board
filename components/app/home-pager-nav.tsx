import type { HomePage } from "@/lib/owned-boards";
import { showsHomePageDots } from "@/lib/owned-boards";
import { HomePagerDots } from "./home-board-pager";

export type HomePagerNavProps = {
  pages: HomePage[];
  index: number;
  onGo: (index: number) => void;
};

/** Native: page dots once there is more than one board; swiping does the rest. */
export function HomePagerNav({ pages, index, onGo }: HomePagerNavProps) {
  return showsHomePageDots(pages) ? <HomePagerDots pages={pages} index={index} onGo={onGo} /> : null;
}

/** Height the nav takes in the page flow when it is shown. */
export const HOME_PAGER_NAV_HEIGHT = 20;
