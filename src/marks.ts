/** How many marks a day cell draws, and what a crowded day does instead. */

import type { MarkerStyle } from "./types";

export const MARK_SLOTS = 6;

export const SMALL_MARK_SLOTS = 3;

/** The "Markers per day" setting: its default and the range it allows. */
export const MARKERS_PER_DAY_DEFAULT = MARK_SLOTS;

export const MARKERS_PER_DAY_MIN = 3;

export const MARKERS_PER_DAY_MAX = 10;

/** One mark's own size, in px — the same for a dot and for a ring. */
export const MARK_SIZE = 5;

/** The space between two marks, in px. */
export const MARK_GAP = 2;

export const MARK_GAP_TIGHT = 1;

/** The space between a day's last mark row and its corner count's line, in px. */
export const MARK_COUNT_GAP = 1;

/** The count's own font size in px when nothing says otherwise — the sidebar's
 *  size; a panel cell says 11 (`--lam-count-size` in `styles.css`). */
export const MARK_COUNT_SIZE = 9;

/** The count's size in a phone panel's month cell (`--lam-count-size` there). */
export const PANEL_COUNT_SIZE = 11;

/** A month cell's emoji: an 11px glyph in a box with 1px above and below, so a row
 *  of them is 13px tall (`.lam-icon-mark` in `styles.css`). */
export const MARK_ICON_SIZE = 11;

export const MARK_ICON_ROW = MARK_ICON_SIZE + 2;

/** A phone panel's month row, in px — the narrow grid's `--lam-cell-h`. It holds a
 *  day number and two emoji rows with the corner count's own line under them:
 *  3+3 of padding, an 18px head, its 2px gap, two 13px rows and the 2px between
 *  them, the count's 12px line, the 1px hairline, and 5px of spare for a taller font. */
export const PANEL_CELL_HEIGHT =
	3 + 3 + 18 + 2 + (MARK_ICON_ROW * 2 + MARK_GAP) + (PANEL_COUNT_SIZE + MARK_COUNT_GAP) + 1 + 5;

/** What a cell should draw for one day. */
interface DayMarkPlan {
	/** How many event dots to draw, events first. */
	events: number;
	/** How many task rings to draw, after the events. */
	tasks: number;
	/** True when the day holds more: the last slot is a faint `+`, not a mark. */
	more: boolean;
}

export function markRowWidth(slots: number = MARK_SLOTS, gap: number = MARK_GAP): number {
	return slots * MARK_SIZE + Math.max(0, slots - 1) * gap;
}

export const MARKERS_DOTS_CLASS = "lam-markers-dots";

export const MARKERS_SQUARES_CLASS = "lam-markers-squares";

export const MARKERS_SQUIRCLES_CLASS = "lam-markers-squircles";

/** Every class the "Marker style" setting can put on a view's root. */
export const MARKER_STYLE_CLASSES: readonly string[] = [
	MARKERS_DOTS_CLASS,
	MARKERS_SQUARES_CLASS,
	MARKERS_SQUIRCLES_CLASS,
];

/** The one root class a view (or a popup's title line) wears for the setting. */
export function markerStyleClass(style: MarkerStyle | undefined): string {
	if (style === "squares") return MARKERS_SQUARES_CLASS;
	if (style === "squircles") return MARKERS_SQUIRCLES_CLASS;
	return MARKERS_DOTS_CLASS;
}

/** A stored "Marker style" as a usable one: a value this version does not know
 *  (or one that is missing) is dots. */
export function readMarkerStyle(raw: unknown): MarkerStyle {
	return raw === "squares" || raw === "squircles" ? raw : "dots";
}

/** A stored "Markers per day" as a usable count: a whole number in range, and
 *  the default for anything that is not one. */
export function clampMarkersPerDay(raw: unknown): number {
	const value = typeof raw === "number" ? raw : NaN;
	if (!Number.isFinite(value)) return MARKERS_PER_DAY_DEFAULT;
	const whole = Math.round(value);
	return Math.min(MARKERS_PER_DAY_MAX, Math.max(MARKERS_PER_DAY_MIN, whole));
}

export function markerColor(color: string | null | undefined): string {
	const value = (color ?? "").trim();
	switch (value.toLowerCase()) {
		case "":
		case "none":
		case "transparent":
		case "undefined":
		case "null":
			return "";
		default:
			return value;
	}
}

/** What a day cell's marks may use: the free height under the day number, and
 *  the whole rows of marks that height holds. */
export interface MarksRoom {
	/** The free height in px, below the day number — never negative. */
	free: number;
	/** The whole rows that height holds; at least one, so a cell always draws one. */
	rows: number;
}

/** A day cell's own geometry in px, as a fit pass reads it off the element. */
export interface CellMetrics {
	/** The cell's border box: its top and bottom edges. */
	top: number;
	bottom: number;
	paddingTop: number;
	paddingBottom: number;
	borderBottom: number;
	/** The bottom of the day number (its margin included), or null with no head. */
	headBottom: number | null;
	/** The cell's own gap between its day number and its marks. */
	gap: number;
	rowHeight: number;
	rowGap: number;
}

/** The room a day cell really has for marks: from the bottom of its day number
 *  down to its content box's floor, and the whole rows of that height. */
export function markRoom(metrics: CellMetrics): MarksRoom {
	const headBottom = metrics.headBottom ?? metrics.top + metrics.paddingTop;
	const floor = metrics.bottom - metrics.paddingBottom - metrics.borderBottom;
	const free = Math.max(0, floor - headBottom - Math.max(0, metrics.gap));
	return { free, rows: markRowsInHeight(free, metrics.rowHeight, metrics.rowGap) };
}

/** How many of a day's items a cell left out: what the "Markers per day" cap cut
 *  and what the fit could not hold, counted together. */
export function hiddenMarkCount(total: number, drawn: number): number {
	const all = Math.max(0, Math.trunc(total) || 0);
	const seen = Math.max(0, Math.trunc(drawn) || 0);
	return Math.max(0, all - seen);
}

/** A day cell's corner count: `+3`, or "" when the cell left nothing out. */
export function hiddenMarkLabel(hidden: number): string {
	const count = Math.max(0, Math.trunc(hidden) || 0);
	return count === 0 ? "" : `+${count}`;
}

/** The line a day cell's corner count takes below its marks: the count's own
 *  font size and the gap above it. */
export function countLineHeight(size: number): number {
	const own = Number.isFinite(size) ? Math.max(0, size) : 0;
	return own + MARK_COUNT_GAP;
}

/** The width a corner count keeps at the right end of a row it shares: a digit is
 *  about 0.62em of the count's own size (generous for a tabular figure), plus the
 *  gap that keeps it off the last mark. */
export function countWidth(label: string, size: number): number {
	const em = Number.isFinite(size) ? Math.max(0, size) : 0;
	return Math.ceil(Math.max(0, label.length) * em * 0.62) + MARK_COUNT_GAP;
}

/** A day cell's corner count, as a fit reads it: the size its digits are set at,
 *  the longest label it can wear, and how many items the day really holds — what
 *  the cap cut included, since that is what the corner has to say. */
export interface CountFit {
	size: number;
	label: string;
	total: number;
}

/** What a day's marks fit into, and where the count's room came from. */
export interface DayFit {
	/** How many marks to draw, in slot order from the first. */
	drawn: number;
	/** The whole rows those marks take. */
	rows: number;
	/** The height the marks may take, the count's line already taken out of it. */
	free: number;
	/** True when the free height gave up a line to the count. */
	countLine: boolean;
}

/** A day cell's fit, its corner count given the room it needs: a day that fits
 *  whole reserves nothing for it, an overflowing day gives it the bottom line
 *  (one row fewer, if that is what the line costs), and a cell with only one row
 *  keeps that row — the count moves to the row's right end and the marks give up
 *  the width it takes there. */
export function fitDayMarks(
	widths: readonly number[],
	rowWidth: number,
	room: MarksRoom,
	gap: number,
	rowHeight: number,
	rowGap: number,
	count: CountFit,
): DayFit {
	const rows = Math.max(1, Math.trunc(room.rows) || 1);
	const total = Math.max(0, Math.trunc(count.total) || 0);
	const whole = fitMarks(widths, rowWidth, rows, gap);
	if (whole >= total) {
		return { drawn: whole, rows: markRows(widths.slice(0, whole), rowWidth, gap), free: room.free, countLine: false };
	}
	// The day overflows, so the count needs a line — and a cell with room for it
	// under the marks gives it one.
	const free = Math.max(0, room.free - countLineHeight(count.size));
	if (free >= Math.max(1, rowHeight)) {
		const below = Math.max(1, Math.min(rows, markRowsInHeight(free, rowHeight, rowGap)));
		const drawn = fitMarks(widths, rowWidth, below, gap);
		return { drawn, rows: markRows(widths.slice(0, drawn), rowWidth, gap), free, countLine: true };
	}
	// Only one row, and no line under it: keep the row and let the count sit at its
	// right end. The row is centred, so each side gives up half its leftover width
	// and the marks give up twice the count's.
	const share = countWidth(count.label, count.size);
	const usable = Math.max(0, rowWidth - 2 * share);
	let drawn = fitMarks(widths, usable, 1, gap);
	// A mark the count's corner cannot be kept clear off is dropped, even the last
	// one: the count says what is missing, and a mark under it is a mark lost.
	const used = widths.slice(0, drawn).reduce((sum, width) => sum + width, 0) + Math.max(0, drawn - 1) * Math.max(0, gap);
	if (used > usable) drawn = 0;
	return { drawn, rows: markRows(widths.slice(0, drawn), rowWidth, gap), free: room.free, countLine: false };
}

/** The rows `widths` wrap into inside `rowWidth`, a `gap` between neighbours. */
export function markRows(widths: readonly number[], rowWidth: number, gap: number): number {
	const space = Math.max(0, gap);
	let rows = 0;
	let used = 0;
	for (const width of widths) {
		if (used > 0 && used + space + width <= rowWidth) {
			used += space + width;
			continue;
		}
		rows += 1;
		used = width;
	}
	return rows;
}

/** The rows a free height really holds: whole rows only, so a row cut in half by
 *  the cell's edge is never counted, and never fewer than the one a cell has room for. */
export function markRowsInHeight(free: number, rowHeight: number, rowGap: number): number {
	const row = Math.max(1, Number.isFinite(rowHeight) ? rowHeight : 1);
	const gap = Math.max(0, Number.isFinite(rowGap) ? rowGap : 0);
	const rows = Math.floor((free + gap) / (row + gap));
	return Number.isFinite(rows) ? Math.max(1, rows) : 1;
}

/** How many of `widths` — dots and emoji, each its own width — fit in `rows` rows
 *  of `rowWidth`, a `gap` between neighbours: all of them when they all fit, and
 *  never a mark the rows cannot hold whole. */
export function fitMarks(widths: readonly number[], rowWidth: number, rows: number, gap: number): number {
	const allowed = Math.max(1, Math.trunc(rows) || 1);
	if (markRows(widths, rowWidth, gap) <= allowed) return widths.length;
	for (let count = widths.length - 1; count > 0; count--) {
		if (markRows(widths.slice(0, count), rowWidth, gap) <= allowed) return count;
	}
	return 0;
}

export function dayMarkPlan(eventCount: number, taskCount: number, cap: number = MARK_SLOTS): DayMarkPlan {
	const events = Math.max(0, Math.trunc(eventCount));
	const tasks = Math.max(0, Math.trunc(taskCount));
	const slots = Math.max(1, Math.trunc(cap) || MARK_SLOTS);
	if (events + tasks <= slots) return { events, tasks, more: false };
	const drawn = slots - 1;
	const eventMarks = Math.min(events, drawn);
	return { events: eventMarks, tasks: Math.min(tasks, drawn - eventMarks), more: true };
}
