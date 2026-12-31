// Whether a page can be seen, from what the stacks around it tell. Pure, so the tests can load it on its own.

export type Page = {
  addListener: (event: "transitionEnd" | "transitionStart", moved: (event: { data?: { closing: boolean } }) => void) => () => void;
  getParent: () => Page | undefined;
};

/** Longer than anybody holds a page halfway. One that arrives says so before. */
export const LET_GO_MS = 5000;

/**
 * Tells whether another page lies over this one: from when it has slid in until it begins to leave, also under a
 * finger. That page may belong to any of the stacks this one stands in.
 */
export function watchSight(page: Page | undefined, tell: (isInSight: boolean) => void) {
  const covered = new Set<Page>();
  const stops: (() => void)[] = [];
  for (let at = page; at; at = at.getParent()) {
    const stack = at;
    /** Also while the page over it is held halfway. */
    let isBelow = false;
    let letGo: ReturnType<typeof setTimeout> | undefined;
    const put = (isCovered: boolean) => {
      if (isCovered) covered.add(stack);
      else covered.delete(stack);
      tell(covered.size === 0);
    };
    stops.push(
      stack.addListener("transitionStart", ({ data }) => {
        clearTimeout(letGo);
        if (data?.closing) return;
        put(false);
        // Let go halfway, the page over it slides back, and iOS doesn't tell this one. Only then: a page that opens
        // never waits for anything.
        if (isBelow) letGo = setTimeout(() => put(true), LET_GO_MS);
      }),
      stack.addListener("transitionEnd", ({ data }) => {
        clearTimeout(letGo);
        isBelow = data?.closing === true;
        put(isBelow);
      }),
      () => clearTimeout(letGo),
    );
  }
  return () => stops.forEach((stop) => stop());
}
