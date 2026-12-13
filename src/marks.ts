/** How many marks a day cell draws, and what a crowded day does instead. */

import type { MarkerStyle } from "./types";

export const MARK_SLOTS = 6;

export const SMALL_MARK_SLOTS = 3;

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

export function dayMarkPlan(eventCount: number, taskCount: number, cap: number = MARK_SLOTS): DayMarkPlan {
	const events = Math.max(0, Math.trunc(eventCount));
	const tasks = Math.max(0, Math.trunc(taskCount));
	const slots = Math.max(1, Math.trunc(cap) || MARK_SLOTS);
	if (events + tasks <= slots) return { events, tasks, more: false };
	const drawn = slots - 1;
	const eventMarks = Math.min(events, drawn);
	return { events: eventMarks, tasks: Math.min(tasks, drawn - eventMarks), more: true };
}
