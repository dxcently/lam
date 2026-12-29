/** "Open Lam…": what a typed query finds in the calendar, as the picker lists it. */

import { addMonths, compactDayLabel, firstOfMonth, formatTime, lastOfMonth, monthKey } from "./dates";
import { taskEndDay } from "./tasks";
import type { EventIndex } from "./model";
import { isEmptyQuery, matchesEvent, matchesTask, type OccurrenceState, type SearchQuery } from "./search";
import type { CalendarEvent, TaskInstance } from "./types";

/** How many found items the picker lists. */
export const OPEN_HIT_LIMIT = 30;

/** The window "Open Lam…" searches: six months back from `today`, a year ahead. */
export function openSearchRange(today: string): { from: string; to: string } {
	const month = monthKey(today);
	return {
		from: firstOfMonth(addMonths(month, -6)),
		to: lastOfMonth(addMonths(month, 12)),
	};
}

/** One item the picker offers: a row of its own, and the event its popup wants. */
export interface OpenHit {
	/** What makes two occurrences the same item: an event's UID, a task's line. */
	key: string;
	/** The day this row stands for (`YYYY-MM-DD`). */
	day: string;
	/** `HH:MM` for a timed item, "" for an all-day one. */
	time: string;
	allDay: boolean;
	/** The title as the views draw it. */
	title: string;
	/** The item's own emoji, or "" when it wears a coloured dot instead. */
	icon: string;
	color: string;
	/** The event the details popup opens — a task's stand-in included. */
	event: CalendarEvent;
}

/** An event's row. */
function eventHit(event: CalendarEvent): OpenHit {
	return {
		key: `event:${event.uid}`,
		day: event.start.slice(0, 10),
		time: event.allDay ? "" : formatTime(event.start),
		allDay: event.allDay,
		title: event.title,
		icon: event.icon ?? "",
		color: event.color,
		event,
	};
}

/** The event a task is drawn as: its own time when it has one, else its day. */
function taskHitEvent(instance: TaskInstance, color: string): CalendarEvent {
	const time = instance.task.time;
	const at = (clock: string): string => `${instance.date}T${clock}`;
	return {
		uid: `lam-task:${instance.task.file}:${instance.task.line}:${instance.date}`,
		title: instance.task.text,
		allDay: !time,
		start: time ? at(time.start) : instance.date,
		end: time ? `${taskEndDay(instance.date, time)}T${time.end ?? time.start}` : instance.date,
		location: "",
		description: "",
		calendarPath: instance.task.file,
		calendarName: "",
		color,
		source: "vault",
		icon: instance.task.icon,
		task: instance,
	};
}

/** A task's row, at the day its line places it on. */
function taskHit(instance: TaskInstance, color: string): OpenHit {
	const time = instance.task.time;
	return {
		key: `task:${instance.task.file}:${instance.task.line}`,
		day: instance.date,
		time: time?.start ?? "",
		allDay: !time,
		title: instance.task.text,
		icon: instance.task.icon ?? "",
		color,
		event: taskHitEvent(instance, color),
	};
}

/** Which of two occurrences of one item a repeating series is listed at. */
function preferredOccurrence(a: OpenHit, b: OpenHit, today: string): OpenHit {
	const aAhead = a.day >= today;
	const bAhead = b.day >= today;
	if (aAhead !== bAhead) return bAhead ? b : a;
	if (a.day === b.day) {
		if (a.allDay !== b.allDay) return a.allDay ? a : b;
		if (a.time === b.time) return a;
		const sooner = a.time < b.time;
		return aAhead === sooner ? a : b;
	}
	const earlier = a.day < b.day;
	return aAhead === earlier ? a : b;
}

/** Every occurrence of a repeating item is one row: the next one on or after
 *  `today`, or — with none ahead — the latest one behind it. */
export function dedupeHits(hits: readonly OpenHit[], today: string): OpenHit[] {
	const kept = new Map<string, OpenHit>();
	for (const hit of hits) {
		const seen = kept.get(hit.key);
		kept.set(hit.key, seen ? preferredOccurrence(seen, hit, today) : hit);
	}
	return [...kept.values()];
}

/** Upcoming first, nearest today first; then the past, newest first. */
export function sortHits(hits: readonly OpenHit[], today: string): OpenHit[] {
	return [...hits].sort((a, b) => {
		const aAhead = a.day >= today;
		const bAhead = b.day >= today;
		if (aAhead !== bAhead) return aAhead ? -1 : 1;
		if (a.day !== b.day) {
			const order = a.day < b.day ? -1 : 1;
			return aAhead ? order : -order;
		}
		if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
		if (a.time !== b.time) {
			if (aAhead) return a.time < b.time ? -1 : 1;
			return a.time > b.time ? -1 : 1;
		}
		return a.title.localeCompare(b.title);
	});
}

export function capHits(hits: readonly OpenHit[], limit: number = OPEN_HIT_LIMIT): OpenHit[] {
	return hits.slice(0, Math.max(0, Math.trunc(limit) || 0));
}

/** What a picker search reads: the events of a window and the task index. */
export interface OpenSource {
	events: EventIndex;
	tasks: Iterable<TaskInstance>;
	tasksColor: string;
	/** The done/overdue state the header search also matches on. */
	state?: (event: CalendarEvent) => OccurrenceState;
}

/** Every event and task one query matches, one row per item, nearest first. */
export function openHits(
	source: OpenSource,
	query: SearchQuery,
	today: string,
	limit: number = OPEN_HIT_LIMIT,
): OpenHit[] {
	if (isEmptyQuery(query)) return [];
	const found: OpenHit[] = [];
	for (const event of source.events.all()) {
		if (!matchesEvent(query, event, source.state?.(event))) continue;
		found.push(eventHit(event));
	}
	for (const instance of source.tasks) {
		// The copy a list pulls onto today stands for no day of its own.
		if (instance.carried) continue;
		if (!matchesTask(query, instance, today)) continue;
		found.push(taskHit(instance, source.tasksColor));
	}
	return capHits(sortHits(dedupeHits(found, today), today), limit);
}

/** The row's own line under its title: `Tue 29 Dec · 14:00`, `Tue 29 Dec · all day`. */
export function hitNote(hit: OpenHit): string {
	return `${compactDayLabel(hit.day)} · ${hit.allDay ? "all day" : hit.time}`;
}

/** One list of a task index, as `openHits` reads it. */
export function indexInstances(index: Map<string, TaskInstance[]>): TaskInstance[] {
	const out: TaskInstance[] = [];
	for (const bucket of index.values()) out.push(...bucket);
	return out;
}
