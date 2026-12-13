/** The header filter menu's rules: which items a list surface draws. */

import { addDays, diffDays, startOfWeek } from "./dates";
import type { DoneEvents } from "./done";
import type { DaySlice, EventIndex } from "./model";
import { eventState } from "./passed";
import { isDone } from "./tasks";
import type { CalendarEvent, CalendarSettings, LamData, TaskInstance, VaultTask } from "./types";

/** The five "When" choices, in the menu's order. */
export type WhenFilter = "all" | "today" | "week" | "next7" | "overdue";

/** The "When" rows, exactly as the menu draws them. */
export const WHEN_OPTIONS: readonly { value: WhenFilter; label: string }[] = [
	{ value: "all", label: "All" },
	{ value: "today", label: "Today" },
	{ value: "week", label: "This week" },
	{ value: "next7", label: "Next 7 days" },
	{ value: "overdue", label: "Overdue" },
];

/** What "Next 7 days" means: today and the six days after it. */
export const NEXT_DAYS = 7;

/** The list-level filter a view passes to the row renderers. */
export interface ListFilter {
	/** The "When" choice — view-level, never saved. */
	when: WhenFilter;
	/** Show open items (the Status section's "Open"). */
	open: boolean;
	/** Show done items (the Status section's "Done"). */
	done: boolean;
	/** `YYYY-MM-DD` taken as today. */
	today: string;
	/** The week's first day, 0 = Sunday … 6 = Saturday. */
	weekStart: number;
}

/** The filter a view starts from: its saved flags, and "When" on All. */
export function listFilter(settings: LamData, when: WhenFilter, today: string): ListFilter {
	return { when, open: settings.showOpen, done: settings.showDone, today, weekStart: settings.weekStart };
}

export function dayInWhen(when: WhenFilter, day: string, today: string, weekStart: number): boolean {
	switch (when) {
		case "all":
			return true;
		case "today":
		case "overdue":
			return day === today;
		case "week": {
			const start = startOfWeek(today, weekStart);
			return day >= start && day <= addDays(start, 6);
		}
		case "next7":
			return day >= today && day <= addDays(today, NEXT_DAYS - 1);
	}
}

/** True when a task is finished: a DONE or CANCELLED status, as Tasks defines them. */
function taskDone(task: TaskInstance): boolean {
	return isDone(task.task);
}

export function taskOverdue(task: TaskInstance, today: string): boolean {
	if (taskDone(task)) return false;
	const { placement, due } = task.task;
	if (placement !== "" && diffDays(placement, today) > 0) return true;
	return due !== undefined && due !== "" && diffDays(due, today) > 0;
}

/** True when one task passes the Status and When sections of the filter. */
export function taskPasses(task: TaskInstance, filter: ListFilter): boolean {
	if (taskDone(task) ? !filter.done : !filter.open) return false;
	if (filter.when === "overdue") return taskOverdue(task, filter.today);
	return true;
}

export function eventPasses(
	event: CalendarEvent,
	calendars: Record<string, CalendarSettings>,
	done: DoneEvents,
	filter: ListFilter,
	now: Date = new Date(),
): boolean {
	const state = eventState(event, calendars, done, now);
	if (filter.when === "overdue") return state.overdue;
	return state.done ? filter.done : filter.open;
}

export function filterSlice(
	slice: DaySlice,
	filter: ListFilter,
	done: DoneEvents,
	calendars: Record<string, CalendarSettings> = {},
	now: Date = new Date(),
): DaySlice {
	if (!dayInWhen(filter.when, slice.day, filter.today, filter.weekStart)) {
		return { day: slice.day, allDay: [], timed: [], tasks: [] };
	}
	const events = (list: CalendarEvent[]): CalendarEvent[] =>
		list.filter((event) => eventPasses(event, calendars, done, filter, now));
	return {
		day: slice.day,
		allDay: events(slice.allDay),
		timed: events(slice.timed),
		tasks: slice.tasks.filter((instance) => taskPasses(instance, filter)),
	};
}

export function overdueSlice(
	slice: DaySlice,
	index: EventIndex,
	calendars: Record<string, CalendarSettings>,
	done: DoneEvents,
	now: Date = new Date(),
): DaySlice {
	const seen = new Set([...slice.allDay, ...slice.timed].map((event) => `${event.uid}\u0000${event.start}`));
	const allDay: CalendarEvent[] = [];
	const timed: CalendarEvent[] = [];
	for (const event of index.all()) {
		if (!eventState(event, calendars, done, now).overdue) continue;
		const key = `${event.uid}\u0000${event.start}`;
		if (seen.has(key)) continue;
		seen.add(key);
		(event.allDay ? allDay : timed).push(event);
	}
	if (allDay.length === 0 && timed.length === 0) return slice;
	const byStart = (a: CalendarEvent, b: CalendarEvent): number => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
	return {
		day: slice.day,
		allDay: [...slice.allDay, ...allDay.sort(byStart)],
		timed: [...slice.timed, ...timed.sort(byStart)],
		tasks: slice.tasks,
	};
}

export function overdueInstances(tasks: readonly VaultTask[], today: string): TaskInstance[] {
	return tasks
		.map((task): TaskInstance => ({ date: today, task, future: false, overdue: true }))
		.filter((instance) => taskOverdue(instance, today));
}

export function filterIsActive(settings: LamData, when: WhenFilter): boolean {
	if (when !== "all") return true;
	if (!settings.showEvents || !settings.showOpen || settings.showDone) return true;
	return Object.values(settings.calendars).some((calendar) => calendar.show === false);
}
