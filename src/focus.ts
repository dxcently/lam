/**
 * The full panel's ONE focus date, and the two pure questions every mode asks
 * about it: which days are on screen, and where `‹ ›` takes it.
 *
 * Until 0.6.5 each mode carried its own idea of "the day being looked at" — and
 * Month's day selection was not it — so switching views fell back to today. The
 * panel now holds one `YYYY-MM-DD` (the day last selected or navigated to)
 * across Year / Month / Week / Day / Agenda:
 *
 *   - Month is the month CONTAINING the focus date, with that day marked;
 *   - Week is the week containing it; Day is that day itself;
 *   - Agenda starts at it and runs 30 days;
 *   - Year is its year, with the day marked selected.
 *
 * `‹ ›` step the focus by the view's unit — a year, a month, a week, a day (and
 * 30 days in Agenda) — keeping the day of the month where the calendar allows
 * it, and clamping to the last day of a shorter month (31 Jan → 28 Feb). Only
 * the Today button returns to today.
 *
 * Pure: no DOM and no Obsidian, so `focus.test.ts` pins the arithmetic.
 */

import { addDays, addMonths, daysInMonth, monthGrid, pad2, startOfWeek } from "./dates";
import type { ViewMode } from "./types";

/** The day of the month a `YYYY-MM-DD` names, clamped to what `ym` has. */
function withDayOfMonth(ym: string, dayOfMonth: number): string {
	return `${ym}-${pad2(Math.min(dayOfMonth, daysInMonth(ym)))}`;
}

/** The day's own day-of-month. */
function dayOfMonth(day: string): number {
	return Number(day.slice(8, 10));
}

/**
 * The seven days of the week containing `day`, in display order. `weekStart` is
 * the week's first day (0 = Sunday … 6 = Saturday) — the 0.6.14 setting every
 * week-shaped surface follows.
 */
export function weekDays(day: string, weekStart: number): string[] {
	const start = startOfWeek(day, weekStart);
	return Array.from({ length: 7 }, (_unused, index) => addDays(start, index));
}

/**
 * Where `‹ ›` takes the focus date: one unit either way, in the mode on screen.
 * Agenda has no unit of its own, so it steps the 30-day window it shows.
 */
export function stepFocus(focus: string, mode: ViewMode, delta: number): string {
	switch (mode) {
		case "year":
			return withDayOfMonth(`${Number(focus.slice(0, 4)) + delta}-${focus.slice(5, 7)}`, dayOfMonth(focus));
		case "month":
			return withDayOfMonth(addMonths(focus.slice(0, 7), delta), dayOfMonth(focus));
		case "week":
			return addDays(focus, 7 * delta);
		case "day":
			return addDays(focus, delta);
		case "agenda":
			return addDays(focus, 30 * delta);
	}
}

/**
 * The days a mode draws around the focus date — what the view puts on screen,
 * and what a CalDAV server is asked to cover.
 */
export function focusRange(
	mode: ViewMode,
	focus: string,
	weekStart: number,
): { from: string; to: string } {
	switch (mode) {
		case "year": {
			const year = focus.slice(0, 4);
			return { from: `${year}-01-01`, to: `${year}-12-31` };
		}
		case "month": {
			const days = monthGrid(focus.slice(0, 7), weekStart);
			return { from: days[0], to: days[days.length - 1] };
		}
		case "week": {
			const days = weekDays(focus, weekStart);
			return { from: days[0], to: days[days.length - 1] };
		}
		case "day":
			return { from: focus, to: focus };
		case "agenda":
			return { from: focus, to: addDays(focus, 29) };
	}
}
