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
export interface DayMarkPlan {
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

export const MARKERS_SQUARES_CLASS = "lam-markers-squares";

/** True when the "Marker style" setting draws marks as squares rather than dots. */
export function squareMarkers(style: MarkerStyle | undefined): boolean {
	return style === "squares";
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

export function dayMarkPlan(eventCount: number, taskCount: number, slots: number = MARK_SLOTS): DayMarkPlan {
	const events = Math.max(0, Math.trunc(eventCount));
	const tasks = Math.max(0, Math.trunc(taskCount));
	if (events + tasks <= slots) return { events, tasks, more: false };
	const drawn = Math.max(0, slots - 1);
	const eventMarks = Math.min(events, drawn);
	return { events: eventMarks, tasks: Math.min(tasks, drawn - eventMarks), more: true };
}
