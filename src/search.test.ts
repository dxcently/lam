import { describe, expect, it } from "vitest";
import { EventIndex } from "./model";
import { filterEvents, filterTasks, isEmptyQuery, matchesEvent, matchesTask, parseQuery, taskTags } from "./search";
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

	it("matches the location, the description and the calendar name", () => {
		expect(matchesEvent(query("kitchen"), event())).toBe(true);
		expect(matchesEvent(query("daily"), event())).toBe(true);
		expect(matchesEvent(query("personal"), event())).toBe(true);
	});

	it("matches the word `done` only for a done occurrence", () => {
		expect(matchesEvent(query("done"), event())).toBe(false);
		expect(matchesEvent(query("done"), event(), true)).toBe(true);
		// …and still needs its other terms.
		expect(matchesEvent(query("done standup"), event(), true)).toBe(true);
		expect(matchesEvent(query("done garden"), event(), true)).toBe(false);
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
		expect(matchesTask(query("milk"), instance("Buy milk"))).toBe(true);
		expect(matchesTask(query("#home"), instance("Buy milk #Home"))).toBe(true);
	});

	it("matches the note's file name, with or without its extension", () => {
		expect(matchesTask(query("errands"), instance("Buy milk"))).toBe(true);
		expect(matchesTask(query("errands.md"), instance("Buy milk"))).toBe(true);
		expect(matchesTask(query("groceries"), instance("Buy milk"))).toBe(false);
	});

	it("matches a #tag by prefix, against tags only", () => {
		expect(matchesTask(query("#sch"), instance("Homework #school"))).toBe(true);
		expect(matchesTask(query("#school"), instance("Homework #school"))).toBe(true);
		// "Homework" holds "home", but not as a tag.
		expect(matchesTask(query("#home"), instance("Homework #school"))).toBe(false);
	});

	it("requires every term — tag and free text together", () => {
		expect(matchesTask(query("#school homework"), instance("Homework #school"))).toBe(true);
		expect(matchesTask(query("#school garden"), instance("Homework #school"))).toBe(false);
		expect(matchesTask(query("#school #home"), instance("Homework #school"))).toBe(false);
	});

	it("matches the task's state — its type and its own status name", () => {
		const statuses = normaliseStatuses({
			customStatuses: [
				{ symbol: "/", name: "In Progress", nextStatusSymbol: "w", type: "IN_PROGRESS" },
				{ symbol: "w", name: "Waiting", nextStatusSymbol: "x", type: "IN_PROGRESS" },
			],
		});
		const waiting = makeTask("Notes/Errands.md", 0, "- [w] Buy milk 📅 2026-01-05", statuses)!;
		expect(matchesTask(query("waiting"), { date: waiting.placement, task: waiting, future: false, overdue: false })).toBe(true);
		expect(matchesTask(query("doing"), { date: waiting.placement, task: waiting, future: false, overdue: false })).toBe(true);
		expect(matchesTask(query("groceries"), { date: waiting.placement, task: waiting, future: false, overdue: false })).toBe(false);

		const cancelled = makeTask("Notes/Errands.md", 0, "- [-] Buy milk 📅 2026-01-05")!;
		expect(matchesTask(query("cancelled"), { date: cancelled.placement, task: cancelled, future: false, overdue: false })).toBe(true);
	});
});

describe("filterEvents / filterTasks", () => {
	it("returns the same index for an empty query", () => {
		const index = new EventIndex([event()]);
		expect(filterEvents(index, query(""))).toBe(index);
		expect(filterTasks(new Map(), query(""))).toBeTypeOf("object");
	});

	it("keeps only the matching events", () => {
		const index = new EventIndex([event(), event({ uid: "f", title: "Garden work" })]);
		const narrowed = filterEvents(index, query("garden"));
		expect(narrowed.all().map((item) => item.title)).toEqual(["Garden work"]);
	});

	// 0.6.13: a done EVENT is found by `done`, exactly as a done task is — the
	// mark is Lam's own data, so the searcher is told about it.
	it("finds a done event by `done`, and an undone one by nothing of the sort", () => {
		const index = new EventIndex([event(), event({ uid: "f", title: "Garden work" })]);
		const done = (item: CalendarEvent): boolean => item.uid === "e";
		expect(filterEvents(index, query("done"), done).all().map((item) => item.uid)).toEqual(["e"]);
		expect(filterEvents(index, query("done")).all()).toEqual([]);
	});

	it("drops a day whose every task was filtered out", () => {
		const tasks = new Map<string, TaskInstance[]>([
			["2026-01-05", [instance("Buy milk"), instance("Call the bank")]],
			["2026-01-06", [instance("Call the bank")]],
		]);
		const narrowed = filterTasks(tasks, query("milk"));
		expect([...narrowed.keys()]).toEqual(["2026-01-05"]);
		expect(narrowed.get("2026-01-05")?.map((entry) => entry.task.text)).toEqual(["Buy milk"]);
	});
});
