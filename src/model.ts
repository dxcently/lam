/**
 * Turning raw events and task lines into the per-day buckets the views draw.
 *
 * Pure: no DOM, no Obsidian, so the placement rules are directly testable.
 */

import { addDays, dayOf, formatTime, minutesOfDay } from "./dates";
import { hasDeadlineWarning } from "./agenda";
import { expandOccurrences } from "./recur";
import { isDone } from "./tasks";
import type { CalendarEvent, TaskInstance, VaultTask } from "./types";

/** Longest span a single event is indexed across, so a bad end can't loop. */
const MAX_SPAN_DAYS = 90;

/** Events indexed by local calendar day. */
export class EventIndex {
	private readonly byDay = new Map<string, CalendarEvent[]>();

	constructor(events: CalendarEvent[]) {
		for (const event of events) {
			const startDay = dayOf(event.start);
			let endDay = event.allDay ? event.end : dayOf(event.end);
			// A timed event ending exactly at midnight does not occupy the next day.
			if (!event.allDay && formatTime(event.end) === "00:00" && endDay > startDay) {
				endDay = addDays(endDay, -1);
			}
			if (endDay < startDay) endDay = startDay;
			let day = startDay;
			for (let i = 0; day <= endDay && i < MAX_SPAN_DAYS; i++) {
				const bucket = this.byDay.get(day);
				if (bucket) bucket.push(event);
				else this.byDay.set(day, [event]);
				day = addDays(day, 1);
			}
		}
		for (const bucket of this.byDay.values()) {
			bucket.sort((a, b) => {
				if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
				if (a.start !== b.start) return a.start < b.start ? -1 : 1;
				return a.title.localeCompare(b.title);
			});
		}
	}

	on(day: string): CalendarEvent[] {
		return this.byDay.get(day) ?? [];
	}

	/**
	 * Every event in the index, once — an event spanning several days sits in
	 * several buckets, so this de-duplicates by identity. Used by the panel's
	 * one-calendar filter, which rebuilds an index from a subset of these.
	 */
	all(): CalendarEvent[] {
		const seen = new Set<CalendarEvent>();
		for (const bucket of this.byDay.values()) for (const event of bucket) seen.add(event);
		return [...seen];
	}

	get size(): number {
		let total = 0;
		for (const bucket of this.byDay.values()) total += bucket.length;
		return total;
	}
}

export interface TaskIndexOptions {
	showDone: boolean;
	overdueOnToday: boolean;
	/** The day treated as "today" — injected so tests can pin it. */
	today: string;
	horizonFrom: string;
	horizonTo: string;
	/**
	 * Days before its 📅 due date an unscheduled task is also drawn under today
	 * (the deadline warning). `0` or absent turns it off.
	 */
	warningDays?: number;
}

/**
 * Tasks (plus their projected 🔁 occurrences) indexed by the day they appear on.
 * Done and cancelled tasks are dropped unless `showDone`; only the real line is
 * ever shown on its own date, projected occurrences are marked `future`.
 *
 * An open task can therefore sit on more than its placement day: pulled onto
 * today when it is overdue (`overdueOnToday`), and onto today when its 📅 due
 * date is inside the deadline-warning window (`deadline`). A task never lands
 * twice on one day, however many of those reasons apply to it.
 */
export function buildTaskIndex(tasks: VaultTask[], options: TaskIndexOptions): Map<string, TaskInstance[]> {
	const index = new Map<string, TaskInstance[]>();
	const within = (day: string): boolean => day >= options.horizonFrom && day <= options.horizonTo;
	const push = (instance: TaskInstance): void => {
		if (!within(instance.date)) return;
		const bucket = index.get(instance.date);
		if (!bucket) {
			index.set(instance.date, [instance]);
			return;
		}
		// One row per task per day: a task that is both overdue and due soon is
		// still one task.
		if (bucket.some((existing) => existing.task === instance.task)) return;
		bucket.push(instance);
	};

	const warningDays = options.warningDays ?? 0;

	for (const task of tasks) {
		const done = isDone(task);
		if (done && !options.showDone) continue;

		push({ date: task.placement, task, future: false, overdue: false });

		if (!done && task.recurrence) {
			const days = expandOccurrences(
				task.recurrence,
				task.placement,
				options.horizonTo,
				400,
				options.horizonFrom,
			);
			for (const day of days) {
				push({ date: day, task, future: true, overdue: false });
			}
		}

		if (!done && options.overdueOnToday && task.placement < options.today) {
			push({ date: options.today, task, future: false, overdue: true });
		}

		if (hasDeadlineWarning(task, options.today, warningDays)) {
			push({ date: options.today, task, future: false, overdue: false, deadline: true });
		}
	}

	for (const bucket of index.values()) {
		bucket.sort((a, b) => {
			if (a.task.text !== b.task.text) return a.task.text.localeCompare(b.task.text);
			return a.task.placement < b.task.placement ? -1 : a.task.placement > b.task.placement ? 1 : 0;
		});
	}

	return index;
}

/** One day's slice of the calendar, in draw order. */
export interface DaySlice {
	day: string;
	allDay: CalendarEvent[];
	timed: CalendarEvent[];
	tasks: TaskInstance[];
}

export function daySlice(day: string, events: EventIndex, tasks: Map<string, TaskInstance[]>): DaySlice {
	const bucket = events.on(day);
	return {
		day,
		allDay: bucket.filter((event) => event.allDay),
		timed: bucket.filter((event) => !event.allDay),
		tasks: tasks.get(day) ?? [],
	};
}

/** True when a day holds at least one event or task. */
export function hasItems(day: string, events: EventIndex, tasks: Map<string, TaskInstance[]>): boolean {
	const slice = daySlice(day, events, tasks);
	return slice.allDay.length + slice.timed.length + slice.tasks.length > 0;
}

/** How far ahead `upcomingDays` looks before giving up on filling the list. */
export const UPCOMING_SPAN_DAYS = 90;

/** The Upcoming range setting (0.6.9): days ahead, and the bounds it is held to. */
export const UPCOMING_RANGE_DEFAULT = 14;
export const UPCOMING_RANGE_MIN = 1;
export const UPCOMING_RANGE_MAX = 90;

/**
 * The sidebar's Upcoming range as stored: whole days, clamped to 1–90, and the
 * default when the value is missing or not a number. Pure, so a hand-edited
 * data.json cannot make the list scan for a century or for nothing.
 */
export function clampUpcomingRange(raw: unknown): number {
	const value = Number(raw);
	if (raw === undefined || raw === null || !Number.isFinite(value)) return UPCOMING_RANGE_DEFAULT;
	return Math.min(UPCOMING_RANGE_MAX, Math.max(UPCOMING_RANGE_MIN, Math.round(value)));
}

/**
 * The next `limit` days after `day` that hold something, scanning at most
 * `span` days ahead. Pure so the sidebar's Upcoming list is directly testable:
 * an empty stretch is skipped rather than shown as blank rows.
 *
 * `keep` is the header filter's own question (0.6.16): a day it rejects holds
 * nothing the LIST would draw — a done event while "Done" is off, a day outside
 * the "When" window — so it is skipped exactly like an empty one. Without it the
 * day index alone decides.
 */
export function upcomingDays(
	day: string,
	limit: number,
	events: EventIndex,
	tasks: Map<string, TaskInstance[]>,
	span: number = UPCOMING_SPAN_DAYS,
	keep?: (day: string) => boolean,
): string[] {
	const out: string[] = [];
	for (let i = 1; i <= span && out.length < limit; i++) {
		const candidate = addDays(day, i);
		if (keep ? !keep(candidate) : !hasItems(candidate, events, tasks)) continue;
		out.push(candidate);
	}
	return out;
}

/** Minutes since midnight for a timed event's start on a given day. */
export function segmentStart(event: CalendarEvent, day: string): number {
	if (event.allDay) return 0;
	return dayOf(event.start) === day ? minutesOfDay(event.start) : 0;
}

/** The fewest minutes a timed block is drawn at, so its title has room. */
export const MIN_BLOCK_MINUTES = 15;

/**
 * How many minutes tall a block for an event with NO END of its own is drawn: it
 * is a point in time, so nothing is invented in its text and the block simply
 * gets a sensible height (0.6.12). Its placement in the grid is still its start.
 */
export const POINT_BLOCK_MINUTES = 30;

/**
 * True when a timed event has no end of its own — a `DTSTART` with no `DTEND`
 * and no `DURATION`, which `ics.ts` reads as zero-length (0.6.12). It is a point
 * in time: its row, cell and block say `16:00`, never `16:00–16:01`.
 */
export function isPointInTime(event: { allDay: boolean; start: string; end: string }): boolean {
	return !event.allDay && event.start !== "" && event.start === event.end;
}

/**
 * A timed event's time as a row, a month cell, a block's second line and the
 * details modal all say it: `16:00–17:00` for an event with an end, `16:00` for
 * one without, `all day` for an all-day event, `""` when there is no time to
 * read. `separator` is the space (or none) each surface prefers around the dash.
 */
export function eventTimeRange(
	event: { allDay: boolean; start: string; end: string },
	separator = "–",
): string {
	if (event.allDay) return "all day";
	const start = formatTime(event.start);
	if (start === "") return "";
	const end = formatTime(event.end);
	if (end === "" || isPointInTime(event)) return start;
	return `${start}${separator}${end}`;
}

/** Minutes since midnight for a timed event's end on a given day. */
export function segmentEnd(event: CalendarEvent, day: string): number {
	if (event.allDay) return 24 * 60;
	const start = segmentStart(event, day);
	// A point in time gets a block of its own, never a whole day: the midnight
	// rule below would otherwise stretch a 00:00 event to 24 hours.
	if (isPointInTime(event)) return Math.min(24 * 60, start + POINT_BLOCK_MINUTES);
	const lastDay = dayOf(event.end) === day;
	const end = lastDay ? minutesOfDay(event.end) : 24 * 60;
	if (end === 0 && lastDay) return 24 * 60;
	return Math.max(start + MIN_BLOCK_MINUTES, end);
}

export interface PlacedSegment {
	event: CalendarEvent;
	start: number;
	end: number;
	/** Column index and column count within the overlapping cluster. */
	column: number;
	columns: number;
	/**
	 * Which overlapping cluster this event belongs to, counted from 0 down the
	 * day. Events sharing it overlap (transitively) each other and nobody else —
	 * what a narrow column needs to summarise a cluster as `+N`.
	 */
	cluster: number;
	continuesBefore: boolean;
	continuesAfter: boolean;
}

/**
 * Lay out one day's timed events so overlapping ones sit side by side.
 * Events are clustered by transitive overlap; each cluster shares a column
 * count and an index, and every event takes the first column that is free at
 * its start.
 */
export function layoutDay(events: CalendarEvent[], day: string): PlacedSegment[] {
	const segments = events
		.map((event) => {
			const start = segmentStart(event, day);
			return {
				event,
				start,
				end: segmentEnd(event, day),
				column: 0,
				columns: 1,
				cluster: 0,
				continuesBefore: !event.allDay && dayOf(event.start) < day,
				continuesAfter: !event.allDay && dayOf(event.end) > day,
			};
		})
		.sort((a, b) => a.start - b.start || b.end - a.end);

	const placed: PlacedSegment[] = [];
	let cluster: PlacedSegment[] = [];
	let clusterEnd = -1;
	let clusterId = -1;

	const flush = (): void => {
		clusterId++;
		const columns = cluster.reduce((max, item) => Math.max(max, item.column + 1), 1);
		for (const item of cluster) {
			item.columns = columns;
			item.cluster = clusterId;
		}
		cluster = [];
		clusterEnd = -1;
	};

	for (const segment of segments) {
		if (cluster.length > 0 && segment.start >= clusterEnd) flush();
		const used = new Set(cluster.map((item) => item.column));
		let column = 0;
		while (used.has(column)) column++;
		segment.column = column;
		cluster.push(segment);
		clusterEnd = Math.max(clusterEnd, segment.end);
		placed.push(segment);
	}
	if (cluster.length > 0) flush();

	return placed;
}
