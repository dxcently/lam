import { describe, expect, it } from "vitest";
import {
	eventDueRow,
	eventLateLabel,
	eventState,
	eventStateLine,
	eventHasPassed,
	isDeadline,
	taskStateLine,
	OPEN_EVENT_STATE,
} from "./passed";
import type { CalendarEvent, CalendarSettings, TaskTime, VaultTask } from "./types";

/** A fixed "now": Wednesday 7 January 2026, 12:00 local (the tests run in UTC). */
const NOW = new Date(Date.UTC(2026, 0, 7, 12, 0, 0));
const TODAY = "2026-01-07";

function event(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
	return {
		uid: "e1",
		title: "Event",
		allDay: false,
		start: `${TODAY}T09:00`,
		end: `${TODAY}T10:00`,
		location: "",
		description: "",
		calendarPath: "Calendar/Personal.ics",
		calendarName: "Personal",
		color: "#4f7cff",
		source: "vault",
		...overrides,
	};
}

function calendars(entry: Partial<CalendarSettings> = {}): Record<string, CalendarSettings> {
	return { "Calendar/Personal.ics": { color: "#4f7cff", show: true, ...entry } };
}

describe("eventHasPassed — a timed event", () => {
	it("is decided by its END, not its start", () => {
		// 09:00–10:00, and it is noon: over.
		expect(eventHasPassed(event(), NOW)).toBe(true);
		// Started at 09:00, still running at 12:00.
		expect(eventHasPassed(event({ start: `${TODAY}T09:00`, end: `${TODAY}T13:00` }), NOW)).toBe(false);
		expect(eventHasPassed(event({ start: `${TODAY}T08:00`, end: `${TODAY}T11:00` }), NOW)).toBe(true);
	});

	it("is not passed in the minute before its end, and is at the end", () => {
		const almost = event({ start: `${TODAY}T11:00`, end: `${TODAY}T12:01` });
		expect(eventHasPassed(almost, NOW)).toBe(false);
		const exactly = event({ start: `${TODAY}T11:00`, end: `${TODAY}T12:00` });
		expect(eventHasPassed(exactly, NOW)).toBe(true);
	});

	it("is passed when its end is on an earlier day", () => {
		expect(eventHasPassed(event({ start: "2026-01-06T22:00", end: "2026-01-06T23:00" }), NOW)).toBe(true);
	});

	it("treats a ZERO-LENGTH event as ending where it starts", () => {
		const zero = event({ start: `${TODAY}T11:00`, end: `${TODAY}T11:00` });
		expect(eventHasPassed(zero, NOW)).toBe(true);
		const later = event({ start: `${TODAY}T13:00`, end: `${TODAY}T13:00` });
		expect(eventHasPassed(later, NOW)).toBe(false);
	});

	it("never calls an unreadable time passed", () => {
		expect(eventHasPassed(event({ start: "", end: "" }), NOW)).toBe(false);
	});
});

describe("eventHasPassed — an all-day event", () => {
	it("passes once its LAST day is before today", () => {
		expect(eventHasPassed(event({ allDay: true, start: TODAY, end: TODAY }), NOW)).toBe(false);
		expect(eventHasPassed(event({ allDay: true, start: "2026-01-06", end: "2026-01-07" }), NOW)).toBe(false);
		expect(eventHasPassed(event({ allDay: true, start: "2026-01-05", end: "2026-01-06" }), NOW)).toBe(true);
	});

	it("is decided by the day, not the hour", () => {
		const lateEvening = new Date(Date.UTC(2026, 0, 7, 23, 59, 0));
		expect(eventHasPassed(event({ allDay: true, start: TODAY, end: TODAY }), lateEvening)).toBe(false);
	});
});

describe("isDeadline", () => {
	it("is a Canvas assignment UID, whatever the calendar says", () => {
		expect(isDeadline(event({ uid: "event-assignment-42@canvas.example.edu" }), calendars())).toBe(true);
		expect(isDeadline(event({ uid: "event-assignment-42@canvas.example.edu" }), {})).toBe(true);
	});

	it("is a calendar whose switch is on, and off by default", () => {
		expect(isDeadline(event(), calendars())).toBe(false);
		expect(isDeadline(event(), calendars({ deadline: false }))).toBe(false);
		expect(isDeadline(event(), calendars({ deadline: true }))).toBe(true);
		// Another calendar's switch does not reach this event.
		expect(isDeadline(event(), { "Calendar/Other.ics": { color: "#000", show: true, deadline: true } })).toBe(
			false,
		);
	});

	it("reads a server calendar's switch by its key", () => {
		const key = "caldav:server-1:/khoa/work/";
		const event2 = event({ calendarPath: key, source: "caldav" });
		expect(isDeadline(event2, { [key]: { color: "#000", show: true, deadline: true } })).toBe(true);
	});

	it("never reads the own calendar's switch — it has none", () => {
		const own = event({ source: "own", calendarPath: "Lam.ics" });
		// The switch is not offered for `Lam`, so nothing on it can turn these on.
		expect(isDeadline(own, { own: { color: "#000", show: true, deadline: true } })).toBe(false);
		expect(isDeadline(own, { "Lam.ics": { color: "#000", show: true, deadline: true } })).toBe(false);
	});
});

describe("the state one occurrence is drawn in", () => {
	const past = { start: `${TODAY}T09:00`, end: `${TODAY}T10:00` };

	it("is open before it passes", () => {
		expect(eventState(event({ start: `${TODAY}T13:00`, end: `${TODAY}T14:00` }), {}, {}, NOW)).toEqual({
			done: false,
			overdue: false,
			late: "",
		});
	});

	it("is done — automatically, with nothing stored — once it has passed", () => {
		expect(eventState(event(past), {}, {}, NOW).done).toBe(true);
	});

	it("is overdue instead when the calendar says its events are deadlines", () => {
		expect(eventState(event(past), calendars({ deadline: true }), {}, NOW)).toEqual({
			done: false,
			overdue: true,
			late: "late",
		});
	});

	it("is done once an overdue deadline is marked done", () => {
		const done = { [`e1\u0000${past.start}`]: "2026-01-07T12:30:00.000Z" };
		expect(eventState(event(past), calendars({ deadline: true }), done, NOW)).toEqual({
			done: true,
			overdue: false,
			late: "",
		});
	});

	it("stays un-crossed when the user explicitly un-marks a passed plain event", () => {
		const not = { [`e1\u0000${past.start}`]: "not" };
		expect(eventState(event(past), {}, not, NOW)).toEqual({ done: false, overdue: false, late: "" });
	});

	it("counts an explicitly done event as done before it has even passed", () => {
		const later = { start: `${TODAY}T13:00`, end: `${TODAY}T14:00` };
		const done = { [`e1\u0000${later.start}`]: "2026-01-07T09:00:00.000Z" };
		expect(eventState(event(later), {}, done, NOW).done).toBe(true);
	});
});

describe("eventLateLabel", () => {
	it("says `late` on the day it ended, and counts the days after", () => {
		expect(eventLateLabel(event(), NOW)).toBe("late");
		expect(
			eventLateLabel(event({ start: "2026-01-05T09:00", end: "2026-01-05T10:00" }), NOW),
		).toBe("2 d. late");
		expect(eventLateLabel(event({ allDay: true, start: "2026-01-04", end: "2026-01-04" }), NOW)).toBe(
			"3 d. late",
		);
	});
});

describe("the popup's first row — date, time and length", () => {
	/** A date-only deadline: the whole of 16 December 2026. */
	const dateOnly = { allDay: true, start: "2026-12-16", end: "2026-12-16" };
	/** The same day, due at 23:59. */
	const timed = { allDay: false, start: "2026-12-16T23:59", end: "2026-12-16T23:59" };

	it("is `Due` and the date for an all-day deadline — never `all day`", () => {
		const row = eventDueRow(event(dateOnly), calendars({ deadline: true }), OPEN_EVENT_STATE);
		expect(row).toEqual({ label: "Due", value: "Wed 16 Dec" });
	});

	it("is `Due` and the date with its time for a timed deadline", () => {
		const row = eventDueRow(event(timed), calendars({ deadline: true }), OPEN_EVENT_STATE);
		expect(row).toEqual({ label: "Due", value: "Wed 16 Dec, 23:59" });
	});

	it("is a deadline from the UID alone, with no calendar switch on", () => {
		const row = eventDueRow(event({ ...dateOnly, uid: "event-assignment-42@canvas" }), calendars(), OPEN_EVENT_STATE);
		expect(row).toEqual({ label: "Due", value: "Wed 16 Dec" });
	});

	it("appends the late wording when the deadline has passed and is not done", () => {
		const passed = eventState(event({ allDay: true, start: "2026-01-04", end: "2026-01-04" }), calendars({ deadline: true }), {}, NOW);
		expect(eventDueRow(event({ allDay: true, start: "2026-01-04", end: "2026-01-04" }), calendars({ deadline: true }), passed)).toEqual(
			{ label: "Due", value: "Sun 4 Jan · 3 d. late" },
		);
	});

	it("shows a timed event's date, its range and how long it lasts", () => {
		const row = eventDueRow(
			event({ start: "2026-12-14T14:00", end: "2026-12-14T15:30" }),
			calendars(),
			OPEN_EVENT_STATE,
		);
		expect(row).toEqual({ label: "When", value: "Mon 14 Dec, 14:00–15:30 · 1 h 30 min" });
	});

	it("names both days for a range across midnight", () => {
		const row = eventDueRow(
			event({ start: "2026-12-14T22:00", end: "2026-12-15T01:00" }),
			calendars(),
			OPEN_EVENT_STATE,
		);
		expect(row).toEqual({ label: "When", value: "Mon 14 Dec 22:00 – Tue 15 Dec 01:00 · 3 h" });
	});

	it("is the date and the start alone for an event with no end", () => {
		const row = eventDueRow(
			event({ start: "2026-12-14T16:00", end: "2026-12-14T16:00" }),
			calendars(),
			OPEN_EVENT_STATE,
		);
		expect(row).toEqual({ label: "When", value: "Mon 14 Dec, 16:00" });
	});

	it("keeps the keyword a task's time was written with", () => {
		const timedTask = (start: string, kind?: TaskTime["kind"]): CalendarEvent =>
			event({
				start: `2026-12-14T${start}`,
				end: `2026-12-14T${start}`,
				calendarPath: "",
				calendarName: "Tasks",
				task: {
					date: "2026-12-14",
					future: false,
					overdue: false,
					task: {
						file: "Note.md",
						line: 0,
						raw: "- [ ] Task 📅 2026-12-14",
						text: "Task",
						time: { start, kind },
						placement: "2026-12-14",
						completed: false,
						cancelled: false,
						statusSymbol: " ",
						statusType: "TODO",
						statusName: "",
					},
				},
			});
		expect(eventDueRow(timedTask("09:30", "start"), calendars(), OPEN_EVENT_STATE).value).toBe(
			"Mon 14 Dec, start 09:30",
		);
		expect(eventDueRow(timedTask("15:00", "end"), calendars(), OPEN_EVENT_STATE).value).toBe("Mon 14 Dec, end 15:00");
		expect(eventDueRow(timedTask("23:59", "due"), calendars(), OPEN_EVENT_STATE).value).toBe(
			"Mon 14 Dec, due 23:59",
		);
		expect(eventDueRow(timedTask("09:30"), calendars(), OPEN_EVENT_STATE).value).toBe("Mon 14 Dec, 09:30");
	});

	it("says `all day` for a single all-day event", () => {
		expect(eventDueRow(event(dateOnly), calendars(), OPEN_EVENT_STATE)).toEqual({
			label: "When",
			value: "Wed 16 Dec · all day",
		});
	});

	it("counts the days of a multi-day all-day event", () => {
		const row = eventDueRow(
			event({ allDay: true, start: "2026-12-14", end: "2026-12-16" }),
			calendars(),
			OPEN_EVENT_STATE,
		);
		expect(row).toEqual({ label: "When", value: "Mon 14 – Wed 16 Dec · 3 days" });
	});

	it("formats a short length in minutes and a whole one in hours", () => {
		const minute = eventDueRow(
			event({ start: "2026-12-14T09:00", end: "2026-12-14T09:45" }),
			calendars(),
			OPEN_EVENT_STATE,
		);
		expect(minute.value).toBe("Mon 14 Dec, 09:00–09:45 · 45 min");
		const hours = eventDueRow(
			event({ start: "2026-12-14T09:00", end: "2026-12-14T11:00" }),
			calendars(),
			OPEN_EVENT_STATE,
		);
		expect(hours.value).toBe("Mon 14 Dec, 09:00–11:00 · 2 h");
	});

	it("keeps a passed event's own row — the state is on the line under the title", () => {
		const row = eventDueRow(event(), calendars(), OPEN_EVENT_STATE);
		expect(row.label).toBe("When");
	});
});

describe("the line under the popup's title", () => {
	const later = { start: `${TODAY}T13:00`, end: `${TODAY}T14:00` };
	const past = { start: `${TODAY}T09:00`, end: `${TODAY}T10:00` };

	it("says Open for an event that is still ahead", () => {
		expect(eventStateLine(event(later), {}, {}, NOW, false)).toEqual({ text: "Open", tone: "muted" });
	});

	it("says Done once the event is marked done, even before it starts", () => {
		const done = { [`e1\u0000${later.start}`]: "2026-01-07T09:00:00.000Z" };
		expect(eventStateLine(event(later), {}, done, NOW, false)).toEqual({ text: "Done", tone: "muted" });
	});

	it("says Overdue for a deadline that has passed and is not done", () => {
		expect(eventStateLine(event(past), calendars({ deadline: true }), {}, NOW, false)).toEqual({
			text: "Overdue",
			tone: "late",
		});
	});

	it("says Passed for any other event that has ended", () => {
		expect(eventStateLine(event(past), {}, {}, NOW, false)).toEqual({ text: "Passed", tone: "muted" });
		// A passed event the user un-marked still says Passed: it is not open.
		const not = { [`e1\u0000${past.start}`]: "not" };
		expect(eventStateLine(event(past), {}, not, NOW, false).text).toBe("Passed");
	});

	it("says Overdue only for a deadline — a passed plain event is never late", () => {
		expect(eventStateLine(event(past), {}, {}, NOW, false).text).not.toBe("Overdue");
	});

	it("takes the event's own status first: Tentative, then Cancelled", () => {
		expect(eventStateLine(event({ ...later, status: "tentative" }), {}, {}, NOW, false)).toEqual({
			text: "Tentative",
			tone: "warn",
		});
		expect(eventStateLine(event({ ...past, status: "cancelled" }), {}, {}, NOW, false)).toEqual({
			text: "Cancelled",
			tone: "faint",
		});
	});

	it("appends Read-only for a calendar Lam may not write", () => {
		expect(eventStateLine(event(later), {}, {}, NOW, true)).toEqual({
			text: "Open · Read-only",
			tone: "muted",
		});
	});

	it("gives a task its Tasks status name", () => {
		const task = (overrides: Partial<VaultTask> = {}): VaultTask => ({
			file: "Note.md",
			line: 0,
			raw: "- [ ] Task",
			text: "Task",
			placement: TODAY,
			completed: false,
			cancelled: false,
			statusSymbol: " ",
			statusType: "TODO",
			statusName: "",
			...overrides,
		});
		expect(taskStateLine(task({ statusName: "Waiting" }))).toEqual({ text: "Waiting", tone: "muted" });
		expect(taskStateLine(task({ completed: true })).text).toBe("Done");
		expect(taskStateLine(task({ cancelled: true, statusSymbol: "-" })).text).toBe("Cancelled");
		expect(taskStateLine(task(), true).text).toBe("Open · Read-only");
	});
});
