// Counting visits and presses with Google Analytics happens only in a browser (measure.web.ts).

/** Whether this copy of the app counts visits and lets a person change that. */
export const canMeasure = false;

export function measureScreen(_pattern: string) {}

export function measureEvent(_name: string, _properties: Record<string, unknown> = {}) {}

export function askAboutMeasuring() {}
