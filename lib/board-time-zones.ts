import { getDeviceTimezoneStatus, getSupportedRegionalTimezones, placeOfZone, type SelectableDeviceTimezoneOption } from "@/lib/device-timezone";
import { OTHER_NAMES, PLACES } from "@/lib/time-zones/places";

// Boards from before firmware 2.0.0 know nine zones and run any other name on Pacific time without
// saying so. A newer board names its table in each snapshot (settings.tz_table) and knows every zone.

type Board = { knowsTimeZones?: boolean } | null | undefined;

const NAMES = new Set([...PLACES.map(([zone]) => zone), ...OTHER_NAMES]);

export interface TimeZoneChoice extends SelectableDeviceTimezoneOption {
  /** The country, for telling places apart. */
  detail?: string;
}

const SHORT: readonly TimeZoneChoice[] = getSupportedRegionalTimezones();
const ALL: readonly TimeZoneChoice[] = [
  ...SHORT,
  ...PLACES.filter(([zone]) => !SHORT.some((option) => option.value === zone))
    .map(([zone, country]) => {
      const label = placeOfZone(zone);
      return { code: zone, detail: country, kind: "regional" as const, label, searchLabel: `${label} ${country} ${zone}`.toLowerCase(), value: zone };
    })
    .sort((left, right) => left.label.localeCompare(right.label, "en")),
];

export const timeZonesFor = (board: Board) => (board?.knowsTimeZones ? ALL : SHORT);

/** Whether the board follows this name, for `getDeviceTimezoneStatus` and `resolvePhoneTimezoneForDevice`. */
export const zoneCheckFor = (board: Board) => (board?.knowsTimeZones ? (name: string) => NAMES.has(name) : undefined);

/** False when this board would run the name on another zone's time without saying so. */
export const boardFollowsZone = (board: Board, zone: string) => getDeviceTimezoneStatus(zone, { knows: zoneCheckFor(board) }).supportedInBeta;
