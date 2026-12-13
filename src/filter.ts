/**
 * The header filter menu's rules — which items a LIST surface draws (0.6.16).
 *
 * The menu has four sections, and three of them decide what is drawn:
 *
 *   Show     Events / Tasks        the two KINDS. Events is `settings.showEvents`
 *                                  and Tasks is the Tasks calendar's own `show`
 *                                  flag, so a kind is hidden everywhere — in the
 *                                  grids too, exactly as the Tasks calendar
 *                                  always was.
 *   When     All · Today · This week · Next 7 days · Overdue
 *                                  a DAY WINDOW over the list surfaces only: the
 *                                  sidebar's agenda and Upcoming, the panel's
 *                                  Agenda and day lists, every ```lam``` block.
 *                                  The Month/Year/Week/Day grids ignore it, and
 *                                  it is never persisted — each view resets it to
 *                                  All when it opens.
 *   Status   Open / Done           `settings.showOpen` and `settings.showDone`,
 *                                  in the lists only (a grid keeps drawing a done
 *                                  event, faded).
 *
 * Pure: no DOM, no Obsidian, no clock — `today` and `weekStart` are handed in —
 * so every option, the overdue definition and the "is anything filtered?" check
 * are directly testable (`filter.test.ts`).
 */

import { addDays, diffDays, startOfWeek } from "./dates";
import type { DoneEvents } from "./done";
import { isEventDone } from "./done";
import type { DaySlice } from "./model";
import { isDone } from "./tasks";
import type { CalendarEvent, LamData, TaskInstance, VaultTask } from "./types";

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

/**
 * True when `day` falls in the window a "When" choice draws. `overdue` is the
 * day its items are shown on — today, where the overdue tasks are pulled
 * forward — rather than a range: an overdue item is not ON a past day in the
 * list, it is on today with a "2 d. late" label.
 */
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

/**
 * True when a task is OVERDUE: still open, and the day it is placed on (its ⏳
 * date, else its 📅 date) — or its 📅 due date, when that differs — is before
 * today. A task with neither date sits on its file's day and is never overdue.
 */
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

/**
 * True when one event occurrence passes the filter. An event is open or done and
 * nothing else — it can never be overdue, so the "Overdue" choice drops every
 * event and keeps only the tasks.
 */
export function eventPasses(event: CalendarEvent, done: DoneEvents, filter: ListFilter): boolean {
	if (filter.when === "overdue") return false;
	return isEventDone(done, event) ? filter.done : filter.open;
}

/**
 * One day's slice as a LIST surface draws it: the days the "When" window does
 * not reach are empty, and inside a day the rows are narrowed to the Status
 * ticks and — for Overdue — to the overdue tasks. The pure `dropDone` of the
 * grids is deliberately NOT applied here: a grid draws every event, faded.
 */
export function filterSlice(slice: DaySlice, filter: ListFilter, done: DoneEvents): DaySlice {
	if (!dayInWhen(filter.when, slice.day, filter.today, filter.weekStart)) {
		return { day: slice.day, allDay: [], timed: [], tasks: [] };
	}
	const events = (list: CalendarEvent[]): CalendarEvent[] => list.filter((event) => eventPasses(event, done, filter));
	return {
		day: slice.day,
		allDay: events(slice.allDay),
		timed: events(slice.timed),
		tasks: slice.tasks.filter((instance) => taskPasses(instance, filter)),
	};
}

/**
 * The overdue OPEN tasks as instances placed on `today`, for the "Overdue"
 * choice: the day index only pulls them forward when "Overdue tasks on today" is
 * on, and asking for Overdue is asking for them whatever that setting says.
 */
export function overdueInstances(tasks: readonly VaultTask[], today: string): TaskInstance[] {
	return tasks
		.map((task): TaskInstance => ({ date: today, task, future: false, overdue: true }))
		.filter((instance) => taskOverdue(instance, today));
}

/**
 * True when the filter is NOT at its defaults — what puts the header's filter
 * button into its accent state. "When" counts (it is not saved, but the view is
 * filtered all the same), and so does any calendar saved as hidden.
 */
export function filterIsActive(settings: LamData, when: WhenFilter): boolean {
	if (when !== "all") return true;
	if (!settings.showEvents || !settings.showOpen || settings.showDone) return true;
	return Object.values(settings.calendars).some((calendar) => calendar.show === false);
}
