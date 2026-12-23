// Browser layout breakpoint. From this width the tab screens show a side rail and
// Home puts the board beside its details. Native phones keep the phone layout even
// when they are turned sideways.
export const WIDE_LAYOUT_MIN_WIDTH = 960;
export const SIDE_RAIL_WIDTH = 216;

export function isWideWebLayout(width: number, os: string | undefined = process.env.EXPO_OS) {
  return os === "web" && width >= WIDE_LAYOUT_MIN_WIDTH;
}
