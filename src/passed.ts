/** When an event has passed, what that makes it, and how a passed event reads. */

import {
	compactDayLabel,
	dayLabel,
	diffDays,
	formatTime,
	formatYmd,
	isValidYmd,
	parseLocalDateTime,
} from "./dates";
import type { DoneEvents } from "./done";
import { eventDoneMark } from "./done";
import { isPointInTime } from "./model";
import type { CalendarEvent, CalendarSettings, VaultTask } from "./types";

const ASSIGNMENT_UID_PREFIX = "event-assignment-";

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

function calendarKeyOf(event: CalendarEvent): string {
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
interface EventFirstRow {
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
		return { label: "When", value: whenText(event) };
	}
	const date = compactDayLabel(event.start.slice(0, 10));
	const time = event.allDay ? "" : formatTime(event.start);
	const due = time === "" ? date : `${date}, ${time}`;
	return { label: "Due", value: state.late === "" ? due : `${due} · ${state.late}` };
}

/** When a plain event happens: the date, the time range, and how long it lasts. */
function whenText(event: CalendarEvent): string {
	const startTime = event.allDay ? "" : formatTime(event.start);
	if (startTime === "") return allDayText(event);
	const startDay = event.start.slice(0, 10);
	const date = compactDayLabel(startDay);
	// A task's time keeps the keyword its line was written with: `start 9:30`.
	const keyword = event.task?.task.time?.kind ?? "";
	if (isPointInTime(event)) return `${date}, ${keyword === "" ? startTime : `${keyword} ${startTime}`}`;
	const endTime = formatTime(event.end);
	const endDay = event.end.slice(0, 10);
	if (endDay === startDay || endTime === "") {
		const span = `${date}, ${startTime}${endTime === "" ? "" : `–${endTime}`}`;
		return withDuration(span, durationText(event));
	}
	// Across midnight the two ends are named apart, so neither day is guessed.
	const span = `${date} ${startTime} – ${compactDayLabel(endDay)} ${endTime}`;
	return withDuration(span, durationText(event));
}

function withDuration(span: string, length: string): string {
	return length === "" ? span : `${span} · ${length}`;
}

function allDayText(event: CalendarEvent): string {
	const start = event.start.slice(0, 10);
	if (!isValidYmd(start)) return "all day";
	const end = isValidYmd(event.end.slice(0, 10)) ? event.end.slice(0, 10) : start;
	const days = diffDays(start, end) + 1;
	if (days <= 1) return `${compactDayLabel(start)} · all day`;
	return `${dayLabel(start)} – ${compactDayLabel(end)} · ${days} days`;
}

/** `45 min`, `2 h`, `1 h 30 min` — the length of a timed event; "" for a point. */
function durationText(event: CalendarEvent): string {
	const from = parseLocalDateTime(event.start);
	const to = parseLocalDateTime(event.end);
	if (from === null || to === null) return "";
	const minutes = Math.round((to.getTime() - from.getTime()) / 60000);
	if (minutes <= 0) return "";
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	if (hours === 0) return `${rest} min`;
	return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** The colour a state word wears: the ones the rows already use. */
export type StateTone = "muted" | "faint" | "warn" | "late";

/** The one line under the popup's title. */
export interface StateLine {
	/** `Open`, `Done`, `Overdue`, `Passed`, `Tentative`, `Cancelled`, or a task's status. */
	text: string;
	tone: StateTone;
}

function withReadOnly(line: StateLine, readOnly: boolean): StateLine {
	return readOnly ? { text: `${line.text} · Read-only`, tone: line.tone } : line;
}

/** An event's state in one word: its own status first, then what the day makes it. */
export function eventStateLine(
	event: CalendarEvent,
	calendars: Record<string, CalendarSettings>,
	done: DoneEvents,
	now: Date,
	readOnly: boolean,
): StateLine {
	const status = event.status ?? "confirmed";
	let line: StateLine;
	if (status === "cancelled") line = { text: "Cancelled", tone: "faint" };
	else if (status === "tentative") line = { text: "Tentative", tone: "warn" };
	else if (eventDoneMark(done, event) === "done") line = { text: "Done", tone: "muted" };
	else if (eventState(event, calendars, done, now).overdue) line = { text: "Overdue", tone: "late" };
	else if (eventHasPassed(event, now)) line = { text: "Passed", tone: "muted" };
	else line = { text: "Open", tone: "muted" };
	return withReadOnly(line, readOnly);
}

/** A task's state is its Tasks status name — never a word of Lam's own choosing. */
export function taskStateLine(task: VaultTask, readOnly = false): StateLine {
	const name = task.statusName.trim();
	if (name !== "") return withReadOnly({ text: name, tone: "muted" }, readOnly);
	if (task.cancelled) return withReadOnly({ text: "Cancelled", tone: "faint" }, readOnly);
	return withReadOnly({ text: task.completed ? "Done" : "Open", tone: "muted" }, readOnly);
}
