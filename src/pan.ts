/** The one narrow day grid: how many days it holds, and where they start.

 *  Day, 3 days and Week are the same grid at three zooms, so the zoom itself — a
 *  whole number of days across a pane — is what the view keeps, and the three tabs
 *  are presets for it. Everything here is arithmetic, with no DOM. */

import { addDays } from "./dates";
import type { ViewMode } from "./types";

/** The fewest and the most days one narrow pane holds across. */
export const VISIBLE_DAYS_MIN = 1;
export const VISIBLE_DAYS_MAX = 7;

/** What a pane that has never been zoomed shows: the whole week. */
export const VISIBLE_DAYS_DEFAULT = 7;

/** The days each preset tab stands for. */
const PRESET_DAYS: Readonly<Partial<Record<ViewMode, number>>> = { day: 1, "3day": 3, week: 7 };

/** The zoom a preset tab sets, or `null` for a mode that is not this grid. */
export function presetDays(mode: ViewMode): number | null {
	return PRESET_DAYS[mode] ?? null;
}

/** Which tab is active for a zoom: the presets are 1, 3 and 7 days, so anything
 *  between them highlights the nearest one below (`2` is Day, `6` is 3 days). */
export function presetFor(days: number): ViewMode {
	const span = clampDaySpan(days);
	if (span >= 7) return "week";
	if (span >= 3) return "3day";
	return "day";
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

/** Where a pan or a day-width pinch leaves the window: `days` further on, drawn
 *  from its buffer again. Both the days and the offset move by the same whole
 *  days, which is why nothing on screen moves — the day that was at the left
 *  edge is still at it, and only the buffer behind it changed. */
export function recentre(first: string, days: number): { first: string; pan: number } {
	const moved = Number.isFinite(days) ? Math.round(days) : 0;
	return { first: addDays(first, moved), pan: 0 };
}
