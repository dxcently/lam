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

/** What a cell's marks come to once the room it really has is measured. */
export interface FittedMarks {
	/** How many of the widths to draw, from the front; the rest did not fit. */
	count: number;
	/** True when a trailing `+` stands in for what was left out. */
	more: boolean;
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
 *  of `rowWidth`, keeping one slot for a trailing `+` when any had to be dropped:
 *  every one of them when they all fit, and then no `+`. */
export function fitMarks(
	widths: readonly number[],
	rowWidth: number,
	rows: number,
	gap: number,
	moreWidth: number,
): FittedMarks {
	const allowed = Math.max(1, Math.trunc(rows) || 1);
	if (markRows(widths, rowWidth, gap) <= allowed) return { count: widths.length, more: false };
	for (let count = widths.length - 1; count > 0; count--) {
		if (markRows([...widths.slice(0, count), moreWidth], rowWidth, gap) <= allowed) return { count, more: true };
	}
	return { count: 0, more: true };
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
