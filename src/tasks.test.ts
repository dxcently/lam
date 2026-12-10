import { describe, expect, it } from "vitest";
import { isDone, makeTask, parseTaskLine, toggleTaskLine } from "./tasks";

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
});
