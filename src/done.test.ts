import { describe, expect, it } from "vitest";
import {
	DONE_KEEP_DAYS,
	DONE_KEY_SEP,
	doneKeyDay,
	eventDoneKey,
	eventDoneMark,
	hideDoneEvents,
	isEventDone,
	NOT_DONE,
	pruneDoneEvents,
	readDoneEvents,
	toggleDoneEvent,
} from "./done";
import type { DoneEvents } from "./done";
import type { CalendarEvent } from "./types";

const AT = "2026-01-06T18:30:00.000Z";

/** The few fields a done mark is about; the rest of a CalendarEvent does not matter here. */
function occurrence(uid: string, start: string) {
	return { uid, start };
}

/** A whole event, for the show-done filter. */
function event(uid: string, start: string, allDay = false): CalendarEvent {
	return {
		uid,
		title: `Event ${uid}`,
		allDay,
		start,
		end: start,
		location: "",
		description: "",
		calendarPath: "Calendar/Personal.ics",
		calendarName: "Personal",
		color: "#888888",
		source: "vault",
	};
}

describe("eventDoneKey", () => {
	it("keys an all-day occurrence on its date", () => {
		expect(eventDoneKey(occurrence("abc@example.com", "2026-01-06"))).toBe(
			`abc@example.com${DONE_KEY_SEP}2026-01-06`,
		);
	});

	it("keys a timed occurrence on its local date-time", () => {
		expect(eventDoneKey(occurrence("abc@example.com", "2026-01-06T09:30"))).toBe(
			`abc@example.com${DONE_KEY_SEP}2026-01-06T09:30`,
		);
	});

	it("gives each occurrence of a repeating event its own key", () => {
		const first = eventDoneKey(occurrence("weekly@example.com", "2026-01-06T09:00"));
		const second = eventDoneKey(occurrence("weekly@example.com", "2026-01-13T09:00"));
		expect(first).not.toBe(second);
	});

	it("gives the same occurrence one key however it arrived", () => {
		// The same UID and start from a vault file and from a server collection: the
		// mark is the same mark, which is the whole point of keying on both.
		const fromFile = occurrence("shared@example.com", "2026-01-06");
		const fromServer = occurrence("shared@example.com", "2026-01-06");
		expect(eventDoneKey(fromFile)).toBe(eventDoneKey(fromServer));
	});

	it("never reads a UID as a start, whatever either contains", () => {
		// No UID may contain NUL, so the separator is unambiguous.
		const sneaky = eventDoneKey(occurrence(`a${DONE_KEY_SEP}2026-01-06`, "2026-01-07"));
		expect(sneaky).not.toBe(eventDoneKey(occurrence("a", "2026-01-06")));
	});
});

describe("isEventDone", () => {
	it("is false until the occurrence is marked", () => {
		expect(isEventDone({}, occurrence("abc", "2026-01-06"))).toBe(false);
	});

	it("is true for the marked occurrence only", () => {
		const done: DoneEvents = { [`abc${DONE_KEY_SEP}2026-01-06`]: AT };
		expect(isEventDone(done, occurrence("abc", "2026-01-06"))).toBe(true);
		expect(isEventDone(done, occurrence("abc", "2026-01-07"))).toBe(false);
		expect(isEventDone(done, occurrence("other", "2026-01-06"))).toBe(false);
	});
});

describe("the tri-state mark", () => {
	it("is null, done or not — never a guess", () => {
		expect(eventDoneMark({}, occurrence("abc", "2026-01-06"))).toBeNull();
		expect(eventDoneMark({ [`abc${DONE_KEY_SEP}2026-01-06`]: AT }, occurrence("abc", "2026-01-06"))).toBe("done");
		expect(eventDoneMark({ [`abc${DONE_KEY_SEP}2026-01-06`]: NOT_DONE }, occurrence("abc", "2026-01-06"))).toBe(
			"not",
		);
	});

	it("reads an older mark — any other string — as done", () => {
		// A 0.6.13 data.json has ISO timestamps only; nothing else is a version.
		expect(isEventDone({ [`abc${DONE_KEY_SEP}2026-01-06`]: "2026-01-06T10:00:00.000Z" }, occurrence("abc", "2026-01-06"))).toBe(
			true,
		);
	});

	it("is never done when it was explicitly marked not done", () => {
		const done: DoneEvents = { [`abc${DONE_KEY_SEP}2026-01-06`]: NOT_DONE };
		expect(isEventDone(done, occurrence("abc", "2026-01-06"))).toBe(false);
	});
});

describe("toggleDoneEvent", () => {
	it("marks a row that reads open with the timestamp it was marked at", () => {
		const done = toggleDoneEvent({}, occurrence("abc", "2026-01-06"), AT, false);
		expect(done).toEqual({ [`abc${DONE_KEY_SEP}2026-01-06`]: AT });
	});

	it("stores the NOT-DONE marker on a row that reads done", () => {
		const marked = toggleDoneEvent({}, occurrence("abc", "2026-01-06"), AT, false);
		const unmarked = toggleDoneEvent(marked, occurrence("abc", "2026-01-06"), AT, true);
		// Not deleted: an explicitly un-done PASSED event has to stay un-crossed.
		expect(unmarked).toEqual({ [`abc${DONE_KEY_SEP}2026-01-06`]: NOT_DONE });
		expect(isEventDone(unmarked, occurrence("abc", "2026-01-06"))).toBe(false);
	});

	it("goes back to done when a not-done row is tapped again", () => {
		const not: DoneEvents = { [`abc${DONE_KEY_SEP}2026-01-06`]: NOT_DONE };
		expect(toggleDoneEvent(not, occurrence("abc", "2026-01-06"), AT, false)).toEqual({
			[`abc${DONE_KEY_SEP}2026-01-06`]: AT,
		});
	});

	it("leaves the other occurrences alone", () => {
		const one = toggleDoneEvent({}, occurrence("abc", "2026-01-06"), AT, false);
		const both = toggleDoneEvent(one, occurrence("abc", "2026-01-13"), AT, false);
		expect(Object.keys(both)).toHaveLength(2);
		const back = toggleDoneEvent(both, occurrence("abc", "2026-01-06"), AT, true);
		expect(back).toEqual({
			[`abc${DONE_KEY_SEP}2026-01-06`]: NOT_DONE,
			[`abc${DONE_KEY_SEP}2026-01-13`]: AT,
		});
	});

	it("does not mutate the map it was given", () => {
		const before: DoneEvents = {};
		const after = toggleDoneEvent(before, occurrence("abc", "2026-01-06"), AT, false);
		expect(before).toEqual({});
		expect(after).not.toBe(before);
	});
});

describe("doneKeyDay", () => {
	it("reads the occurrence's day out of an all-day or a timed key", () => {
		expect(doneKeyDay(eventDoneKey(occurrence("abc", "2026-01-06")))).toBe("2026-01-06");
		expect(doneKeyDay(eventDoneKey(occurrence("abc", "2026-01-06T09:30")))).toBe("2026-01-06");
	});

	it("is empty when the key holds no readable date", () => {
		expect(doneKeyDay("nonsense")).toBe("");
		expect(doneKeyDay(`abc${DONE_KEY_SEP}not-a-date`)).toBe("");
	});
});

describe("pruneDoneEvents", () => {
	const TODAY = "2027-06-01";

	it("keeps a mark while its occurrence is inside 400 days", () => {
		const key = eventDoneKey(occurrence("abc", "2026-05-01"));
		expect(pruneDoneEvents({ [key]: AT }, TODAY)).toEqual({ [key]: AT });
	});

	it("drops a mark whose occurrence is older than 400 days", () => {
		const old = eventDoneKey(occurrence("abc", "2026-01-01"));
		const recent = eventDoneKey(occurrence("abc", "2026-05-01"));
		expect(pruneDoneEvents({ [old]: AT, [recent]: AT }, TODAY)).toEqual({ [recent]: AT });
	});

	it("keeps a mark on an occurrence in the future", () => {
		const future = eventDoneKey(occurrence("abc", "2027-07-01"));
		expect(pruneDoneEvents({ [future]: AT }, TODAY)).toEqual({ [future]: AT });
	});

	it("keeps a key it cannot read, rather than silently losing it", () => {
		expect(pruneDoneEvents({ nonsense: AT }, TODAY)).toEqual({ nonsense: AT });
	});

	it("takes a different window when asked", () => {
		const key = eventDoneKey(occurrence("abc", "2026-05-01"));
		expect(pruneDoneEvents({ [key]: AT }, TODAY, 10)).toEqual({});
		expect(DONE_KEEP_DAYS).toBe(400);
	});

	it("prunes a not-done mark by the same rule — the key, never the value", () => {
		const old = eventDoneKey(occurrence("abc", "2026-01-01"));
		const recent = eventDoneKey(occurrence("abc", "2026-05-01"));
		expect(pruneDoneEvents({ [old]: NOT_DONE, [recent]: NOT_DONE }, TODAY)).toEqual({ [recent]: NOT_DONE });
	});
});

describe("hideDoneEvents", () => {
	const done: DoneEvents = { [`a${DONE_KEY_SEP}2026-01-06`]: AT };

	it("drops done events when show-done is off", () => {
		const events = [event("a", "2026-01-06"), event("b", "2026-01-06")];
		expect(hideDoneEvents(events, done, false).map((item) => item.uid)).toEqual(["b"]);
	});

	it("keeps them when show-done is on", () => {
		const events = [event("a", "2026-01-06"), event("b", "2026-01-06")];
		expect(hideDoneEvents(events, done, true).map((item) => item.uid)).toEqual(["a", "b"]);
	});

	it("leaves an unmarked occurrence of the same event alone", () => {
		const events = [event("a", "2026-01-06", true), event("a", "2026-01-07", true)];
		expect(hideDoneEvents(events, done, false).map((item) => item.start)).toEqual(["2026-01-07"]);
	});
});

describe("readDoneEvents", () => {
	it("reads a stored map, not-done marks included", () => {
		expect(readDoneEvents({ abc: AT })).toEqual({ abc: AT });
		expect(readDoneEvents({ abc: NOT_DONE })).toEqual({ abc: NOT_DONE });
	});

	it("drops what is not a key and a timestamp", () => {
		expect(readDoneEvents({ "": AT, abc: 3, def: "", ok: AT })).toEqual({ ok: AT });
	});

	it("reads anything else as no marks at all", () => {
		expect(readDoneEvents(undefined)).toEqual({});
		expect(readDoneEvents(null)).toEqual({});
		expect(readDoneEvents([])).toEqual({});
		expect(readDoneEvents("abc")).toEqual({});
	});
});
