import { describe, expect, it } from "vitest";
import { normaliseStatuses } from "./statuses";
import { isDone, isOpen, makeTask, parseTaskLine, setStatusChar, statusChar, toggleTaskLine } from "./tasks";
import { expandOccurrences } from "./recur";

/** A table with a custom "Waiting" status, as a user would configure in Tasks. */
const WAITING = normaliseStatuses({
	coreStatuses: [
		{ symbol: " ", name: "Todo", nextStatusSymbol: "x", type: "TODO" },
		{ symbol: "x", name: "Done", nextStatusSymbol: " ", type: "DONE" },
	],
	customStatuses: [
		{ symbol: "/", name: "In Progress", nextStatusSymbol: "w", type: "IN_PROGRESS" },
		{ symbol: "w", name: "Waiting", nextStatusSymbol: "x", type: "IN_PROGRESS" },
		{ symbol: "-", name: "Cancelled", nextStatusSymbol: " ", type: "CANCELLED" },
		{ symbol: "P", name: "Proficiency", nextStatusSymbol: "P", type: "NON_TASK" },
	],
});

describe("parseTaskLine", () => {
	it("reads the due field", () => {
		const parsed = parseTaskLine("- [ ] Buy milk 📅 2026-01-12");
		expect(parsed).not.toBeNull();
		expect(parsed?.due).toBe("2026-01-12");
		expect(parsed?.placement).toBe("2026-01-12");
		expect(parsed?.text).toBe("Buy milk");
	});

	it("places a task on ⏳ when both ⏳ and 📅 are present", () => {
		const parsed = parseTaskLine("- [ ] Review PR ⏳ 2026-01-10 📅 2026-01-12");
		expect(parsed?.scheduled).toBe("2026-01-10");
		expect(parsed?.due).toBe("2026-01-12");
		expect(parsed?.placement).toBe("2026-01-10");
	});

	it("reads every emoji field", () => {
		const parsed = parseTaskLine(
			"- [ ] Write report 🛫 2026-01-05 ⏳ 2026-01-06 📅 2026-01-08 ✅ 2026-01-09 🔁 every week",
		);
		expect(parsed).toMatchObject({
			startDate: "2026-01-05",
			scheduled: "2026-01-06",
			due: "2026-01-08",
			doneDate: "2026-01-09",
			recurrence: "every week",
			placement: "2026-01-06",
		});
		expect(parsed?.text).toBe("Write report");
	});

	it("has no placement without ⏳ or 📅", () => {
		const parsed = parseTaskLine("- [ ] Something undated");
		expect(parsed).not.toBeNull();
		expect(parsed?.placement).toBeUndefined();
		expect(parsed?.text).toBe("Something undated");
	});

	it("reads checkbox state", () => {
		expect(parseTaskLine("- [ ] open")?.completed).toBe(false);
		expect(parseTaskLine("- [x] done")?.completed).toBe(true);
		expect(parseTaskLine("- [X] done")?.completed).toBe(true);
		expect(parseTaskLine("- [-] cancelled")?.cancelled).toBe(true);
		expect(parseTaskLine("- [/] in progress")?.completed).toBe(false);
	});

	it("handles indentation, asterisks and numbered lists", () => {
		expect(parseTaskLine("  * [ ] indented 📅 2026-02-01")?.due).toBe("2026-02-01");
		expect(parseTaskLine("1. [ ] numbered 📅 2026-02-02")?.due).toBe("2026-02-02");
	});

	it("ignores a CRLF carriage return", () => {
		const parsed = parseTaskLine("- [ ] Windows line 📅 2026-01-12\r");
		expect(parsed?.due).toBe("2026-01-12");
		expect(parsed?.text).toBe("Windows line");
	});

	it("ignores lines that are not tasks", () => {
		expect(parseTaskLine("Just a paragraph")).toBeNull();
		expect(parseTaskLine("# heading")).toBeNull();
		expect(parseTaskLine("- plain list item")).toBeNull();
	});

	it("keeps non-date text in the description", () => {
		const parsed = parseTaskLine("- [ ] Call 📅 2026-01-12 about the deck");
		expect(parsed?.text).toBe("Call about the deck");
	});

	it("reads the checkbox character through the status table", () => {
		expect(parseTaskLine("- [ ] open")).toMatchObject({ status: " ", statusType: "TODO" });
		expect(parseTaskLine("- [/] doing")).toMatchObject({ status: "/", statusType: "IN_PROGRESS" });
		expect(parseTaskLine("- [x] done")).toMatchObject({ status: "x", statusType: "DONE" });
		expect(parseTaskLine("- [X] done")).toMatchObject({ status: "X", statusType: "DONE" });
		expect(parseTaskLine("- [-] cancelled")).toMatchObject({ status: "-", statusType: "CANCELLED" });
	});

	it("reads a custom status, and keeps the character it does not know", () => {
		expect(parseTaskLine("- [w] waiting", WAITING)).toMatchObject({
			status: "w",
			statusType: "IN_PROGRESS",
			statusName: "Waiting",
		});
		// `?` is no status at all: a to-do task, character preserved.
		expect(parseTaskLine("- [?] odd", WAITING)).toMatchObject({
			status: "?",
			statusType: "TODO",
			statusName: "",
		});
	});

	it("ignores a NON_TASK status line", () => {
		expect(parseTaskLine("- [P] proficiency", WAITING)).toBeNull();
	});

	it("reads the priority emoji, strongest first, and strips it from the text", () => {
		expect(parseTaskLine("- [ ] a 🔺 📅 2026-01-12")?.priority).toBe("highest");
		expect(parseTaskLine("- [ ] a ⏫ 📅 2026-01-12")?.priority).toBe("high");
		expect(parseTaskLine("- [ ] a 🔼 📅 2026-01-12")?.priority).toBe("medium");
		expect(parseTaskLine("- [ ] a 🔽 📅 2026-01-12")?.priority).toBe("low");
		expect(parseTaskLine("- [ ] a ⏬ 📅 2026-01-12")?.priority).toBe("lowest");
		expect(parseTaskLine("- [ ] a 📅 2026-01-12")?.priority).toBeUndefined();
		expect(parseTaskLine("- [ ] Call 🔺 📅 2026-01-12")?.text).toBe("Call");
	});
});

/*
 * 0.6.12: an emoji field's value ends at the next field emoji, whatever the
 * order — Tasks' own field order puts the 🔁 rule BEFORE the dates.
 */
describe("parseTaskLine field boundaries (0.6.12)", () => {
	it("reads a 🔁 rule written before the dates", () => {
		const parsed = parseTaskLine("- [ ] Pay rent 🔁 every month on the 15th 📅 2026-12-15 #home");
		expect(parsed?.recurrence).toBe("every month on the 15th");
		expect(parsed?.due).toBe("2026-12-15");
		expect(parsed?.placement).toBe("2026-12-15");
		expect(parsed?.text).toBe("Pay rent #home");
	});

	it("reads the same rule written after the dates", () => {
		const parsed = parseTaskLine("- [ ] Pay rent 📅 2026-12-15 🔁 every month on the 15th #home");
		expect(parsed?.recurrence).toBe("every month on the 15th");
		expect(parsed?.due).toBe("2026-12-15");
		expect(parsed?.text).toBe("Pay rent #home");
	});

	it("ends a value at a trailing tag or block id", () => {
		expect(parseTaskLine("- [ ] a 🔁 every week #home")?.recurrence).toBe("every week");
		expect(parseTaskLine("- [ ] a 🔁 every week ^block-1")?.recurrence).toBe("every week");
		expect(parseTaskLine("- [ ] a 🔁 every week #home #chores")?.recurrence).toBe("every week");
		expect(parseTaskLine("- [ ] a 🔁 every week #home")?.text).toBe("a #home");
	});

	it("ends a value at a priority emoji, and keeps the tags in the text", () => {
		const parsed = parseTaskLine("- [ ] Water plants 🔁 every 3 days 🔼 #garden");
		expect(parsed?.recurrence).toBe("every 3 days");
		expect(parsed?.priority).toBe("medium");
		expect(parsed?.text).toBe("Water plants #garden");
	});

	it("reads every date field in either order", () => {
		const before = parseTaskLine("- [ ] a 🔁 every week 🛫 2026-01-05 ⏳ 2026-01-06 📅 2026-01-08 ✅ 2026-01-09");
		const after = parseTaskLine("- [ ] a 🛫 2026-01-05 ⏳ 2026-01-06 📅 2026-01-08 ✅ 2026-01-09 🔁 every week");
		for (const parsed of [before, after]) {
			expect(parsed).toMatchObject({
				startDate: "2026-01-05",
				scheduled: "2026-01-06",
				due: "2026-01-08",
				doneDate: "2026-01-09",
				recurrence: "every week",
				placement: "2026-01-06",
				text: "a",
			});
		}
	});

	it("keeps the unread fields out of the text", () => {
		const parsed = parseTaskLine(
			"- [ ] Renew the domain ➕ 2026-01-01 🆔 abc123 ⛔ 2026-02-01 ❌ 2026-02-02 📅 2026-02-03",
		);
		expect(parsed?.due).toBe("2026-02-03");
		expect(parsed?.text).toBe("Renew the domain");
	});

	it("expands each rule correctly, in both field orders", () => {
		const cases: { rule: string; anchor: string; until: string; expected: string[] }[] = [
			{ rule: "every day", anchor: "2026-01-01", until: "2026-01-04", expected: ["2026-01-02", "2026-01-03", "2026-01-04"] },
			{ rule: "every 2 days", anchor: "2026-01-01", until: "2026-01-06", expected: ["2026-01-03", "2026-01-05"] },
			{ rule: "every week", anchor: "2026-01-01", until: "2026-01-22", expected: ["2026-01-08", "2026-01-15", "2026-01-22"] },
			{ rule: "every 2 weeks", anchor: "2026-01-05", until: "2026-02-03", expected: ["2026-01-19", "2026-02-02"] },
			{
				// 2026-01-01 is a Thursday: both weekdays of the rule repeat.
				rule: "every week on Monday, Wednesday",
				anchor: "2026-01-01",
				until: "2026-01-14",
				expected: ["2026-01-05", "2026-01-07", "2026-01-12", "2026-01-14"],
			},
			{ rule: "every month", anchor: "2026-01-15", until: "2026-03-15", expected: ["2026-02-15", "2026-03-15"] },
			{
				rule: "every month on the 15th",
				anchor: "2026-01-15",
				until: "2026-03-16",
				expected: ["2026-02-15", "2026-03-15"],
			},
			{ rule: "every year", anchor: "2026-01-15", until: "2028-01-15", expected: ["2027-01-15", "2028-01-15"] },
			{ rule: "every week when done", anchor: "2026-01-01", until: "2026-12-31", expected: [] },
		];

		for (const { rule, anchor, until, expected } of cases) {
			for (const line of [
				`- [ ] Task 🔁 ${rule} 📅 ${anchor} #home`,
				`- [ ] Task 📅 ${anchor} 🔁 ${rule} #home`,
			]) {
				const parsed = parseTaskLine(line);
				expect(parsed?.recurrence, line).toBe(rule);
				expect(parsed?.due, line).toBe(anchor);
				expect(parsed?.text, line).toBe("Task #home");
				expect(expandOccurrences(parsed?.recurrence ?? "", parsed?.placement ?? "", until), line).toEqual(expected);
			}
		}
	});
});

describe("makeTask", () => {
	it("builds a vault task for a dated line", () => {
		const task = makeTask("notes/todo.md", 4, "- [ ] Pay rent 📅 2026-01-01 🔁 every month");
		expect(task).not.toBeNull();
		expect(task).toMatchObject({
			file: "notes/todo.md",
			line: 4,
			placement: "2026-01-01",
			recurrence: "every month",
			completed: false,
			cancelled: false,
		});
	});

	it("drops tasks without a placement date", () => {
		expect(makeTask("notes/todo.md", 0, "- [ ] no date")).toBeNull();
	});

	it("treats ✅ as done", () => {
		const task = makeTask("a.md", 0, "- [ ] shipped ✅ 2026-01-02 📅 2026-01-01");
		expect(task).not.toBeNull();
		expect(isDone(task!)).toBe(true);
	});

	it("carries the status symbol, type and name", () => {
		const task = makeTask("a.md", 0, "- [w] wait 📅 2026-01-01", WAITING)!;
		expect(task).toMatchObject({ statusSymbol: "w", statusType: "IN_PROGRESS", statusName: "Waiting" });
		expect(isOpen(task)).toBe(true);
		expect(isDone(task)).toBe(false);
	});

	it("drops a NON_TASK line, which is not a task", () => {
		expect(makeTask("a.md", 0, "- [P] skill 📅 2026-01-01", WAITING)).toBeNull();
	});
});

describe("toggleTaskLine", () => {
	it("ticks an open task and keeps the rest of the line", () => {
		expect(toggleTaskLine("- [ ] Buy milk 📅 2026-01-12")).toBe("- [x] Buy milk 📅 2026-01-12");
	});

	it("unticks a done task", () => {
		expect(toggleTaskLine("- [x] Buy milk")).toBe("- [ ] Buy milk");
	});

	it("leaves indentation intact", () => {
		expect(toggleTaskLine("    - [ ] nested")).toBe("    - [x] nested");
	});

	it("returns null for a non-task line", () => {
		expect(toggleTaskLine("not a task")).toBeNull();
	});

	it("steps along the table's own cycle", () => {
		expect(toggleTaskLine("- [ ] one", WAITING)).toBe("- [x] one");
		expect(toggleTaskLine("- [/] two", WAITING)).toBe("- [w] two");
		expect(toggleTaskLine("- [w] three", WAITING)).toBe("- [x] three");
	});

	it("treats an unknown character as to do and steps it to done", () => {
		expect(toggleTaskLine("- [?] odd", WAITING)).toBe("- [x] odd");
	});
});

describe("setStatusChar", () => {
	it("replaces only the checkbox character", () => {
		expect(setStatusChar("- [ ] Buy milk 📅 2026-01-12 🔺", "/")).toBe("- [/] Buy milk 📅 2026-01-12 🔺");
		expect(setStatusChar("    - [x] nested", "w")).toBe("    - [w] nested");
		expect(setStatusChar("1. [w] numbered", "-")).toBe("1. [-] numbered");
	});

	it("keeps an unknown status character when it is written back", () => {
		expect(setStatusChar("- [?] odd", "?")).toBe("- [?] odd");
	});

	it("returns null for a non-task line", () => {
		expect(setStatusChar("not a task", "x")).toBeNull();
	});

	it("reads the character it is about to replace", () => {
		expect(statusChar("- [w] waiting")).toBe("w");
		expect(statusChar("- [] empty")).toBe(" ");
		expect(statusChar("plain")).toBeNull();
	});
});
