import { describe, expect, it } from "vitest";
import { buildTaskIndex } from "./model";
import {
	completeRepeatingTask,
	CompletedRepeat,
	copyKey,
	finishedCopyKeys,
	findFinishedCopy,
	finishedCopyLine,
	isProjectedDay,
	locateTaskLine,
	normalisedText,
	nextOccurrenceDate,
	referenceDate,
	removeTappedLine,
	repeatingParent,
	rewrittenCopyLine,
	undoCompletedRepeat,
	writtenFormat,
} from "./taskCopies";
import { DEFAULT_STATUSES } from "./statuses";
import { makeTask, parseTaskLine, serialiseTaskLine } from "./tasks";
import type { VaultTask } from "./types";

const TODAY = "2026-12-13";

function copy(line: string, day: string, symbol = "x", today = TODAY): string | null {
	return finishedCopyLine({ line, day, today, symbol, statuses: DEFAULT_STATUSES });
}

function task(line: string, index = 0, file = "todo.md"): VaultTask {
	return makeTask(file, index, line)!;
}

function tasks(...lines: string[]): VaultTask[] {
	return lines.map((line, index) => task(line, index));
}

describe("referenceDate", () => {
	it("is Due, else Scheduled, else Start", () => {
		expect(referenceDate({ due: "2026-12-13", scheduled: "2026-12-10" })).toBe("2026-12-13");
		expect(referenceDate({ scheduled: "2026-12-10", startDate: "2026-12-01" })).toBe("2026-12-10");
		expect(referenceDate({ startDate: "2026-12-01" })).toBe("2026-12-01");
		expect(referenceDate({})).toBe("");
	});
});

describe("normalisedText", () => {
	it("trims and collapses whitespace, and stays case-sensitive", () => {
		expect(normalisedText("  Water   the plants ")).toBe("Water the plants");
		expect(normalisedText("water the plants")).not.toBe(normalisedText("Water the plants"));
	});

	it("drops a trailing block id, which the copy never carries", () => {
		expect(normalisedText("Water plants ^plants")).toBe("Water plants");
	});
});

describe("finishedCopyLine", () => {
	it("writes a daily occurrence as a finished line for that day", () => {
		expect(copy("- [ ] Water plants 🔁 every day 📅 2026-12-13", "2026-12-16")).toBe(
			"- [x] Water plants 📅 2026-12-16 ✅ 2026-12-13",
		);
	});

	it("writes a weekly occurrence from its scheduled date and keeps the marker", () => {
		expect(copy("- [ ] Bin day 🔁 every week on monday ⏳ 2026-12-14", "2026-12-21")).toBe(
			"- [x] Bin day ⏳ 2026-12-21 ✅ 2026-12-13",
		);
		expect(copy("\t1. [ ] Bin day 🔁 every week on monday ⏳ 2026-12-14", "2026-12-21")).toBe(
			"\t1. [x] Bin day ⏳ 2026-12-21 ✅ 2026-12-13",
		);
		expect(copy("* [ ] Bin day 🔁 every week on monday ⏳ 2026-12-14", "2026-12-21")).toBe(
			"* [x] Bin day ⏳ 2026-12-21 ✅ 2026-12-13",
		);
	});

	it("shifts all three dates, keeping their distance from the reference date", () => {
		const line = "- [ ] Report 🔁 every 2 days 🛫 2026-12-12 ⏳ 2026-12-15 📅 2026-12-16";
		// The reference date is Due, so the copy for the 18th moves every field by +2.
		expect(copy(line, "2026-12-18")).toBe(
			"- [x] Report 🛫 2026-12-14 ⏳ 2026-12-17 📅 2026-12-18 ✅ 2026-12-13",
		);
	});

	it("keeps a leading time of day exactly as written", () => {
		expect(copy("- [ ] 14:00–15:00 Standup 🔁 every day 📅 2026-12-13", "2026-12-16")).toBe(
			"- [x] 14:00–15:00 Standup 📅 2026-12-16 ✅ 2026-12-13",
		);
		expect(copy("- [ ] 9:00-9:30 Tidy 🔁 every day 📅 2026-12-13", "2026-12-16")).toBe(
			"- [x] 9:00-9:30 Tidy 📅 2026-12-16 ✅ 2026-12-13",
		);
	});

	it("keeps the priority, the tags, and drops the recurrence rule", () => {
		const line = "- [ ] Pay rent #home ⏫ 🔁 every month 📅 2026-12-01";
		const written = copy(line, "2027-01-01")!;
		expect(written).toBe("- [x] Pay rent #home ⏫ 📅 2027-01-01 ✅ 2026-12-13");
		expect(parseTaskLine(written)).toMatchObject({
			status: "x",
			statusType: "DONE",
			text: "Pay rent #home",
			priority: "high",
			due: "2027-01-01",
			doneDate: TODAY,
			recurrence: undefined,
		});
	});

	it("never copies a ^block-id", () => {
		const line = "- [ ] Water plants 🔁 every day 📅 2026-12-13 ^plants";
		expect(copy(line, "2026-12-16")).toBe("- [x] Water plants 📅 2026-12-16 ✅ 2026-12-13");
	});

	it("stamps ❌ for a cancelled status and ✅ for a done one", () => {
		expect(copy("- [ ] Water plants 🔁 every day 📅 2026-12-13", "2026-12-16", "-")).toBe(
			"- [-] Water plants 📅 2026-12-16 ❌ 2026-12-13",
		);
	});

	it("refuses a line that does not repeat, an open status, or a bad day", () => {
		expect(copy("- [ ] Water plants 📅 2026-12-13", "2026-12-16")).toBeNull();
		expect(copy("- [ ] Water plants 🔁 every day 📅 2026-12-13", "2026-12-16", " ")).toBeNull();
		expect(copy("- [ ] Water plants 🔁 every day 📅 2026-12-13", "2026-12-16", "/")).toBeNull();
		expect(copy("- [ ] Water plants 🔁 every day 📅 2026-12-13", "not a day")).toBeNull();
	});
});

describe("serialiseTaskLine", () => {
	it("writes a line parseTaskLine reads back unchanged", () => {
		const line = "- [x] Pay rent #home ⏫ 🛫 2026-12-30 ⏳ 2026-12-31 📅 2027-01-01 ✅ 2026-12-13";
		const parsed = parseTaskLine(line)!;
		const again = serialiseTaskLine({
			indent: parsed.indent,
			marker: parsed.marker,
			symbol: parsed.status,
			description: parsed.description,
			priority: parsed.priority,
			startDate: parsed.startDate,
			scheduled: parsed.scheduled,
			due: parsed.due,
			doneDate: parsed.doneDate,
		});
		expect(again).toBe(line);
	});

	it("puts two spaces between Dataview fields, as Tasks writes them (0.6.34)", () => {
		const line = serialiseTaskLine({
			indent: "",
			marker: "-",
			symbol: " ",
			description: "Water plants",
			recurrence: "every day",
			due: "2026-12-16",
			format: "dataview",
		});
		expect(line).toBe("- [ ] Water plants  [repeat:: every day]  [due:: 2026-12-16]");
		// Reading stays tolerant of any whitespace, single or double.
		expect(parseTaskLine("- [ ] Water plants [repeat:: every day] [due:: 2026-12-16]")?.due).toBe("2026-12-16");
		expect(parseTaskLine(line)?.recurrence).toBe("every day");
	});
});

describe("rewrittenCopyLine", () => {
	it("puts a copy in another finished status, stamped today", () => {
		const line = "- [x] Water plants 📅 2026-12-16 ✅ 2026-12-13";
		expect(rewrittenCopyLine(line, "-", "2026-12-14", DEFAULT_STATUSES)).toBe(
			"- [-] Water plants 📅 2026-12-16 ❌ 2026-12-14",
		);
	});

	it("refuses a repeating line and an open status", () => {
		expect(rewrittenCopyLine("- [ ] Water plants 🔁 every day 📅 2026-12-13", "x", TODAY)).toBeNull();
		expect(rewrittenCopyLine("- [x] Water plants 📅 2026-12-16 ✅ 2026-12-13", " ", TODAY)).toBeNull();
	});
});

describe("finishedCopyKeys", () => {
	it("keys every non-repeating line by file, description and reference date", () => {
		const keys = finishedCopyKeys(
			tasks(
				"- [x] Water plants 📅 2026-12-16 ✅ 2026-12-13",
				"- [ ] Water plants 🔁 every day 📅 2026-12-13",
				"- [ ] Buy stamps 📅 2026-12-17",
			),
		);
		expect(keys.has(copyKey("todo.md", "Water plants", "2026-12-16"))).toBe(true);
		expect(keys.has(copyKey("todo.md", "Buy stamps", "2026-12-17"))).toBe(true);
		// The repeating line's own day is a projection, not a copy of one.
		expect(keys.has(copyKey("todo.md", "Water plants", "2026-12-13"))).toBe(false);
		expect(keys.size).toBe(2);
	});
});

describe("isProjectedDay", () => {
	it("separates the repeating line's own day from a projection", () => {
		const repeating = { recurrence: "every day", placement: "2026-12-13" };
		expect(isProjectedDay(repeating, "2026-12-13")).toBe(false);
		expect(isProjectedDay(repeating, "2026-12-16")).toBe(true);
		expect(isProjectedDay({ placement: "2026-12-13" }, "2026-12-16")).toBe(false);
	});
});

describe("findFinishedCopy", () => {
	const parent = "- [ ] Water plants 🔁 every day 📅 2026-12-13";

	it("finds the copy nearest above the repeating line", () => {
		const lines = [
			"- [x] Water plants 📅 2026-12-16 ✅ 2026-12-13",
			"- [x] Water plants 📅 2026-12-15 ✅ 2026-12-13",
			"- [ ] other thing 📅 2026-12-16",
			parent,
		];
		expect(findFinishedCopy(lines, 3, "2026-12-15", DEFAULT_STATUSES)).toBe(1);
		expect(findFinishedCopy(lines, 3, "2026-12-16", DEFAULT_STATUSES)).toBe(0);
	});

	it("finds a copy below the repeating line too, and never a non-finished one", () => {
		const below = [parent, "- [x] Water plants 📅 2026-12-16 ✅ 2026-12-13"];
		expect(findFinishedCopy(below, 0, "2026-12-16", DEFAULT_STATUSES)).toBe(1);
		const open = ["- [ ] Water plants 📅 2026-12-16", parent];
		expect(findFinishedCopy(open, 1, "2026-12-16", DEFAULT_STATUSES)).toBe(-1);
	});

	it("takes the nearest copy when both sides hold one", () => {
		const lines = [
			"- [x] Water plants 📅 2026-12-16 ✅ 2026-12-13",
			"- [ ] other thing 📅 2026-12-16",
			parent,
			"- [x] Water plants 📅 2026-12-16 ✅ 2026-12-14",
		];
		expect(findFinishedCopy(lines, 2, "2026-12-16", DEFAULT_STATUSES)).toBe(3);
		expect(findFinishedCopy(lines, 0, "2026-12-16", DEFAULT_STATUSES)).toBe(-1);
	});

	it("wants the same time of day and the same day", () => {
		const otherTime = ["- [x] 09:00 Water plants 📅 2026-12-16 ✅ 2026-12-13", parent];
		expect(findFinishedCopy(otherTime, 1, "2026-12-16", DEFAULT_STATUSES)).toBe(-1);
		const otherDay = ["- [x] Water plants 📅 2026-12-17 ✅ 2026-12-13", parent];
		expect(findFinishedCopy(otherDay, 1, "2026-12-16", DEFAULT_STATUSES)).toBe(-1);
	});

	it("answers -1 when the line given is not a repeating one", () => {
		const lines = ["- [x] Water plants 📅 2026-12-16 ✅ 2026-12-13", "- [ ] Water plants 📅 2026-12-16"];
		expect(findFinishedCopy(lines, 1, "2026-12-16", DEFAULT_STATUSES)).toBe(-1);
	});

	it("finds the copy of a repeating line that carries a block id", () => {
		const lines = ["- [x] Water plants 📅 2026-12-16 ✅ 2026-12-13", "- [ ] Water plants 🔁 every day 📅 2026-12-13 ^plants"];
		expect(findFinishedCopy(lines, 1, "2026-12-16", DEFAULT_STATUSES)).toBe(0);
	});
});

describe("repeatingParent", () => {
	it("ties a finished copy back to the repeating line its rule reaches", () => {
		const copyTask = task("- [x] Water plants 📅 2026-12-16 ✅ 2026-12-13", 0);
		const parentTask = task("- [ ] Water plants 🔁 every day 📅 2026-12-13", 1);
		expect(repeatingParent([copyTask, parentTask], copyTask)).toBe(parentTask);
	});

	it("does not tie an ordinary finished task to anything", () => {
		const copyTask = task("- [x] Buy stamps 📅 2026-12-16 ✅ 2026-12-13", 0);
		const parentTask = task("- [ ] Water plants 🔁 every day 📅 2026-12-13", 1);
		expect(repeatingParent([copyTask, parentTask], copyTask)).toBeNull();
	});

	it("needs the rule to reach that day, and stays inside one file", () => {
		const copyTask = task("- [x] Water plants 📅 2026-12-17 ✅ 2026-12-13", 0);
		const parentTask = task("- [ ] Water plants 🔁 every week 📅 2026-12-13", 1);
		// Every week from the 13th reaches the 20th, never the 17th.
		expect(repeatingParent([copyTask, parentTask], copyTask)).toBeNull();
		const otherFile = task("- [ ] Water plants 🔁 every day 📅 2026-12-13", 1, "elsewhere.md");
		const nearby = task("- [x] Water plants 📅 2026-12-16 ✅ 2026-12-13", 0);
		expect(repeatingParent([nearby, otherFile], nearby)).toBeNull();
	});

	it("takes a parent below the copy as readily as one above it", () => {
		const parent = task("- [ ] Water plants 🔁 every day 📅 2026-12-15", 44);
		const copyTask = task("- [x] Water plants 📅 2026-12-17 ✅ 2026-12-13", 45);
		expect(repeatingParent([parent, copyTask], copyTask)).toBe(parent);
	});
});

describe("locateTaskLine", () => {
	const raw = "- [ ] Water plants 🔁 every day 📅 2026-12-13";

	it("takes the stored line when its text still matches", () => {
		expect(locateTaskLine(["a", raw, "c"], 1, raw)).toBe(1);
	});

	it("finds the nearest line carrying that text when the note moved it", () => {
		expect(locateTaskLine(["x", raw, "y", raw, "z"], 3, raw)).toBe(3);
		expect(locateTaskLine(["x", raw, "y", raw, "z"], 0, raw)).toBe(1);
	});

	it("answers -1 when the text is gone", () => {
		expect(locateTaskLine(["a", "b"], 0, raw)).toBe(-1);
	});
});

/** The five lines a device test left behind: two open repeating lines (44, 46), a
 *  finished day copy above the repeating line Lam picked (42, 43) and one below it (45). */
const BUG_NOTE = [
	"- [x] Demo: repeats every day #demo  [scheduled:: 2026-12-23] [completion:: 2026-12-13]",
	"- [x] Demo: repeats every day #demo  [scheduled:: 2026-12-24] [completion:: 2026-12-13]",
	"- [ ] Demo: repeats every day #demo  [repeat:: every day]  [scheduled:: 2026-12-15]",
	"- [x] Demo: repeats every day #demo  [scheduled:: 2026-12-17] [completion:: 2026-12-13]",
	"- [ ] Demo: repeats every day #demo  [repeat:: every day]  [scheduled:: 2026-12-14]",
];

describe("removeTappedLine", () => {
	it("removes the tapped line itself, and leaves the other four byte for byte", () => {
		// Line 45, the copy that sits below the repeating line Lam tied it to.
		const removed = removeTappedLine(BUG_NOTE, { line: 3, raw: BUG_NOTE[3] });
		expect(removed).toEqual([BUG_NOTE[0], BUG_NOTE[1], BUG_NOTE[2], BUG_NOTE[4]]);
		// Line 42, the copy that sits above both repeating lines.
		const first = removeTappedLine(BUG_NOTE, { line: 0, raw: BUG_NOTE[0] });
		expect(first).toEqual(BUG_NOTE.slice(1));
	});

	it("takes the stored line when it still matches, and answers null when it is gone", () => {
		expect(removeTappedLine(BUG_NOTE, { line: 3, raw: BUG_NOTE[3] })?.length).toBe(4);
		expect(removeTappedLine(BUG_NOTE, { line: 0, raw: "- [x] not here" })).toBeNull();
	});
});

describe("projections and the copies that replace them", () => {
	const BASE = {
		showDone: true,
		overdueOnToday: false,
		today: TODAY,
		horizonFrom: "2026-12-01",
		horizonTo: "2026-12-31",
	};

	it("does not draw a projected day the note already holds as its own line", () => {
		const index = buildTaskIndex(
			tasks("- [ ] Water plants 🔁 every day 📅 2026-12-13", "- [x] Water plants 📅 2026-12-16 ✅ 2026-12-13"),
			BASE,
		);
		const sixteenth = index.get("2026-12-16") ?? [];
		expect(sixteenth).toHaveLength(1);
		// The row drawn is the copy itself, not the repeating line's projection.
		expect(sixteenth[0].task.recurrence).toBeUndefined();
		expect(sixteenth[0].future).toBe(false);
		expect((index.get("2026-12-17") ?? [])[0].future).toBe(true);
	});

	it("draws only the copy when the repeating line's own day has one", () => {
		const index = buildTaskIndex(
			tasks("- [ ] Water plants 🔁 every day 📅 2026-12-13", "- [x] Water plants 📅 2026-12-13 ✅ 2026-12-13"),
			BASE,
		);
		const own = index.get("2026-12-13") ?? [];
		expect(own).toHaveLength(1);
		expect(own[0].task.recurrence).toBeUndefined();
		expect(own[0].future).toBe(false);
	});

	it("leaves an ordinary task on its own day alone", () => {
		const index = buildTaskIndex(tasks("- [ ] Buy stamps 📅 2026-12-16"), BASE);
		expect((index.get("2026-12-16") ?? [])).toHaveLength(1);
	});

	it("suppresses the copy's day even when the repeating line carries a block id", () => {
		const index = buildTaskIndex(
			tasks("- [ ] Water plants 🔁 every day 📅 2026-12-13 ^plants", "- [x] Water plants 📅 2026-12-16 ✅ 2026-12-13"),
			BASE,
		);
		const sixteenth = index.get("2026-12-16") ?? [];
		expect(sixteenth).toHaveLength(1);
		expect(sixteenth[0].task.recurrence).toBeUndefined();
	});

	it("projects from the reference date, so a due+scheduled repeat keeps its days", () => {
		const index = buildTaskIndex(
			tasks("- [ ] Report 🔁 every 2 days ⏳ 2026-12-15 📅 2026-12-16"),
			{ ...BASE, overdueOnToday: true },
		);
		// The line itself sits on ⏳, its next occurrences count from 📅.
		expect(index.get("2026-12-15")?.[0].future).toBe(false);
		expect(index.get("2026-12-18")?.[0].future).toBe(true);
		expect(index.get("2026-12-17")).toBeUndefined();
	});
});

describe("the copy's notation (0.6.31)", () => {
	it("writes a Dataview line in Dataview, two spaces before the first field", () => {
		expect(copy("- [ ] Water plants [repeat:: every day] [due:: 2026-12-13]", "2026-12-16")).toBe(
			"- [x] Water plants  [due:: 2026-12-16]  [completion:: 2026-12-13]",
		);
	});

	it("writes a cancelled Dataview copy with [cancelled:: …]", () => {
		expect(copy("- [ ] Water plants [repeat:: every week] [due:: 2026-12-13]", "2026-12-16", "-")).toBe(
			"- [-] Water plants  [due:: 2026-12-16]  [cancelled:: 2026-12-13]",
		);
	});

	it("keeps the rule's other dates their distance, in Dataview", () => {
		const line = "- [ ] Review [repeat:: every week] [scheduled:: 2026-12-10] [due:: 2026-12-13]";
		expect(copy(line, "2026-12-20")).toBe(
			"- [x] Review  [scheduled:: 2026-12-17]  [due:: 2026-12-20]  [completion:: 2026-12-13]",
		);
	});

	it("writes an emoji line in emoji, so an old note is untouched", () => {
		expect(copy("- [ ] Water plants 🔁 every day 📅 2026-12-13", "2026-12-16")).toBe(
			"- [x] Water plants 📅 2026-12-16 ✅ 2026-12-13",
		);
	});

	it("picks the notation of the first field on a mixed line", () => {
		// A Dataview field anywhere means the whole line is written the Dataview way,
		// and the copy still carries no rule.
		expect(copy("- [ ] Water plants 🔁 every day [due:: 2026-12-13]", "2026-12-16")).toBe(
			"- [x] Water plants  [due:: 2026-12-16]  [completion:: 2026-12-13]",
		);
	});

	it("falls back to the configured notation for a line with no fields", () => {
		expect(writtenFormat({ format: null })).toBe("emoji");
		expect(writtenFormat({ format: null }, "dataview")).toBe("dataview");
		expect(writtenFormat({ format: "dataview" }, "emoji")).toBe("dataview");
	});

	it("rewrites a finished Dataview copy in Dataview", () => {
		const copyLine = "- [x] Review  [due:: 2026-12-13] [completion:: 2026-12-01]";
		expect(rewrittenCopyLine(copyLine, "-", "2026-12-14")).toBe(
			"- [-] Review  [due:: 2026-12-13]  [cancelled:: 2026-12-14]",
		);
		expect(rewrittenCopyLine(copyLine, "x", "2026-12-14")).toBe(
			"- [x] Review  [due:: 2026-12-13]  [completion:: 2026-12-14]",
		);
	});
});

describe("a repeat always gets its next occurrence (0.6.31)", () => {
	/** The lines Lam writes when Tasks handed back only the done line. */
	function complete(
		source: string,
		result: string,
		day = TODAY,
		nextLineBelow = false,
	): CompletedRepeat {
		return completeRepeatingTask({
			result,
			source,
			day,
			nextLineBelow,
			statuses: DEFAULT_STATUSES,
		});
	}

	it("writes a daily Dataview repeat's next line", () => {
		expect(
			complete(
				"- [ ] Water plants [repeat:: every day] [due:: 2026-12-13]",
				"- [x] Water plants  [due:: 2026-12-13]  [completion:: 2026-12-13]",
			),
		).toEqual({
			unparsed: false,
			lines: [
				"- [ ] Water plants  [repeat:: every day]  [due:: 2026-12-14]",
				"- [x] Water plants  [due:: 2026-12-13]  [completion:: 2026-12-13]",
			],
		});
	});

	it("writes an emoji repeat's next line, and stamps the done line it was given", () => {
		expect(complete("- [ ] Water plants 🔁 every day 📅 2026-12-13", "- [x] Water plants 🔁 every day 📅 2026-12-13"))
			.toEqual({
				unparsed: false,
				lines: [
					"- [ ] Water plants 🔁 every day 📅 2026-12-14",
					"- [x] Water plants 🔁 every day 📅 2026-12-13 ✅ 2026-12-13",
				],
			});
	});

	it("takes the next day the rule names, not the next day", () => {
		expect(
			complete(
				"- [ ] Gym 🔁 every week on Monday and Wednesday 📅 2026-12-14",
				"- [x] Gym 🔁 every week on Monday and Wednesday 📅 2026-12-14 ✅ 2026-12-14",
				"2026-12-14",
			).lines[0],
		).toBe("- [ ] Gym 🔁 every week on Monday and Wednesday 📅 2026-12-16");
	});

	it("keeps a monthly rule on its own day of the month", () => {
		expect(
			complete(
				"- [ ] Pay rent [repeat:: every month on the 15th] [due:: 2026-12-15]",
				"- [x] Pay rent  [due:: 2026-12-15] [completion:: 2026-12-15]",
				"2026-12-15",
			).lines[0],
		).toBe("- [ ] Pay rent  [repeat:: every month on the 15th]  [due:: 2027-01-15]");
	});

	it("counts `when done` from the day it was ticked", () => {
		expect(nextOccurrenceDate({ recurrence: "every week when done", due: "2026-12-10" }, TODAY)).toBe("2026-12-20");
		expect(nextOccurrenceDate({ recurrence: "every week When Done", due: "2026-12-10" }, TODAY)).toBe("2026-12-20");
		const done = complete(
			"- [ ] Water [repeat:: every week when done] [due:: 2026-12-10]",
			"- [x] Water  [due:: 2026-12-10] [completion:: 2026-12-13]",
		);
		expect(done.lines[0]).toBe("- [ ] Water  [repeat:: every week when done]  [due:: 2026-12-20]");
	});

	it("keeps the other dates their distance from the reference date", () => {
		const done = complete(
			"- [ ] Review [repeat:: every day] [scheduled:: 2026-12-10] [due:: 2026-12-13]",
			"- [x] Review  [scheduled:: 2026-12-10] [due:: 2026-12-13] [completion:: 2026-12-13]",
		);
		// due moves one day on, so scheduled — three days before it — moves too.
		expect(done.lines[0]).toBe(
			"- [ ] Review  [repeat:: every day]  [scheduled:: 2026-12-11]  [due:: 2026-12-14]",
		);
	});

	it("puts the new line below the done one when Tasks says so", () => {
		const done = complete(
			"- [ ] Water plants [repeat:: every day] [due:: 2026-12-13]",
			"- [x] Water plants  [due:: 2026-12-13]  [completion:: 2026-12-13]",
			TODAY,
			true,
		);
		expect(done.lines).toEqual([
			"- [x] Water plants  [due:: 2026-12-13]  [completion:: 2026-12-13]",
			"- [ ] Water plants  [repeat:: every day]  [due:: 2026-12-14]",
		]);
	});

	it("leaves Tasks' own answer alone when it wrote the next line", () => {
		expect(
			complete(
				"- [ ] Water plants [repeat:: every day] [due:: 2026-12-13]",
				"- [x] Water plants  [due:: 2026-12-13] [completion:: 2026-12-13] [repeat:: every day]\n- [ ] Water plants  [due:: 2026-12-14] [repeat:: every day]",
			),
		).toEqual({ unparsed: false, lines: [] });
	});

	it("invents nothing when the rule cannot be read", () => {
		expect(
			complete(
				"- [ ] Water plants [repeat:: every so often] [due:: 2026-12-13]",
				"- [x] Water plants  [due:: 2026-12-13]  [completion:: 2026-12-13]",
			),
		).toEqual({ unparsed: true, lines: [] });
		expect(
			complete("- [ ] Water plants 🔁 every so often 📅 2026-12-13", "- [x] Water plants 🔁 every so often 📅 2026-12-13"),
		).toEqual({ unparsed: true, lines: [] });
	});

	it("does nothing at all for a line that does not repeat", () => {
		expect(complete("- [ ] Buy milk 📅 2026-12-13", "- [x] Buy milk 📅 2026-12-13")).toEqual({
			unparsed: false,
			lines: [],
		});
	});
});

describe("undoing a completed repeat (0.6.34)", () => {
	/** Undo the done line at `index`, re-opening it with the plain Todo status. */
	function undo(lines: string[], index: number): string[] | null {
		return undoCompletedRepeat({ lines, index, symbol: " ", statuses: DEFAULT_STATUSES, today: TODAY });
	}

	// What completing a line writes: the done line keeping the rule, and the next
	// open occurrence — above it by default, below it on `recurrenceOnNextLine`.
	const OPEN_DAILY_DV = "- [ ] Water plants  [repeat:: every day]  [due:: 2026-12-13]";
	const DONE_DAILY_DV = "- [x] Water plants  [repeat:: every day]  [due:: 2026-12-13]  [completion:: 2026-12-13]";
	const NEXT_DAILY_DV = "- [ ] Water plants  [repeat:: every day]  [due:: 2026-12-14]";
	const OPEN_DAILY_EMOJI = "- [ ] Water plants 🔁 every day 📅 2026-12-13";
	const DONE_DAILY_EMOJI = "- [x] Water plants 🔁 every day 📅 2026-12-13 ✅ 2026-12-13";
	const NEXT_DAILY_EMOJI = "- [ ] Water plants 🔁 every day 📅 2026-12-14";

	it("round-trips a daily Dataview repeat with the next line above", () => {
		expect(undo([NEXT_DAILY_DV, DONE_DAILY_DV], 1)).toEqual([OPEN_DAILY_DV]);
	});

	it("round-trips a daily Emoji repeat with the next line below", () => {
		expect(undo([DONE_DAILY_EMOJI, NEXT_DAILY_EMOJI], 0)).toEqual([OPEN_DAILY_EMOJI]);
	});

	it("leaves a neighbour that is not that occurrence alone", () => {
		// A different day, a different rule, a different text: none of them is the
		// line completing this one wrote.
		const elsewhere = "- [ ] Water plants  [repeat:: every day]  [due:: 2026-12-15]";
		expect(undo([elsewhere, DONE_DAILY_DV], 1)).toEqual([elsewhere, OPEN_DAILY_DV]);
		const otherRule = "- [ ] Water plants  [repeat:: every week]  [due:: 2026-12-14]";
		expect(undo([otherRule, DONE_DAILY_DV], 1)).toEqual([otherRule, OPEN_DAILY_DV]);
		const otherText = "- [ ] Water the plants  [repeat:: every day]  [due:: 2026-12-14]";
		expect(undo([otherText, DONE_DAILY_DV], 1)).toEqual([otherText, OPEN_DAILY_DV]);
	});

	it("skips nothing: a matching line one further away is not the successor", () => {
		const between = "- [ ] Buy stamps 📅 2026-12-14";
		expect(undo([NEXT_DAILY_EMOJI, between, DONE_DAILY_EMOJI], 2)).toEqual([NEXT_DAILY_EMOJI, between, OPEN_DAILY_EMOJI]);
	});

	it("counts a `when done` rule from the line's completion date", () => {
		const done = "- [x] Water  [repeat:: every week when done]  [due:: 2026-12-10]  [completion:: 2026-12-13]";
		const next = "- [ ] Water  [repeat:: every week when done]  [due:: 2026-12-20]";
		expect(undo([done, next], 0)).toEqual(["- [ ] Water  [repeat:: every week when done]  [due:: 2026-12-10]"]);
	});

	it("re-opens without a successor when completing wrote none", () => {
		expect(undo([DONE_DAILY_EMOJI], 0)).toEqual([OPEN_DAILY_EMOJI]);
	});

	it("refuses a line that is not a finished repeating one", () => {
		expect(undo([OPEN_DAILY_EMOJI, NEXT_DAILY_EMOJI], 0)).toBeNull();
		expect(undo(["- [x] Buy stamps 📅 2026-12-13 ✅ 2026-12-13"], 0)).toBeNull();
	});
});

describe("an emoji survives the copies", () => {
	it("stays on a repeating task's day copy", () => {
		expect(copy("- [ ] Water plants 🔁 every day 📅 2026-12-13 [icon:: 🎂] 📅 2026-12-13", "2026-12-15")).toBe(
			"- [x] Water plants 📅 2026-12-15 ✅ 2026-12-13 [icon:: 🎂]",
		);
	});

	it("stays on the next occurrence", () => {
		const source = "- [ ] Water plants 🔁 every day 📅 2026-12-13 [icon:: 🎂]";
		const lines = completeRepeatingTask({
			// What Tasks hands back: the icon is part of the text it keeps.
			result: "- [x] Water plants 📅 2026-12-13 [icon:: 🎂]",
			source,
			day: TODAY,
			nextLineBelow: true,
			statuses: DEFAULT_STATUSES,
		}).lines;
		expect(lines).toHaveLength(2);
		expect(lines[0]).toContain("[icon:: 🎂]");
		expect(lines[1]).toContain("[icon:: 🎂]");
		expect(lines[1]).toContain("📅 2026-12-14");
	});
});
