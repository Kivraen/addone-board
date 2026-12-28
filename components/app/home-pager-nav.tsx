import type { HomePage } from "@/lib/owned-boards";
import { showsHomePageDots } from "@/lib/owned-boards";
import type { AddOneDevice } from "@/types/addone";
import { HomePagerDots } from "./home-board-pager";

export type HomePagerNavProps = {
  devices: AddOneDevice[];
  pages: HomePage[];
  index: number;
  onGo: (index: number) => void;
};

/** Native: a light per board once there is more than one; swiping does the rest. */
export function HomePagerNav(props: HomePagerNavProps) {
  return showsHomePageDots(props.pages) ? <HomePagerDots {...props} /> : null;
}

/** Height the nav takes in the page flow when it is shown. */
export const HOME_PAGER_NAV_HEIGHT = 20;
