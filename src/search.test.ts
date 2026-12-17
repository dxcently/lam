import { describe, expect, it } from "vitest";
import { EventIndex } from "./model";
import {
	filterEvents,
	filterTasks,
	isEmptyQuery,
	matchesEvent,
	matchesTask,
	parseQuery,
	taskTags,
	type OccurrenceState,
} from "./search";
import { normaliseStatuses } from "./statuses";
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

/** A task instance on 2026-01-05 — `makeTask` needs a 📅/⏳ date to place one. */
function instance(text: string, file = "Notes/Errands.md"): TaskInstance {
	const task = makeTask(file, 0, `- [ ] ${text} 📅 2026-01-05`)!;
	return { date: task.placement, task, future: false, overdue: false };
}

const query = (text: string) => parseQuery(text);

/** The day the fixture's tasks and events sit on, and "today" for the rules. */
const TODAY = "2026-01-05";

describe("parseQuery", () => {
	it("splits on whitespace, lowercases, and drops the empties", () => {
		expect(parseQuery("  Big   Meeting ").terms).toEqual(["big", "meeting"]);
	});

	it("is empty for an empty field", () => {
		expect(isEmptyQuery(parseQuery("   "))).toBe(true);
		expect(isEmptyQuery(parseQuery("a"))).toBe(false);
	});
});

describe("matchesEvent", () => {
	it("matches everything for an empty query", () => {
		expect(matchesEvent(query(""), event())).toBe(true);
	});

	it("matches the title, case-insensitively", () => {
		expect(matchesEvent(query("STAND"), event())).toBe(true);
		expect(matchesEvent(query("standup") , event({ title: "Standup" }))).toBe(true);
	});

	it("matches the title a rule rewrote AND the calendar's own title", () => {
		const shown = event({ title: "Quiz", rawTitle: "Quiz [ISM4220 100 19691]" });
		expect(matchesEvent(query("quiz"), shown)).toBe(true);
		expect(matchesEvent(query("ism4220"), shown)).toBe(true);
	});

	it("matches the location, the description and the calendar name", () => {
		expect(matchesEvent(query("kitchen"), event())).toBe(true);
		expect(matchesEvent(query("daily"), event())).toBe(true);
		expect(matchesEvent(query("personal"), event())).toBe(true);
	});

	it("matches the word `done` only for a row that reads done", () => {
		expect(matchesEvent(query("done"), event())).toBe(false);
		expect(matchesEvent(query("done"), event(), { done: true, overdue: false })).toBe(true);
		// …and still needs its other terms.
		expect(matchesEvent(query("done standup"), event(), { done: true, overdue: false })).toBe(true);
		expect(matchesEvent(query("done garden"), event(), { done: true, overdue: false })).toBe(false);
	});

	it("matches `overdue` only for an overdue deadline (0.6.17)", () => {
		expect(matchesEvent(query("overdue"), event())).toBe(false);
		expect(matchesEvent(query("overdue"), event(), { done: false, overdue: true })).toBe(true);
		// A done row is not overdue, whatever else it says.
		expect(matchesEvent(query("overdue"), event(), { done: true, overdue: false })).toBe(false);
	});

	it("requires every term to match", () => {
		expect(matchesEvent(query("standup kitchen"), event())).toBe(true);
		expect(matchesEvent(query("standup garden"), event())).toBe(false);
	});

	it("matches a CATEGORIES value as a plain term and as a #tag by prefix", () => {
		const tagged = event({ categories: ["school", "deep"] });
		expect(matchesEvent(query("school"), tagged)).toBe(true);
		expect(matchesEvent(query("#sch"), tagged)).toBe(true);
		expect(matchesEvent(query("#deep"), tagged)).toBe(true);
		expect(matchesEvent(query("#dee"), tagged)).toBe(true);
		expect(matchesEvent(query("#deeper"), tagged)).toBe(false);
	});

	it("does not let a #tag term match the title", () => {
		expect(matchesEvent(query("#standup"), event())).toBe(false);
	});

	it("has no categories for an event without any", () => {
		expect(matchesEvent(query("#work"), event())).toBe(false);
	});
});

describe("taskTags", () => {
	it("reads #tags out of the line, lowercased", () => {
		const task = makeTask("a.md", 0, "- [ ] Buy milk #Home #errand 📅 2026-01-05")!;
		expect(taskTags(task)).toEqual(["#home", "#errand"]);
	});

	it("is empty for a line with none", () => {
		expect(taskTags(makeTask("a.md", 0, "- [ ] Buy milk 📅 2026-01-05")!)).toEqual([]);
	});
});

describe("matchesTask", () => {
	it("matches the task text, #tags included as plain text", () => {
		expect(matchesTask(query("milk"), instance("Buy milk"), TODAY)).toBe(true);
		expect(matchesTask(query("#home"), instance("Buy milk #Home"), TODAY)).toBe(true);
	});

	it("matches the note's file name, with or without its extension", () => {
		expect(matchesTask(query("errands"), instance("Buy milk"), TODAY)).toBe(true);
		expect(matchesTask(query("errands.md"), instance("Buy milk"), TODAY)).toBe(true);
		expect(matchesTask(query("groceries"), instance("Buy milk"), TODAY)).toBe(false);
	});

	it("matches a #tag by prefix, against tags only", () => {
		expect(matchesTask(query("#sch"), instance("Homework #school"), TODAY)).toBe(true);
		expect(matchesTask(query("#school"), instance("Homework #school"), TODAY)).toBe(true);
		// "Homework" holds "home", but not as a tag.
		expect(matchesTask(query("#home"), instance("Homework #school"), TODAY)).toBe(false);
	});

	it("requires every term — tag and free text together", () => {
		expect(matchesTask(query("#school homework"), instance("Homework #school"), TODAY)).toBe(true);
		expect(matchesTask(query("#school garden"), instance("Homework #school"), TODAY)).toBe(false);
		expect(matchesTask(query("#school #home"), instance("Homework #school"), TODAY)).toBe(false);
	});

	it("matches the task's state — its type and its own status name", () => {
		const statuses = normaliseStatuses({
			customStatuses: [
				{ symbol: "/", name: "In Progress", nextStatusSymbol: "w", type: "IN_PROGRESS" },
				{ symbol: "w", name: "Waiting", nextStatusSymbol: "x", type: "IN_PROGRESS" },
			],
		});
		const waiting = makeTask("Notes/Errands.md", 0, "- [w] Buy milk 📅 2026-01-05", statuses)!;
		expect(matchesTask(query("waiting"), { date: waiting.placement, task: waiting, future: false, overdue: false }, TODAY)).toBe(true);
		expect(matchesTask(query("doing"), { date: waiting.placement, task: waiting, future: false, overdue: false }, TODAY)).toBe(true);
		expect(matchesTask(query("groceries"), { date: waiting.placement, task: waiting, future: false, overdue: false }, TODAY)).toBe(false);

		const cancelled = makeTask("Notes/Errands.md", 0, "- [-] Buy milk 📅 2026-01-05")!;
		expect(matchesTask(query("cancelled"), { date: cancelled.placement, task: cancelled, future: false, overdue: false }, TODAY)).toBe(true);
	});

	it("matches `overdue` for a LATE task, and not for one due later (0.6.17)", () => {
		const late = instance("Pay rent");
		// The same row read two days later: its 📅 date has passed.
		expect(matchesTask(query("overdue"), late, "2026-01-07")).toBe(true);
		expect(matchesTask(query("overdue"), late, TODAY)).toBe(false);
		// A finished task is never overdue, however late its date was.
		const finished = makeTask("Notes/Errands.md", 0, "- [x] Pay rent 📅 2026-01-05")!;
		expect(
			matchesTask(query("overdue"), { date: finished.placement, task: finished, future: false, overdue: false }, "2026-01-07"),
		).toBe(false);
	});
});

describe("filterEvents / filterTasks", () => {
	it("returns the same index for an empty query", () => {
		const index = new EventIndex([event()]);
		expect(filterEvents(index, query(""))).toBe(index);
		expect(filterTasks(new Map(), query(""), TODAY)).toBeTypeOf("object");
	});

	it("keeps only the matching events", () => {
		const index = new EventIndex([event(), event({ uid: "f", title: "Garden work" })]);
		const narrowed = filterEvents(index, query("garden"));
		expect(narrowed.all().map((item) => item.title)).toEqual(["Garden work"]);
	});

	it("finds a done event by `done`, and an undone one by nothing of the sort", () => {
		const index = new EventIndex([event(), event({ uid: "f", title: "Garden work" })]);
		const done = (item: CalendarEvent): OccurrenceState =>
			item.uid === "e" ? { done: true, overdue: false } : { done: false, overdue: false };
		expect(filterEvents(index, query("done"), done).all().map((item) => item.uid)).toEqual(["e"]);
		expect(filterEvents(index, query("done")).all()).toEqual([]);
	});

	it("drops a day whose every task was filtered out", () => {
		const tasks = new Map<string, TaskInstance[]>([
			["2026-01-05", [instance("Buy milk"), instance("Call the bank")]],
			["2026-01-06", [instance("Call the bank")]],
		]);
		const narrowed = filterTasks(tasks, query("milk"), TODAY);
		expect([...narrowed.keys()]).toEqual(["2026-01-05"]);
		expect(narrowed.get("2026-01-05")?.map((entry) => entry.task.text)).toEqual(["Buy milk"]);
	});
});
