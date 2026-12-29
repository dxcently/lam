/** The panel's one focus date, and where `‹ ›` takes it in each mode. */

import { addDays, addMonths, daysInMonth, monthGrid, pad2, startOfWeek } from "./dates";
import { VIEW_MODES, type ViewMode } from "./types";

/** The day of the month a `YYYY-MM-DD` names, clamped to what `ym` has. */
function withDayOfMonth(ym: string, dayOfMonth: number): string {
	return `${ym}-${pad2(Math.min(dayOfMonth, daysInMonth(ym)))}`;
}

/** The day's own day-of-month. */
function dayOfMonth(day: string): number {
	return Number(day.slice(8, 10));
}

/** A stored view mode as one this version draws, or `null` for anything else. The
 *  0.6.49 `"3day"` is Week, which a narrow pane now opens at three days. */
export function readViewMode(raw: unknown): ViewMode | null {
	if (raw === "3day") return "week";
	return typeof raw === "string" && (VIEW_MODES as readonly string[]).includes(raw)
		? (raw as ViewMode)
		: null;
}

export function weekDays(day: string, weekStart: number): string[] {
	const start = startOfWeek(day, weekStart);
	return Array.from({ length: 7 }, (_unused, index) => addDays(start, index));
}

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

export function dayNumberClass(isToday: boolean, isFocus: boolean): "is-focus" | "is-today" | "" {
	if (isFocus) return "is-focus";
	if (isToday) return "is-today";
	return "";
}
