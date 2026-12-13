/**
 * When an event has PASSED, what that makes it, and how a passed event reads
 * (0.6.17).
 *
 * A calendar of the past is not a list of the same failures — a meeting that
 * ended is done with itself, and a deadline that went by is a thing the user has
 * not finished. So "passed" splits in two, and the split is decided here, once,
 * from three facts:
 *
 *  - **passed** — a timed event whose END is before now (a zero-length event,
 *    one with no `DTEND`, ends where it starts), or an all-day event whose LAST
 *    day is before today. Re-decided on every render, and again on the views'
 *    one-minute tick (`LamViewBase`), so nothing is ever written to say it.
 *  - **deadline** — an event whose UID starts with `event-assignment-` (the
 *    entries a Canvas assignment feed publishes, which are due dates by nature),
 *    or one of a calendar whose "Events are deadlines" switch is on. That is
 *    `CalendarSettings.deadline`, off by default, offered for vault-file and
 *    server calendars but not for `Lam` or `Tasks`.
 *  - **the user's mark** — `done`, `not`, or nothing (`done.ts`), which always
 *    wins over what the clock says.
 *
 * What comes out is the row's state, and the three states have three looks:
 *
 *   done      a plain event that passed with nothing said about it, or one
 *             marked done: crossed out and faded exactly like a done task;
 *   overdue   a deadline that passed and is not marked done: normal text, a
 *             `N d. late` label in red, and a FULL-OPACITY mark in the grids;
 *   open      everything else, including a passed event the user explicitly
 *             un-crossed.
 *
 * Pure: no DOM, no Obsidian, no clock — `now` is handed in — so the boundaries
 * (a timed end, an all-day last day, a zero-length event), the deadline rule and
 * the tri-state override are all directly testable (`passed.test.ts`).
 */

import { compactDayLabel, diffDays, formatTime, formatYmd, isValidYmd, parseLocalDateTime } from "./dates";
import type { DoneEvents } from "./done";
import { eventDoneMark } from "./done";
import { eventTimeRange } from "./model";
import type { CalendarEvent, CalendarSettings } from "./types";

/**
 * The UID prefix Canvas gives the assignment entries it feeds into a calendar:
 * `event-assignment-<id>@<domain>`. Such an event IS a due date — it says what
 * has to be handed in, by when — so it is a deadline without being configured as
 * one.
 */
export const ASSIGNMENT_UID_PREFIX = "event-assignment-";

/** How one event occurrence is drawn right now. */
export interface EventState {
	/** Drawn crossed out and faded — done, or a plain event whose time has passed. */
	done: boolean;
	/** A deadline that has passed and is not marked done. */
	overdue: boolean;
	/**
	 * The label an overdue deadline carries: `late` on the day itself, `N d. late`
	 * after it. Empty when the row is not overdue.
	 */
	late: string;
}

/** The state of an event that has not passed (or that the user un-crossed). */
export const OPEN_EVENT_STATE: EventState = { done: false, overdue: false, late: "" };

/** The state of an event that reads done. */
const DONE_EVENT_STATE: EventState = { done: true, overdue: false, late: "" };

/**
 * The `calendars` key an event's calendar is filed under. A vault `.ics` file and
 * a server collection are keyed by what the event carries (`calendarPath`); the
 * own calendar has NO key here on purpose — it is the one Lam writes, and the
 * "Events are deadlines" switch is not offered for it, so none of its events is a
 * deadline by configuration (only a Canvas UID can make one).
 */
export function calendarKeyOf(event: CalendarEvent): string {
	return event.source === "own" ? "" : event.calendarPath;
}

/**
 * True when this event is a DEADLINE: a Canvas assignment entry (`event-assignment-…`),
 * or one of a calendar whose "Events are deadlines" switch is on. Manual: nothing
 * about the event's text or dates is read, so a title cannot turn a meeting into a
 * deadline.
 */
export function isDeadline(event: CalendarEvent, calendars: Record<string, CalendarSettings>): boolean {
	if (event.uid.startsWith(ASSIGNMENT_UID_PREFIX)) return true;
	return calendars[calendarKeyOf(event)]?.deadline === true;
}

/**
 * The moment an event ENDS, as the string its state is decided from: the last
 * day of an all-day event (its `DTEND` is inclusive in Lam), else its end's date
 * — or its start when it is zero-length (or has no end worth the name).
 */
function endPointOf(event: CalendarEvent): { allDay: true; day: string } | { allDay: false; at: string } {
	const end = event.end > event.start ? event.end : event.start;
	if (event.allDay) return { allDay: true, day: end.slice(0, 10) };
	return { allDay: false, at: end };
}

/**
 * True when this occurrence has PASSED at `now`:
 *
 *  - all-day: its LAST day is before today (a single-day event on today has not
 *    passed until the day does);
 *  - timed: its end is at or before `now`, and a zero-length event — one with no
 *    `DTEND`, so start equals end — ends where it starts. (At-or-before, because
 *    a value is a `HH:mm`: at 12:00 an event ending at 12:00 is over, and the
 *    minute it ended in is the first minute it reads as passed.)
 *
 * An unreadable date is never "passed": a hand-edited file must not vanish into
 * a cross-out.
 */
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

/**
 * The label an overdue deadline carries: `late` while it is still the day it
 * ended, then `N d. late` — the same wording a late task's 📅 label uses.
 */
export function eventLateLabel(event: CalendarEvent, now: Date): string {
	const end = endPointOf(event);
	const day = end.allDay ? end.day : end.at.slice(0, 10);
	const days = isValidYmd(day) ? diffDays(day, formatYmd(now)) : 0;
	return days <= 0 ? "late" : `${days} d. late`;
}

/**
 * The state one occurrence is drawn in — the whole rule, in one place:
 *
 *  1. an explicit `done` mark → done, whatever the clock says;
 *  2. not passed → open (an explicit `not` changes nothing before the end);
 *  3. passed and a deadline → overdue, in red, unless it was marked done;
 *  4. passed and nothing said about it → done, automatically;
 *  5. passed, a plain event, explicitly un-done → open: the user's "no" sticks.
 */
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

/**
 * The details popup's FIRST ROW (0.6.20): **When** for an event, **Due** for a
 * deadline.
 *
 * A deadline's date is the thing the user is looking for — "when do I have to hand
 * this in" — and the row says so in its own label. The value is the event's START,
 * written the way a deadline reads:
 *
 *  - all day (a date and no time): `Wed 16 Dec` — never "all day", which says
 *    nothing about when a deadline is due;
 *  - with a real time: `Wed 16 Dec, 23:59`.
 *
 * A deadline that has passed and is not marked done carries the state every other
 * surface gives it — `state.late`, the red `late` / `N d. late` a row shows —
 * appended to the same value, so the popup cannot disagree with the list it was
 * opened from.
 *
 * Everything else keeps "When" exactly as it was: `all day`, `2026-01-05 →
 * 2026-01-07` for a multi-day all-day event, `09:00–10:00` for a timed one. Pure:
 * the state is handed in, so the rule is testable without a clock.
 */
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

/**
 * An all-day event's dates as one string: `all day` when it is a single day, else
 * its first and last day (`2026-01-05 → 2026-01-07`, the drafts' inclusive last).
 */
function allDaySpan(event: CalendarEvent): string {
	if (event.start === event.end) return "all day";
	return `${event.start} → ${event.end}`;
}
