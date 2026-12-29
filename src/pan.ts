/** The one narrow day grid: how many days it holds, and where they start.

 *  Day and Week are the same grid at two zooms, so the zoom itself — a whole number
 *  of days across a pane — is what the view keeps. Everything here is arithmetic, with no DOM. */

import { addDays } from "./dates";
import type { ViewMode } from "./types";

/** The fewest and the most days one narrow pane holds across. */
export const VISIBLE_DAYS_MIN = 1;
export const VISIBLE_DAYS_MAX = 7;

/** What Week opens at in a narrow pane that has never been zoomed. */
export const VISIBLE_DAYS_DEFAULT = 3;

/** True for the two modes a narrow pane draws as this one grid. */
export function isPanMode(mode: ViewMode): boolean {
	return mode === "week" || mode === "day";
}

/** The tab a zoom lights: one day is Day, anything wider is Week. */
export function tabFor(days: number): ViewMode {
	return clampVisibleDays(days) === 1 ? "day" : "week";
}

/** The days a tapped tab shows. Week comes back at the zoom it was `kept` at, and
 *  tapped again while it is `lit` goes back to its default. */
export function tabDays(mode: ViewMode, kept: number, lit: boolean): number {
	if (mode === "day") return 1;
	return lit ? VISIBLE_DAYS_DEFAULT : keptDays(kept);
}

/** A stored Week zoom: 2 to 7 days, since one day is Day's own. */
export function keptDays(value: unknown): number {
	const days = clampVisibleDays(value);
	return days < 2 ? VISIBLE_DAYS_DEFAULT : days;
}

/** `value` as a span of days: inside 1..7, and not necessarily whole — a pinch
 *  changes the width continuously, and only a release settles it. */
export function clampDaySpan(value: unknown): number {
	const days = Number(value);
	if (value === undefined || value === null || !Number.isFinite(days)) return VISIBLE_DAYS_DEFAULT;
	return Math.min(VISIBLE_DAYS_MAX, Math.max(VISIBLE_DAYS_MIN, days));
}

/** The same at rest: a whole number of days. */
export function clampVisibleDays(value: unknown): number {
	return Math.round(clampDaySpan(value));
}

/** The most days one drawn window holds — the visible span and both buffers. */
export const WINDOW_DAYS_MAX = 15;

/** How many days the window keeps either side of the visible span: a whole span
 *  where that still fits in `WINDOW_DAYS_MAX`, and never less than one, so a day
 *  may always be dragged fully off before the window is re-centred. */
export function panBuffer(visibleDays: number): number {
	const days = clampVisibleDays(visibleDays);
	return Math.max(1, Math.min(days, Math.floor((WINDOW_DAYS_MAX - days) / 2)));
}

/** The first day of the window drawn for a visible span starting at `first`. */
export function windowFirst(first: string, visibleDays: number): string {
	return addDays(first, -panBuffer(visibleDays));
}

/** How many days the window drawn from `first` holds. */
export function windowLength(visibleDays: number): number {
	return clampVisibleDays(visibleDays) + 2 * panBuffer(visibleDays);
}

/** The days a window holds, in order: the buffer, the visible span, the buffer. */
export function windowDays(first: string, visibleDays: number): string[] {
	return daysFrom(windowFirst(first, visibleDays), windowLength(visibleDays));
}

/** The days really on screen — the visible span inside the window. */
export function shownDays(first: string, visibleDays: number): string[] {
	const days = clampVisibleDays(visibleDays);
	return daysFrom(first, days);
}

/** `count` days from `first`, in order. */
export function daysFrom(first: string, count: number): string[] {
	const length = Math.max(0, Math.round(count));
	return Array.from({ length }, (_unused, index) => addDays(first, index));
}

/** The index, inside the drawn window, of the day at its left edge. The drawn days
 *  and this offset always move by the same whole days, which is why re-centring
 *  never moves anything on screen: the day that was at the left edge still is, and
 *  only the buffer behind it changed. It rests at the window's buffer. */
export function restShift(visibleDays: number): number {
	return panBuffer(visibleDays);
}

/** Keep the left edge inside the drawn window: the buffer either side is why a pan
 *  may start a day or two before — or after — the visible span. */
export function clampShift(shift: number, buffer: number): number {
	if (!Number.isFinite(shift) || !Number.isFinite(buffer)) return Math.max(0, buffer);
	const room = Math.max(0, Math.round(buffer));
	return Math.min(2 * room, Math.max(0, shift));
}

/** Where a pan or a day-width pinch leaves the drawn window: `days` further on,
 *  drawn from its own buffer again. */
export function recentre(first: string, days: number, visibleDays: number): { first: string; shift: number } {
	const moved = Number.isFinite(days) ? Math.round(days) : 0;
	return { first: addDays(first, moved), shift: restShift(visibleDays) };
}

/** How far a finger must travel before the gesture's axis is decided (px). */
export const AXIS_LOCK_PX = 8;

/** A two-finger pinch waits a little longer than a drag before it says which way it
 *  is going: its fingers are diagonal by nature. */
export const PINCH_LOCK_PX = 12;

/** A flick at least this fast carries on for a day of its own (px per second). */
export const FLICK_SPEED = 320;

/** How far past the finger a flick is carried, in seconds of its own travel. */
const FLICK_CARRY = 0.15;

/** What a gesture turned out to be: the hours scroll, or the days pan. */
export type PanAxis = "hours" | "days";

/** Which axis a drag is on once it has gone far enough: `null` while it is still too
 *  short to say. Sideways (`dx`) is the days, up-and-down (`dy`) the hours. */
export function lockAxis(dx: number, dy: number, threshold = AXIS_LOCK_PX): PanAxis | null {
	if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
	if (Math.hypot(dx, dy) < Math.max(0, threshold)) return null;
	return Math.abs(dx) > Math.abs(dy) ? "days" : "hours";
}

/** Which measure a two-finger pinch is changing: the fingers' height (`"hours"`, the
 *  grid's own zoom) or their spread (`"days"`, the width of a day). `dWidth` and
 *  `dHeight` are how much each has grown since the pinch began. */
export function pinchAxis(dWidth: number, dHeight: number, threshold = PINCH_LOCK_PX): PanAxis | null {
	return lockAxis(dWidth, dHeight, threshold);
}

/** Where the days sit while a pinch changes the width of one: the day under
 *  `anchorX` keeps its place, and the release settles on a whole day. `shift` is the
 *  index of the day at the window's left edge, `from` and `to` the days across it
 *  before and after, and `trackWidth` the px it has to draw them in. */
export function shiftAtDayWidth(
	shift: number,
	from: number,
	to: number,
	trackWidth: number,
	anchorX: number,
): number {
	if (!Number.isFinite(shift)) return 0;
	if (!Number.isFinite(trackWidth) || trackWidth <= 0) return shift;
	if (!Number.isFinite(from) || !Number.isFinite(to) || from <= 0 || to <= 0) return shift;
	if (!Number.isFinite(anchorX)) return shift;
	return shift + (anchorX * (from - to)) / trackWidth;
}

/** The whole days a released pan settles on. `dxPx` and `velocity` are the finger's
 *  own, positive towards the earlier days; the answer is in days, positive towards
 *  the later ones. A flick carries on at least one day, however short it was, and a
 *  drag never settles further than the window's buffer holds. */
export function settleDays(dxPx: number, dayWidth: number, velocity: number, maxDays: number): number {
	if (!Number.isFinite(dayWidth) || dayWidth <= 0) return 0;
	const dragged = Number.isFinite(dxPx) ? -dxPx / dayWidth : 0;
	const carried = Number.isFinite(velocity) ? (-velocity / dayWidth) * FLICK_CARRY : 0;
	let target = Math.round(dragged + carried);
	if (Number.isFinite(velocity) && Math.abs(velocity) >= FLICK_SPEED) {
		target = velocity < 0 ? Math.max(1, target) : Math.min(-1, target);
	}
	const limit = Math.max(1, Math.round(Math.abs(maxDays)));
	const settled = Math.min(limit, Math.max(-limit, target));
	// `-0` is not a day this went by.
	return settled === 0 ? 0 : settled;
}
