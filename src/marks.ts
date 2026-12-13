/**
 * How many marks a day cell draws, and what a crowded day does instead (0.6.15).
 *
 * A day's marks are the little shapes under its number: 5px round DOTS for events
 * (filled, in the calendar's colour) and 5px RINGS for tasks (an outline in the
 * Tasks calendar's colour). The marks are drawn by `view.ts`'s
 * `renderDayMarks` and by the Year grid's own mini-cells (`panel.ts`), and every
 * one of them asks this module what to draw.
 *
 * Since 0.6.19 the rules that decide what a mark LOOKS like live here too, so the
 * event popup can ask the same question the grids ask instead of re-deriving it:
 * `squareMarkers` (one class, `MARKERS_SQUARES_CLASS`, on whichever element wraps
 * the marks — a view root, or the popup's own shell) and `markerColor` (the
 * calendar colour a mark is filled with, or "" when the calendar has none, in
 * which case the CSS falls back to `--text-muted` — the month cell's dot and the
 * popup's marker fall back the same way).
 *
 * Two surfaces have room for ONE row of six marks — the sidebar's mini-month and
 * the NARROW Month grid, whose cells are roughly square — so they show up to
 * `MARK_SLOTS` of them, in a single row under the day number. The Year grid's
 * twelve mini-months (and the narrow Week strip) keep the three they had in
 * 0.6.13: `SMALL_MARK_SLOTS`.
 *
 * A day with more items than slots does not grow a second row — the cell would
 * change height and the grid's rows would stop lining up. It draws the first
 * `slots - 1` marks and a small, faint `+` in the last slot instead: five marks
 * and a `+` in a compact cell. (The Year view keeps the plain three-mark cap it
 * has had since 0.6.13 — twelve mini-months in one pane have no room for a `+`,
 * and its cells never change height — so it truncates at `SMALL_MARK_SLOTS`.)
 *
 * Events come first, in the order the caller hands them over (all-day first, then
 * timed, each calendar's events together as the day index lists them), then the
 * task rings — so the events of a day are never hidden behind its tasks.
 *
 * Pure: no DOM, no Obsidian, so the rule is directly testable.
 */

import type { MarkerStyle } from "./types";

/**
 * The marks a compact cell has room for, as one row of six 5px marks: the
 * sidebar's mini-month and the narrow Month grid (0.6.15).
 */
export const MARK_SLOTS = 6;

/**
 * The marks a small grid cell keeps: the Year view's mini-months and the narrow
 * Week strip, unchanged since 0.6.13.
 */
export const SMALL_MARK_SLOTS = 3;

/** One mark's own size, in px — the same for a dot and for a ring. */
export const MARK_SIZE = 5;

/** The space between two marks, in px. */
export const MARK_GAP = 2;

/**
 * The space two marks keep when the cell cannot hold the full row, in px. A
 * compact cell a few pixels too narrow for `MARK_SLOTS` at `MARK_GAP` still reads
 * as one row of marks; the marks themselves never shrink.
 */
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

/**
 * The width a full row of marks needs, in px: each mark plus the gap beside it.
 *
 * It is what the compact cell is compared against — the row is one row of
 * `slots` marks with `gap` between, so 40px for six marks at 2px, and 35px for
 * the same six at `MARK_GAP_TIGHT`. styles.css uses the same two numbers: a cell
 * narrower than 40px inside gets the tight gap (see `.lam-dots`).
 */
export function markRowWidth(slots: number = MARK_SLOTS, gap: number = MARK_GAP): number {
	return slots * MARK_SIZE + Math.max(0, slots - 1) * gap;
}

/**
 * The class that squares every mark inside one element (0.6.14), and since
 * 0.6.19 the single name for it: a view root wears it, and so does the event
 * popup's shell, because the popup is drawn outside any `.lam-root`.
 */
export const MARKERS_SQUARES_CLASS = "lam-markers-squares";

/** True when the "Marker style" setting draws marks as squares rather than dots. */
export function squareMarkers(style: MarkerStyle | undefined): boolean {
	return style === "squares";
}

/**
 * The colour a mark is filled with, from the colour its calendar resolved to.
 *
 * `""` means "the calendar has none": the caller leaves the CSS variable unset
 * and the mark falls back to `--text-muted`, exactly as a month cell's dot does.
 * A colour that arrived as the STRING "undefined"/"null"/"none"/"transparent" is
 * treated the same way — a stored setting can hold one of those, and painting a
 * mark in "none" is how a mark goes missing rather than greys out.
 */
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

/**
 * What one day draws, from how many events and tasks it holds.
 *
 * Under the cap everything is drawn. Over it, the LAST slot becomes the `+`, so
 * `slots - 1` marks are drawn — as many events as there are room for, then the
 * tasks. A day always shows at least one mark-or-`+` per item it hides nothing
 * of… in other words, `more` is only ever true when the day really holds more
 * items than the cell drew.
 */
export function dayMarkPlan(eventCount: number, taskCount: number, slots: number = MARK_SLOTS): DayMarkPlan {
	const events = Math.max(0, Math.trunc(eventCount));
	const tasks = Math.max(0, Math.trunc(taskCount));
	if (events + tasks <= slots) return { events, tasks, more: false };
	const drawn = Math.max(0, slots - 1);
	const eventMarks = Math.min(events, drawn);
	return { events: eventMarks, tasks: Math.min(tasks, drawn - eventMarks), more: true };
}
