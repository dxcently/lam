import { describe, expect, it } from "vitest";
import { normaliseStatuses } from "./statuses";
import {
	isDone,
	isOpen,
	leadingTaskTime,
	makeTask,
	parseTaskLine,
	serialiseTaskLine,
	setStatusChar,
	statusChar,
	toggleTaskLine,
	withTaskIcon,
	taskEndDay,
} from "./tasks";
import type { TaskFormat } from "./types";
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

describe("leadingTaskTime", () => {
	it("reads a start time, and the text without it", () => {
		expect(leadingTaskTime("14:00 Call the bank")).toEqual({
			time: { start: "14:00" },
			text: "Call the bank",
		});
	});

	it("reads a range in both forms, each separator it allows", () => {
		for (const separator of ["-", " – ", "—", " to ", "- "]) {
			expect(leadingTaskTime(`9:30${separator}10:15 Standup`)).toEqual({
				time: { start: "09:30", end: "10:15" },
				text: "Standup",
			});
		}
	});

	it("pads a single-digit hour", () => {
		expect(leadingTaskTime("9:05 Walk")).toEqual({ time: { start: "09:05" }, text: "Walk" });
		expect(leadingTaskTime("0:00 Midnight")).toEqual({ time: { start: "00:00" }, text: "Midnight" });
		expect(leadingTaskTime("23:59 Late")).toEqual({ time: { start: "23:59" }, text: "Late" });
	});

	it("leaves an impossible time as part of the title", () => {
		expect(leadingTaskTime("25:00 Not a time")).toBeNull();
		expect(leadingTaskTime("14:75 Not a time")).toBeNull();
		expect(leadingTaskTime("14:5 Half a minute")).toBeNull();
	});

	it("ignores a time anywhere but the start", () => {
		expect(leadingTaskTime("Call at 14:00")).toBeNull();
		expect(leadingTaskTime("Room 9:30 meeting")).toBeNull();
	});

	it("ignores an end that is not after the start", () => {
		expect(leadingTaskTime("14:00-13:00 Backwards")).toEqual({
			time: { start: "14:00" },
			text: "Backwards",
		});
		expect(leadingTaskTime("14:00-14:00 Pointless")).toEqual({
			time: { start: "14:00" },
			text: "Pointless",
		});
	});

	it("takes the whole text as the title when there is only a time", () => {
		expect(leadingTaskTime("14:00")).toEqual({ time: { start: "14:00" }, text: "" });
	});

	it("reads a keyword before a single time, in either case", () => {
		expect(leadingTaskTime("start 9:30 Call")).toEqual({ time: { start: "09:30", kind: "start" }, text: "Call" });
		expect(leadingTaskTime("end 15:00 Call")).toEqual({ time: { start: "15:00", kind: "end" }, text: "Call" });
		expect(leadingTaskTime("due 23:59 Submit")).toEqual({ time: { start: "23:59", kind: "due" }, text: "Submit" });
		expect(leadingTaskTime("DUE 23:59 Submit")).toEqual({ time: { start: "23:59", kind: "due" }, text: "Submit" });
		expect(leadingTaskTime("Start 9:05 Walk")).toEqual({ time: { start: "09:05", kind: "start" }, text: "Walk" });
	});

	it("ignores a keyword before a range, which is still just a range", () => {
		expect(leadingTaskTime("start 9:00–10:00 Standup")).toEqual({
			time: { start: "09:00", end: "10:00" },
			text: "Standup",
		});
	});

	it("leaves a keyword without a time as part of the title", () => {
		expect(leadingTaskTime("due today Submit")).toBeNull();
		expect(leadingTaskTime("due 25:00 Submit")).toBeNull();
		expect(leadingTaskTime("due 14:75 Submit")).toBeNull();
		expect(leadingTaskTime("start9:30 No space")).toBeNull();
	});

	it("ignores a keyword anywhere but the start", () => {
		expect(leadingTaskTime("Call due 14:00")).toBeNull();
	});

	it("still reads the emoji and dataview fields after a keyword and time", () => {
		const emoji = makeTask("todo.md", 0, "- [ ] due 23:59 Submit 📅 2026-12-14 🔺");
		expect(emoji?.text).toBe("Submit");
		expect(emoji?.time).toEqual({ start: "23:59", kind: "due" });
		expect(emoji?.due).toBe("2026-12-14");
		expect(emoji?.priority).toBe("highest");
		const dataview = makeTask("todo.md", 0, "- [ ] end 15:00 Call [due:: 2026-12-14]");
		expect(dataview?.text).toBe("Call");
		expect(dataview?.time).toEqual({ start: "15:00", kind: "end" });
		expect(dataview?.due).toBe("2026-12-14");
		expect(dataview?.format).toBe("dataview");
	});
});

describe("a timed task's line", () => {
	it("keeps its emoji fields, its priority and its dates", () => {
		const task = makeTask("todo.md", 0, "- [ ] 14:00 Call the bank 📅 2026-12-14 🔺");
		expect(task?.text).toBe("Call the bank");
		expect(task?.time).toEqual({ start: "14:00" });
		expect(task?.due).toBe("2026-12-14");
		expect(task?.priority).toBe("highest");
	});

	it("reads a range before the text and keeps ⏳ as its day", () => {
		const task = makeTask("todo.md", 0, "- [ ] 9:30-10:15 Standup ⏳ 2026-12-14");
		expect(task?.text).toBe("Standup");
		expect(task?.time).toEqual({ start: "09:30", end: "10:15" });
		expect(task?.placement).toBe("2026-12-14");
	});

	it("is still placed by its dates when the title has no time", () => {
		const task = makeTask("todo.md", 0, "- [ ] Call at 14:00 📅 2026-12-14");
		expect(task?.time).toBeUndefined();
		expect(task?.text).toBe("Call at 14:00");
	});
});

/** A line written back from what parsing it read, in its own notation. */
function roundTrip(line: string, fallback?: TaskFormat): string {
	const parsed = parseTaskLine(line)!;
	return serialiseTaskLine({
		indent: parsed.indent,
		marker: parsed.marker,
		symbol: parsed.status,
		description: parsed.description,
		priority: parsed.priority,
		startDate: parsed.startDate,
		scheduled: parsed.scheduled,
		due: parsed.due,
		doneDate: parsed.doneDate,
		cancelledDate: parsed.cancelledDate,
		recurrence: parsed.recurrence,
		createdDate: parsed.createdDate,
		id: parsed.id,
		dependsOn: parsed.dependsOn,
		onCompletion: parsed.onCompletion,
		format: parsed.format ?? fallback,
	});
}

describe("parseTaskLine, Dataview notation (0.6.31)", () => {
	it("reads each Dataview field on its own", () => {
		expect(parseTaskLine("- [ ] a [due:: 2026-12-16]")).toMatchObject({
			due: "2026-12-16",
			placement: "2026-12-16",
			text: "a",
			format: "dataview",
		});
		expect(parseTaskLine("- [ ] a [scheduled:: 2026-12-15]")).toMatchObject({
			scheduled: "2026-12-15",
			placement: "2026-12-15",
			text: "a",
		});
		expect(parseTaskLine("- [ ] a [start:: 2026-12-14]")).toMatchObject({ startDate: "2026-12-14", text: "a" });
		expect(parseTaskLine("- [ ] a [created:: 2026-12-01]")).toMatchObject({ createdDate: "2026-12-01", text: "a" });
		expect(parseTaskLine("- [x] a [completion:: 2026-12-13]")).toMatchObject({ doneDate: "2026-12-13", text: "a" });
		expect(parseTaskLine("- [-] a [cancelled:: 2026-12-13]")).toMatchObject({
			cancelledDate: "2026-12-13",
			text: "a",
		});
		expect(parseTaskLine("- [ ] a [repeat:: every week]")).toMatchObject({ recurrence: "every week", text: "a" });
		expect(parseTaskLine("- [ ] a [id:: abc123]")).toMatchObject({ id: "abc123", text: "a" });
		expect(parseTaskLine("- [ ] a [dependsOn:: abc,def]")).toMatchObject({ dependsOn: "abc,def", text: "a" });
		expect(parseTaskLine("- [ ] a [onCompletion:: delete]")).toMatchObject({ onCompletion: "delete", text: "a" });
	});

	it("reads the parentheses form too", () => {
		const parsed = parseTaskLine("- [ ] Call bank (due:: 2026-12-16) (repeat:: every week)");
		expect(parsed).toMatchObject({
			due: "2026-12-16",
			recurrence: "every week",
			text: "Call bank",
			format: "dataview",
		});
	});

	it("reads a field anywhere on the line", () => {
		expect(parseTaskLine("- [ ] Call bank [due:: 2026-12-16] about the deck")?.text).toBe("Call bank about the deck");
		expect(parseTaskLine("- [ ] [due:: 2026-12-16] Call bank")?.text).toBe("Call bank");
	});

	it("mixes notations on one line, and the first field of a name wins", () => {
		const mixed = parseTaskLine("- [ ] Pay rent 📅 2026-12-15 [due:: 2026-12-20] 🔁 every month");
		expect(mixed?.due).toBe("2026-12-15");
		expect(mixed?.recurrence).toBe("every month");
		expect(mixed?.text).toBe("Pay rent");
		expect(mixed?.format).toBe("dataview");
		// The other way round: the Dataview field comes first and wins.
		const other = parseTaskLine("- [ ] Pay rent [due:: 2026-12-20] 📅 2026-12-15");
		expect(other?.due).toBe("2026-12-20");
	});

	it("keeps an unknown inline field in the title", () => {
		const parsed = parseTaskLine("- [ ] Call bank [due:: 2026-12-16] [foo:: bar]");
		expect(parsed?.due).toBe("2026-12-16");
		expect(parsed?.text).toBe("Call bank [foo:: bar]");
	});

	it("reads every priority value, and none for a word it does not know", () => {
		for (const word of ["lowest", "low", "medium", "high", "highest"] as const) {
			expect(parseTaskLine(`- [ ] a [priority:: ${word}]`)?.priority, word).toBe(word);
			expect(parseTaskLine(`- [ ] a [priority:: ${word}]`)?.text).toBe("a");
		}
		expect(parseTaskLine("- [ ] a [priority:: none]")?.priority).toBeUndefined();
		expect(parseTaskLine("- [ ] a [priority:: urgent]")?.priority).toBeUndefined();
	});

	it("takes a priority field over a priority emoji only when it comes first", () => {
		expect(parseTaskLine("- [ ] a [priority:: high] 🔺")?.priority).toBe("high");
		expect(parseTaskLine("- [ ] a 🔺 [priority:: low]")?.priority).toBe("highest");
	});

	it("reads a repeat rule written with `when done`", () => {
		const parsed = parseTaskLine("- [ ] Water plants [repeat:: every day when done] [due:: 2026-12-13]");
		expect(parsed?.recurrence).toBe("every day when done");
		expect(parsed?.due).toBe("2026-12-13");
		expect(parsed?.text).toBe("Water plants");
	});

	it("reads a full realistic line", () => {
		const parsed = parseTaskLine(
			"- [ ] 14:00 Call bank [priority:: high] [repeat:: every week] [created:: 2026-12-01] " +
				"[start:: 2026-12-10] [scheduled:: 2026-12-15] [due:: 2026-12-16] [id:: call-1] [dependsOn:: a,b] " +
				"[onCompletion:: delete] #home ^call",
		);
		expect(parsed).toMatchObject({
			time: { start: "14:00" },
			text: "Call bank #home ^call",
			priority: "high",
			recurrence: "every week",
			createdDate: "2026-12-01",
			startDate: "2026-12-10",
			scheduled: "2026-12-15",
			due: "2026-12-16",
			placement: "2026-12-15",
			id: "call-1",
			dependsOn: "a,b",
			onCompletion: "delete",
			format: "dataview",
		});
	});

	it("reports no notation for a line with no fields", () => {
		expect(parseTaskLine("- [ ] plain text")?.format).toBeNull();
		expect(parseTaskLine("- [ ] plain 📅 2026-12-16")?.format).toBe("emoji");
	});

	it("round-trips both notations", () => {
		const dataview = "- [x] Call bank  [priority:: high]  [repeat:: every week]  [created:: 2026-12-01]  [start:: 2026-12-10]  [scheduled:: 2026-12-15]  [due:: 2026-12-16]  [completion:: 2026-12-13]";
		expect(roundTrip(dataview)).toBe(dataview);
		const emoji = "- [x] Call bank 🔺 🔁 every week ➕ 2026-12-01 🛫 2026-12-10 ⏳ 2026-12-15 📅 2026-12-16 ✅ 2026-12-13";
		expect(roundTrip(emoji)).toBe(emoji);
		// And the same fields survive a second pass, whatever the spelling.
		for (const line of [dataview, emoji, "- [ ] a 📅 2026-12-16"]) {
			expect(roundTrip(roundTrip(line))).toBe(roundTrip(line));
		}
	});
});

describe("makeTask, Dataview notation (0.6.31)", () => {
	it("finds a task whose only date is a Dataview field", () => {
		const task = makeTask("todo.md", 0, "- [ ] Call bank [due:: 2026-12-16] [repeat:: every week]");
		expect(task).toMatchObject({
			placement: "2026-12-16",
			due: "2026-12-16",
			recurrence: "every week",
			text: "Call bank",
			format: "dataview",
		});
	});
});

describe("the icon field", () => {
	it("is read in the emoji notation and in the Dataview one", () => {
		const emoji = parseTaskLine("- [ ] Buy cake 📅 2026-01-12 [icon:: 🎂]");
		expect(emoji?.icon).toBe("🎂");
		expect(emoji?.text).toBe("Buy cake");
		// The field is Lam's own: it never flips the line into Dataview notation.
		expect(emoji?.format).toBe("emoji");
		const dataview = parseTaskLine("- [ ] Buy cake  [due:: 2026-01-12]  [icon:: 🎂]");
		expect(dataview?.icon).toBe("🎂");
		expect(dataview?.due).toBe("2026-01-12");
		expect(dataview?.format).toBe("dataview");
	});

	it("ignores a value that is not one emoji", () => {
		expect(parseTaskLine("- [ ] Cake [icon:: cake]")?.icon).toBeUndefined();
		expect(parseTaskLine("- [ ] Cake [icon:: 🎂🎉]")?.icon).toBeUndefined();
	});

	it("is written back with the line's own spacing", () => {
		const emoji = parseTaskLine("- [ ] Buy cake 📅 2026-01-12");
		expect(
			serialiseTaskLine({
				indent: emoji!.indent,
				marker: emoji!.marker,
				symbol: emoji!.status,
				description: emoji!.description,
				due: emoji!.due,
				icon: "🎂",
				format: emoji!.format,
			}),
		).toBe("- [ ] Buy cake 📅 2026-01-12 [icon:: 🎂]");
		const dataview = parseTaskLine("- [ ] Buy cake  [due:: 2026-01-12]");
		expect(
			serialiseTaskLine({
				indent: dataview!.indent,
				marker: dataview!.marker,
				symbol: dataview!.status,
				description: dataview!.description,
				due: dataview!.due,
				icon: "🎂",
				format: dataview!.format,
			}),
		).toBe("- [ ] Buy cake  [due:: 2026-01-12]  [icon:: 🎂]");
	});

	it("is set and cleared in place, leaving the rest of the line alone", () => {
		expect(withTaskIcon("- [ ] Buy cake 📅 2026-01-12", "🎂")).toBe(
			"- [ ] Buy cake 📅 2026-01-12 [icon:: 🎂]",
		);
		expect(withTaskIcon("- [ ] Buy cake  [due:: 2026-01-12]", "🎂")).toBe(
			"- [ ] Buy cake  [due:: 2026-01-12]  [icon:: 🎂]",
		);
		// A second set replaces the first, and so does one in the other bracket style.
		expect(withTaskIcon("- [ ] Buy cake [icon:: 🎂]", "🎉")).toBe("- [ ] Buy cake [icon:: 🎉]");
		expect(withTaskIcon("- [ ] Buy cake (icon:: 🎂) 📅 2026-01-12", "🎉")).toBe(
			"- [ ] Buy cake 📅 2026-01-12 [icon:: 🎉]",
		);
		expect(withTaskIcon("- [ ] Buy cake [icon:: 🎂]", "")).toBe("- [ ] Buy cake");
		expect(withTaskIcon("- [ ] Buy cake", "")).toBe("- [ ] Buy cake");
		expect(withTaskIcon("not a task", "🎂")).toBeNull();
	});
});

describe("a task's range past midnight", () => {
	it("keeps its end, on the next day", () => {
		const time = leadingTaskTime("23:30–00:30 Late one")?.time;
		expect(time).toEqual({ start: "23:30", end: "00:30" });
		expect(time && taskEndDay("2027-01-01", time)).toBe("2027-01-02");
	});

	it("stays on its own day for an ordinary range or a single time", () => {
		expect(taskEndDay("2027-01-01", { start: "09:00", end: "10:00" })).toBe("2027-01-01");
		expect(taskEndDay("2027-01-01", { start: "23:59" })).toBe("2027-01-01");
	});

	it("reads an end more than half a day back as a slip, not a night", () => {
		expect(leadingTaskTime("9:30-1:15 Lunch")?.time).toEqual({ start: "09:30" });
		expect(leadingTaskTime("9:30-9:30 Same")?.time).toEqual({ start: "09:30" });
	});
});
