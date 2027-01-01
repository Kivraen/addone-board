// How one picture gives way to the next on a board in the app. The times are those of firmware/src/after_checkin.h: change both together.

import type { Frame } from "./draw";
import { dissolve } from "./pictures";

/** By itself. */
export const GLIDE_MS = 1000;
/** After a press. */
export const QUICK_GLIDE_MS = 450;
/** While one picture gives way to the next, in ms: every second picture of the screen. A timer of 33.3 ms just misses it and waits for the third. */
export const CHANGE_STEP_MS = 30;

/** `share`, 0 to 1: how much of the time has gone. */
export const glideFrame = (from: Frame, to: Frame, share: number): Frame => (share >= 1 ? to : dissolve(from, to, Math.trunc(share * 1024)));
