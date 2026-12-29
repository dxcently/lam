/** Raw events and task lines into the per-day buckets the views draw. */

import { addDays, dayOf, diffDays, formatTime, isValidYmd, minutesOfDay, parseLocalDateTime } from "./dates";
import { cascadeLayout, type CascadeOptions, type PlacedSpan, type Span } from "./blocks";
import { expandOccurrences } from "./recur";
import { copyKey, finishedCopyKeys, referenceDate } from "./taskCopies";
import { isDone, taskEndDay } from "./tasks";
import type { CalendarEvent, TaskInstance, TaskTime, VaultTask } from "./types";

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

interface TaskIndexOptions {
	showDone: boolean;
	overdueOnToday: boolean;
	/** The day treated as "today" — injected so tests can pin it. */
	today: string;
	horizonFrom: string;
	horizonTo: string;
}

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

	// Every day the notes already hold as their own non-repeating line: a repeating
	// task's projected occurrence for that day is not drawn twice.
	const held = finishedCopyKeys(tasks);

	for (const task of tasks) {
		const done = isDone(task);
		if (done && !options.showDone) continue;
		const repeats = Boolean(task.recurrence);
		const hasCopy = (day: string): boolean => repeats && held.has(copyKey(task.file, task.text, day));

		// A repeating task's day is drawn by its finished copy when the note holds
		// one for that day — that line is the day's task, so nothing is projected.
		if (!hasCopy(task.placement)) push({ date: task.placement, task, future: false, overdue: false });

		// A repeat counts from its reference date — Due, else Scheduled, else Start.
		const anchor = referenceDate(task);
		if (!done && task.recurrence && isValidYmd(anchor)) {
			const days = expandOccurrences(
				task.recurrence,
				anchor,
				options.horizonTo,
				400,
				options.horizonFrom,
			);
			for (const day of days) {
				if (hasCopy(day)) continue;
				push({ date: day, task, future: true, overdue: false });
			}
		}

		// The current occurrence, still open and past, is pulled onto today for the
		// lists only: `carried` tells the grids not to draw it a second time.
		if (!done && options.overdueOnToday && task.placement < options.today) {
			push({ date: options.today, task, future: false, overdue: true, carried: true });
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

/** The same index without the copies pulled onto today: a grid draws a task on
 *  its own date only, while a list still shows it under today. */
export function gridTasks(index: Map<string, TaskInstance[]>): Map<string, TaskInstance[]> {
	const grids = new Map<string, TaskInstance[]>();
	for (const [day, bucket] of index) {
		const own = bucket.filter((instance) => !instance.carried);
		if (own.length > 0) grids.set(day, own);
	}
	return grids;
}

/** A day, in minutes: what a timed event has to last to be a whole-day thing. */
const DAY_MINUTES = 24 * 60;

/** True when a TIMED event lasts 24 hours or more: it belongs in the all-day strip,
 *  on every day it touches, and never as a block in the hours. Exactly 24 hours
 *  counts; an ordinary overnight event stays in the hours on both of its days. */
export function isLongSpan(event: { allDay: boolean; start: string; end: string }): boolean {
	if (event.allDay) return false;
	const start = parseLocalDateTime(event.start);
	const end = parseLocalDateTime(event.end);
	if (!start || !end) return false;
	// Wall-clock minutes, day by day: a clock change never makes 24 hours into 23.
	const span = diffDays(dayOf(event.start), dayOf(event.end)) * DAY_MINUTES
		+ minutesOfDay(event.end)
		- minutesOfDay(event.start);
	return span >= DAY_MINUTES;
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
		// A whole-day timed event is shown in the strip on each day it touches, so the
		// hours hold only the blocks a day really has.
		allDay: bucket.filter((event) => event.allDay || isLongSpan(event)),
		timed: bucket.filter((event) => !event.allDay && !isLongSpan(event)),
		tasks: tasks.get(day) ?? [],
	};
}

/** A task's time as the views write it: `14:00`, `9:30–10:15`, or `due 23:59`. */
export function taskTimeText(time: TaskTime): string {
	const clock = time.end ? `${time.start}–${time.end}` : time.start;
	return time.kind ? `${time.kind} ${clock}` : clock;
}

/** A timed task as the event-shaped item the time grid and the row list place:
 *  its own day, its start, and its end when the text gave one after the start. */
export function taskEvent(instance: TaskInstance, color = ""): CalendarEvent | null {
	const time = instance.task.time;
	if (!time) return null;
	return {
		uid: `lam-task-event:${instance.task.file}:${instance.task.line}:${instance.date}`,
		title: instance.task.text,
		allDay: false,
		start: `${instance.date}T${time.start}`,
		// No end is a point in time, drawn exactly as a no-end event is.
		end: `${taskEndDay(instance.date, time)}T${time.end ?? time.start}`,
		location: "",
		description: "",
		calendarPath: "",
		calendarName: "",
		color,
		source: "vault",
		// The stand-in wears the task's own emoji: a block draws it before the title.
		icon: instance.task.icon,
		task: instance,
	};
}

/** What one of a day's timed rows is: an event, or a task carrying a time. */
export type TimedItem =
	| { kind: "event"; event: CalendarEvent; start: number }
	| { kind: "task"; task: TaskInstance; start: number };

function startOf(item: TimedItem): number {
	return item.start;
}

/** The day's timed rows — its timed events and its timed tasks — in start order.
 *  An untimed task is not one of them: it keeps its place after them. */
export function timedItems(slice: DaySlice, color = ""): TimedItem[] {
	const items: TimedItem[] = slice.timed.map((event) => ({
		kind: "event" as const,
		event,
		start: minutesOfDay(event.start),
	}));
	for (const task of slice.tasks) {
		const event = taskEvent(task, color);
		if (event) items.push({ kind: "task", task, start: minutesOfDay(event.start) });
	}
	return items.sort((a, b) => {
		const byStart = startOf(a) - startOf(b);
		if (byStart !== 0) return byStart;
		const titleOf = (item: TimedItem): string => (item.kind === "event" ? item.event.title : item.task.task.text);
		return titleOf(a).localeCompare(titleOf(b));
	});
}

/** True when a day holds at least one event or task. */
function hasItems(day: string, events: EventIndex, tasks: Map<string, TaskInstance[]>): boolean {
	const slice = daySlice(day, events, tasks);
	return slice.allDay.length + slice.timed.length + slice.tasks.length > 0;
}

/** How far ahead `upcomingDays` looks before giving up on filling the list. */
const UPCOMING_SPAN_DAYS = 90;

export const UPCOMING_RANGE_DEFAULT = 14;
export const UPCOMING_RANGE_MIN = 1;
export const UPCOMING_RANGE_MAX = 90;

export function clampUpcomingRange(raw: unknown): number {
	const value = Number(raw);
	if (raw === undefined || raw === null || !Number.isFinite(value)) return UPCOMING_RANGE_DEFAULT;
	return Math.min(UPCOMING_RANGE_MAX, Math.max(UPCOMING_RANGE_MIN, Math.round(value)));
}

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
function segmentStart(event: CalendarEvent, day: string): number {
	if (event.allDay) return 0;
	return dayOf(event.start) === day ? minutesOfDay(event.start) : 0;
}

/** The fewest minutes a timed block is drawn at, so its title has room. */
export const MIN_BLOCK_MINUTES = 15;

export const POINT_BLOCK_MINUTES = 30;

export function isPointInTime(event: { allDay: boolean; start: string; end: string }): boolean {
	return !event.allDay && event.start !== "" && event.start === event.end;
}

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
function segmentEnd(event: CalendarEvent, day: string): number {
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
	/** Where the cascade puts it: its left edge and width as fractions of the
	 *  column, how deep it is indented, and the order it is drawn in (`blocks.ts`). */
	left: number;
	width: number;
	depth: number;
	z: number;
	/** The minute the first block lying on it starts, or its own end. */
	clear: number;
	/** Which of its start group's side-by-side slots it takes, and how many there
	 *  are; `hidden` when the column had no room for it. */
	slot: number;
	slots: number;
	hidden: boolean;
	group: number;
	cluster: number;
	continuesBefore: boolean;
	continuesAfter: boolean;
}

/** A day's timed blocks, laid out: overlapping ones cascade, later starts on top.
 *  `options.slotLimit` is what a narrow column draws side by side before counting
 *  the rest in a `+N`. */
export function layoutDay(
	events: CalendarEvent[],
	day: string,
	options: CascadeOptions = {},
): PlacedSegment[] {
	const segments = events.map((event) => ({
		event,
		start: segmentStart(event, day),
		end: segmentEnd(event, day),
		continuesBefore: !event.allDay && dayOf(event.start) < day,
		continuesAfter: !event.allDay && dayOf(event.end) > day,
	}));
	return cascadeLayout(segments, options).map((placed) => ({ ...placed.item, ...geometry(placed) }));
}

/** What the cascade decided, without the block it decided it for. */
function geometry<T extends Span>(placed: PlacedSpan<T>): Omit<PlacedSpan<T>, "item"> {
	const { item: _item, ...rest } = placed;
	return rest;
}
