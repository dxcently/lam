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
 * A THIRD question about the focus date belongs here too, since 0.6.19: the
 * class a Week/Day column header's day number wears — `dayNumberClass`. It is
 * the one place the panel's "viewed day" and the real "today" meet, and it is
 * the only thing styles.css reads to tell them apart.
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

/**
 * The class a Week/Day column header wears on its day number (0.6.19), from the
 * two facts a header cell has: `isToday` and `isFocus`.
 *
 * There are two different days in play and they are not the same day:
 *
 *   - `"is-focus"` — the VIEWED day, the panel's focus date: the theme's accent
 *     (`--text-accent`), and nothing else. No underline, no box, no fill.
 *   - `"is-today"` — the real current date while ANOTHER day is being viewed: the
 *     darker shade of the same accent, `--lam-today` (the value the word "Today"
 *     already uses), so the eye can still find today without it competing with
 *     the day it is actually looking at.
 *   - `""` — every other day: no class, and `--text-normal`.
 *
 * Today that is ALSO the viewed day is `"is-focus"`, never `"is-today"`: the
 * viewed day wins, so one day (and Day view, which always shows the focus date)
 * looks the same whether or not it happens to be today. Because the class is
 * returned literally, a class-name sweep of styles.css still finds the two rules
 * this drives.
 */
export function dayNumberClass(isToday: boolean, isFocus: boolean): "is-focus" | "is-today" | "" {
	if (isFocus) return "is-focus";
	if (isToday) return "is-today";
	return "";
}
