/** When an event has passed, what that makes it, and how a passed event reads. */

import { compactDayLabel, diffDays, formatTime, formatYmd, isValidYmd, parseLocalDateTime } from "./dates";
import type { DoneEvents } from "./done";
import { eventDoneMark } from "./done";
import { eventTimeRange } from "./model";
import type { CalendarEvent, CalendarSettings } from "./types";

export const ASSIGNMENT_UID_PREFIX = "event-assignment-";

/** How one event occurrence is drawn right now. */
export interface EventState {
	/** Drawn crossed out and faded — done, or a plain event whose time has passed. */
	done: boolean;
	/** A deadline that has passed and is not marked done. */
	overdue: boolean;
	late: string;
}

/** The state of an event that has not passed (or that the user un-crossed). */
export const OPEN_EVENT_STATE: EventState = { done: false, overdue: false, late: "" };

/** The state of an event that reads done. */
const DONE_EVENT_STATE: EventState = { done: true, overdue: false, late: "" };

export function calendarKeyOf(event: CalendarEvent): string {
	return event.source === "own" ? "" : event.calendarPath;
}

export function isDeadline(event: CalendarEvent, calendars: Record<string, CalendarSettings>): boolean {
	if (event.uid.startsWith(ASSIGNMENT_UID_PREFIX)) return true;
	return calendars[calendarKeyOf(event)]?.deadline === true;
}

function endPointOf(event: CalendarEvent): { allDay: true; day: string } | { allDay: false; at: string } {
	const end = event.end > event.start ? event.end : event.start;
	if (event.allDay) return { allDay: true, day: end.slice(0, 10) };
	return { allDay: false, at: end };
}

export function eventHasPassed(event: CalendarEvent, now: Date): boolean {
	const end = endPointOf(event);
	const today = formatYmd(now);
	if (end.allDay) {
		if (!isValidYmd(end.day)) return false;
		return diffDays(end.day, today) > 0;
	}
	const at = parseLocalDateTime(end.at);
	if (at === null) return false;
	return at.getTime() <= now.getTime();
}

export function eventLateLabel(event: CalendarEvent, now: Date): string {
	const end = endPointOf(event);
	const day = end.allDay ? end.day : end.at.slice(0, 10);
	const days = isValidYmd(day) ? diffDays(day, formatYmd(now)) : 0;
	return days <= 0 ? "late" : `${days} d. late`;
}

export function eventState(
	event: CalendarEvent,
	calendars: Record<string, CalendarSettings>,
	done: DoneEvents,
	now: Date,
): EventState {
	const mark = eventDoneMark(done, event);
	if (mark === "done") return DONE_EVENT_STATE;
	if (!eventHasPassed(event, now)) return OPEN_EVENT_STATE;
	if (isDeadline(event, calendars)) {
		return { done: false, overdue: true, late: eventLateLabel(event, now) };
	}
	return mark === "not" ? OPEN_EVENT_STATE : DONE_EVENT_STATE;
}

/** The first row of an event's details popup: what to call it, and what it says. */
export interface EventFirstRow {
	/** `Due` for a deadline, `When` for every other event. */
	label: "Due" | "When";
	value: string;
}

export function eventDueRow(
	event: CalendarEvent,
	calendars: Record<string, CalendarSettings>,
	state: EventState,
): EventFirstRow {
	if (!isDeadline(event, calendars)) {
		return { label: "When", value: event.allDay ? allDaySpan(event) : eventTimeRange(event) };
	}
	const date = compactDayLabel(event.start.slice(0, 10));
	const time = event.allDay ? "" : formatTime(event.start);
	const due = time === "" ? date : `${date}, ${time}`;
	return { label: "Due", value: state.late === "" ? due : `${due} · ${state.late}` };
}

function allDaySpan(event: CalendarEvent): string {
	if (event.start === event.end) return "all day";
	return `${event.start} → ${event.end}`;
}
