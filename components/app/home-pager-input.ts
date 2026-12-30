import type { RefObject } from "react";

export interface HomePagerInput {
  /** A swipe has just moved the pages, after `since` (in ms). */
  hasSwiped: (since: number) => boolean;
  /** One page on (1) or back (-1). */
  onStep: (step: 1 | -1) => void;
}

/** Mouse and trackpad are the browser's: see home-pager-input.web.ts. */
export function useHomePagerInput(_view: RefObject<unknown>, _input: HomePagerInput) {}
