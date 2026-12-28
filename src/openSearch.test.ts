import { describe, expect, it } from "vitest";
import { EventIndex } from "./model";
import {
	OPEN_HIT_LIMIT,
	capHits,
	dedupeHits,
	hitNote,
	indexInstances,
	openHits,
	openSearchRange,
	sortHits,
	type OpenHit,
} from "./openSearch";
import { parseQuery } from "./search";
import { makeTask } from "./tasks";
import type { CalendarEvent, TaskInstance } from "./types";

function event(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
	return {
		uid: "e",
		title: "Standup",
		allDay: false,
		start: "2026-01-05T09:00",
		end: "2026-01-05T09:15",
		location: "Kitchen",
		description: "Daily sync",
		calendarPath: "Calendar/Personal.ics",
		calendarName: "Personal",
		color: "#4f7cff",
		source: "vault",
		...overrides,
	};
}

/** A task instance on the day its own line places it. */
function instance(text: string, date = "2026-01-05"): TaskInstance {
	const task = makeTask("Notes/Errands.md", 0, `- [ ] ${text} 📅 ${date}`)!;
	return { date: task.placement, task, future: false, overdue: false };
}

/** A hit as the collect step would hand it over, for the pure order tests. */
function hit(key: string, day: string, overrides: Partial<OpenHit> = {}): OpenHit {
	const allDay = overrides.time === undefined;
	return {
		key,
		day,
		time: allDay ? "" : "09:00",
		allDay,
		title: key,
		icon: "",
		color: "#4f7cff",
		event: event({ start: day }),
		...overrides,
	};
}

const TODAY = "2026-06-15";
const query = (text: string) => parseQuery(text);

describe("openSearchRange", () => {
	it("reads six months back and a year ahead, whole months both ways", () => {
		expect(openSearchRange("2026-06-15")).toEqual({ from: "2025-12-01", to: "2027-06-30" });
	});

	it("takes the day's own month whatever day of it is today", () => {
		expect(openSearchRange("2026-01-31")).toEqual({ from: "2025-07-01", to: "2027-01-31" });
	});
});

describe("openHits", () => {
	const source = () => ({
		events: new EventIndex([
			event({ uid: "standup", title: "Standup", start: "2026-06-16T09:00" }),
			event({ uid: "party", title: "Birthday party", allDay: true, start: "2026-06-20", end: "2026-06-20" }),
			event({ uid: "dentist", title: "Dentist", start: "2026-05-01T14:30" }),
		]),
		tasks: [instance("Buy cake 📅 2026-06-18", "2026-06-18"), instance("Fix bike", "2026-04-02")],
		tasksColor: "#22aa66",
	});

	it("finds nothing at all for an empty query", () => {
		expect(openHits(source(), query("   "), TODAY)).toEqual([]);
	});

	it("finds events and tasks alike, nearest first", () => {
		const hits = openHits(source(), query("s"), TODAY);
		expect(hits.map((entry) => entry.title)).toEqual(["Standup", "Buy cake", "Birthday party", "Dentist"]);
	});

	it("reads a task at its placement day, all day when it has no time", () => {
		const [first] = openHits(source(), query("bike"), TODAY);
		expect(first.day).toBe("2026-04-02");
		expect(first.allDay).toBe(true);
		expect(first.color).toBe("#22aa66");
		// The popup is drawn for a stand-in event that holds the task itself.
		expect(first.event.task?.task.text).toBe("Fix bike");
		expect(first.event.calendarPath).toBe("Notes/Errands.md");
	});

	it("reads a timed task at its clock", () => {
		const timed: TaskInstance = instance("Coffee", "2026-06-17");
		timed.task.time = { start: "08:15", kind: "start" };
		const [found] = openHits({ ...source(), tasks: [timed] }, query("coffee"), TODAY);
		expect(found.time).toBe("08:15");
		expect(found.allDay).toBe(false);
		expect(found.event.start).toBe("2026-06-17T08:15");
	});

	it("leaves out the carried copy a list pulls onto today", () => {
		const carried: TaskInstance = { ...instance("Fix bike", "2026-04-02"), carried: true, date: TODAY };
		const hits = openHits({ ...source(), tasks: [carried] }, query("bike"), TODAY);
		expect(hits).toEqual([]);
	});

	it("caps the rows it hands back", () => {
		const many = new EventIndex(
			Array.from({ length: 40 }, (_, index) => event({ uid: `e${index}`, title: `Meeting ${index}` })),
		);
		expect(openHits({ ...source(), events: many }, query("meeting"), TODAY)).toHaveLength(OPEN_HIT_LIMIT);
	});
});

describe("dedupeHits", () => {
	it("keeps the next occurrence of a repeating item, not the first one seen", () => {
		const hits = [hit("standup", "2026-06-01"), hit("standup", TODAY), hit("standup", "2026-06-22")];
		expect(dedupeHits(hits, TODAY)).toEqual([hit("standup", TODAY)]);
	});

	it("keeps the latest occurrence when every one of them is past", () => {
		const hits = [hit("standup", "2026-06-01"), hit("standup", "2026-06-08"), hit("standup", "2026-05-01")];
		expect(dedupeHits(hits, TODAY)).toEqual([hit("standup", "2026-06-08")]);
	});

	it("breaks a tie by the clock, the sooner of two ahead", () => {
		const morning = hit("standup", TODAY, { time: "08:00" });
		const evening = hit("standup", TODAY, { time: "18:00" });
		expect(dedupeHits([evening, morning], TODAY)).toEqual([morning]);
		expect(dedupeHits([morning, evening], TODAY)).toEqual([morning]);
	});

	it("leaves different items apart", () => {
		const hits = [hit("a", "2026-06-01"), hit("b", "2026-06-01")];
		expect(dedupeHits(hits, TODAY)).toHaveLength(2);
	});
});

describe("sortHits", () => {
	it("puts the upcoming first, nearest today first", () => {
		const hits = [hit("late", "2026-07-01"), hit("soon", "2026-06-16"), hit("today", TODAY)];
		expect(sortHits(hits, TODAY).map((entry) => entry.key)).toEqual(["today", "soon", "late"]);
	});

	it("then the past, newest first", () => {
		const hits = [hit("old", "2026-01-01"), hit("recent", "2026-06-14"), hit("older", "2025-12-24")];
		expect(sortHits(hits, TODAY).map((entry) => entry.key)).toEqual(["recent", "old", "older"]);
	});

	it("orders one day by clock, and its all-day item first", () => {
		const hits = [
			hit("evening", TODAY, { time: "18:00" }),
			hit("all-day", TODAY, { allDay: true }),
			hit("morning", TODAY, { time: "08:00" }),
		];
		expect(sortHits(hits, TODAY).map((entry) => entry.key)).toEqual(["all-day", "morning", "evening"]);
	});

	it("leaves the list it is given untouched", () => {
		const hits = [hit("b", "2026-06-20"), hit("a", "2026-06-16")];
		sortHits(hits, TODAY);
		expect(hits.map((entry) => entry.key)).toEqual(["b", "a"]);
	});
});

describe("capHits", () => {
	it("keeps the first rows only", () => {
		const hits = [hit("a", TODAY), hit("b", TODAY), hit("c", TODAY)];
		expect(capHits(hits, 2).map((entry) => entry.key)).toEqual(["a", "b"]);
		expect(capHits(hits)).toHaveLength(3);
	});

	it("is empty for a limit of none", () => {
		expect(capHits([hit("a", TODAY)], 0)).toEqual([]);
		expect(capHits([hit("a", TODAY)], -3)).toEqual([]);
	});
});

describe("hitNote", () => {
	it("is the day then the clock", () => {
		expect(hitNote(hit("a", "2026-12-29", { time: "14:00" }))).toBe("Tue 29 Dec · 14:00");
	});

	it("says all day for an item with no clock", () => {
		expect(hitNote(hit("a", "2026-12-29", { allDay: true }))).toBe("Tue 29 Dec · all day");
	});
});

describe("indexInstances", () => {
	it("flattens a task index, day after day", () => {
		const index = new Map([
			["2026-06-15", [instance("One")]],
			["2026-06-16", [instance("Two"), instance("Three")]],
		]);
		expect(indexInstances(index).map((entry) => entry.task.text)).toEqual(["One", "Two", "Three"]);
	});
});
