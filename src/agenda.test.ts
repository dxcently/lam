import { describe, expect, it } from "vitest";
import {
	dayDistanceLabel,
	dayHeadingSeparator,
	hasDeadlineWarning,
	highPriorityTasks,
	isHighPriority,
	isWithinWarningWindow,
	priorityLetter,
	taskWhenLabel,
} from "./agenda";
import { buildTaskIndex } from "./model";
import { makeTask } from "./tasks";
import { normaliseStatuses } from "./statuses";
import type { VaultTask } from "./types";

const TODAY = "2026-01-10";

function task(line: string, statuses = normaliseStatuses(undefined)): VaultTask {
	return makeTask("notes/todo.md", 0, line, statuses)!;
}

/**
 * The label the row would draw for one occurrence of `line`: the real line unless
 * `future` says it is a projected 🔁 copy. Every label test below goes through
 * this, so a change to what an occurrence is never has to be threaded through
 * each call by hand.
 */
function when(line: string, today = TODAY, warningDays = 3, future = false) {
	return taskWhenLabel({ task: task(line), future }, today, warningDays);
}

describe("priorityLetter", () => {
	it("collapses the five emoji to Org's three letters", () => {
		expect(priorityLetter("highest")).toBe("[A]");
		expect(priorityLetter("high")).toBe("[A]");
		expect(priorityLetter("medium")).toBe("[B]");
		expect(priorityLetter("low")).toBe("[C]");
		expect(priorityLetter("lowest")).toBe("[C]");
	});

	it("is empty with no priority", () => {
		expect(priorityLetter(undefined)).toBeNull();
	});
});

describe("isHighPriority", () => {
	it("is 🔺 and ⏫ only", () => {
		expect(isHighPriority(task("- [ ] a 🔺 📅 2026-01-10"))).toBe(true);
		expect(isHighPriority(task("- [ ] a ⏫ 📅 2026-01-10"))).toBe(true);
		expect(isHighPriority(task("- [ ] a 🔼 📅 2026-01-10"))).toBe(false);
		expect(isHighPriority(task("- [ ] a 📅 2026-01-10"))).toBe(false);
	});
});

describe("taskWhenLabel", () => {
	it("says Sched. for a task placed on today by its ⏳ date", () => {
		expect(when("- [ ] call ⏳ 2026-01-10", TODAY, 3)).toEqual({ text: "Sched.", kind: "sched" });
	});

	it("says Due today for a task due today", () => {
		expect(when("- [ ] call 📅 2026-01-10", TODAY, 3)).toEqual({ text: "Due today", kind: "due" });
	});

	it("says In N d. for a deadline inside the warning window", () => {
		expect(when("- [ ] call 📅 2026-01-12", TODAY, 3)).toEqual({ text: "In 2 d.", kind: "soon" });
	});

	it("says nothing for a deadline outside the window", () => {
		expect(when("- [ ] call 📅 2026-01-20", TODAY, 3)).toBeNull();
	});

	it("says nothing when the warning is switched off", () => {
		expect(when("- [ ] call 📅 2026-01-12", TODAY, 0)).toBeNull();
	});

	it("says N d. late, as an error, for an overdue task", () => {
		expect(when("- [ ] call 📅 2026-01-07", TODAY, 3)).toEqual({ text: "3 d. late", kind: "late" });
	});

	/* 0.6.12: a ⏳ date in the past is said out loud, in the warning colour. */
	it("says Sched. N d. ago for a scheduled date in the past", () => {
		expect(when("- [ ] call ⏳ 2026-01-07", TODAY, 3)).toEqual({
			text: "Sched. 3 d. ago",
			kind: "sched-late",
		});
		expect(when("- [ ] call ⏳ 2026-01-09", TODAY, 3)).toEqual({
			text: "Sched. 1 d. ago",
			kind: "sched-late",
		});
	});

	it("says it when the 📅 date is still ahead", () => {
		expect(when("- [ ] call ⏳ 2026-01-07 📅 2026-02-20", TODAY, 3)).toEqual({
			text: "Sched. 3 d. ago",
			kind: "sched-late",
		});
	});

	it("lets an overdue 📅 win over a past ⏳ — the deadline, in red", () => {
		expect(when("- [ ] call ⏳ 2026-01-07 📅 2026-01-08", TODAY, 3)).toEqual({
			text: "2 d. late",
			kind: "late",
		});
	});

	it("says nothing for a scheduled date still ahead", () => {
		expect(when("- [ ] call ⏳ 2026-01-20", TODAY, 3)).toBeNull();
	});

	it("says nothing for a finished task, however late it is", () => {
		expect(when("- [x] call ⏳ 2026-01-01", TODAY, 3)).toBeNull();
	});

	it("names a custom status when there is no date label", () => {
		const statuses = normaliseStatuses({
			customStatuses: [{ symbol: "w", name: "Waiting", nextStatusSymbol: "x", type: "IN_PROGRESS" }],
		});
		const waiting = task("- [w] call 📅 2026-01-20", statuses);
		expect(taskWhenLabel({ task: waiting }, TODAY, 3)).toEqual({ text: "Waiting", kind: "status" });
	});

	it("does not name a core status, which would be noise beside the title", () => {
		expect(when("- [/] call 📅 2026-01-20", TODAY, 3)).toBeNull();
	});

	it("says nothing for a finished task", () => {
		expect(when("- [x] call 📅 2026-01-07", TODAY, 3)).toBeNull();
		expect(when("- [-] call 📅 2026-01-07", TODAY, 3)).toBeNull();
	});

	// A projected 🔁 occurrence is a COPY of the line, drawn on a future day. The
	// labels are about the real line — "In 3 d.", "3 d. late" — so a copy must not
	// borrow one: the 6 January copy of a task due on the 10th is not "In 3 d.", it
	// is simply a Tuesday in the series.
	it("says nothing for a projected future occurrence, whatever the real line says", () => {
		expect(when("- [ ] call 📅 2026-01-12", TODAY, 3, true)).toBeNull();
		expect(when("- [ ] call 📅 2026-01-10", TODAY, 3, true)).toBeNull();
		expect(when("- [ ] call 📅 2026-01-07", TODAY, 3, true)).toBeNull();
		expect(when("- [ ] call ⏳ 2026-01-07", TODAY, 3, true)).toBeNull();
		expect(when("- [ ] call ⏳ 2026-01-10", TODAY, 3, true)).toBeNull();
	});

	it("still labels the real line of a repeating task", () => {
		const repeating = "- [ ] water the plants 📅 2026-01-10 🔁 every week";
		expect(when(repeating, TODAY, 3)).toEqual({ text: "Due today", kind: "due" });
		expect(when(repeating, TODAY, 3, true)).toBeNull();
	});
});

describe("isWithinWarningWindow", () => {
	it("holds today and the days inside the window", () => {
		expect(isWithinWarningWindow(TODAY, TODAY, 3)).toBe(true);
		expect(isWithinWarningWindow("2026-01-11", TODAY, 3)).toBe(true);
		expect(isWithinWarningWindow("2026-01-13", TODAY, 3)).toBe(true);
	});

	it("excludes the day after the window, and every day of the past", () => {
		expect(isWithinWarningWindow("2026-01-14", TODAY, 3)).toBe(false);
		expect(isWithinWarningWindow("2026-01-09", TODAY, 3)).toBe(false);
		expect(isWithinWarningWindow("2025-12-01", TODAY, 30)).toBe(false);
	});

	it("holds nothing when the warning is switched off", () => {
		expect(isWithinWarningWindow(TODAY, TODAY, 0)).toBe(false);
		expect(isWithinWarningWindow("2026-01-11", TODAY, 0)).toBe(false);
	});

	it("agrees with the deadline warning about a due date, day for day", () => {
		const due = (date: string): VaultTask => task(`- [ ] call 📅 ${date}`);
		for (const date of ["2026-01-09", "2026-01-10", "2026-01-11", "2026-01-13", "2026-01-14"]) {
			// The warning is about days AFTER today, and skips today's own tasks.
			const warned = hasDeadlineWarning(due(date), TODAY, 3);
			const inside = isWithinWarningWindow(date, TODAY, 3);
			expect(warned).toBe(inside && date !== TODAY);
		}
	});
});

describe("dayDistanceLabel", () => {
	it("says nothing on the day itself, which says Today", () => {
		expect(dayDistanceLabel(TODAY, TODAY)).toBeNull();
	});

	it("says tomorrow for one day ahead", () => {
		expect(dayDistanceLabel("2026-01-11", TODAY)).toBe("tomorrow");
	});

	it("counts the days ahead", () => {
		expect(dayDistanceLabel("2026-01-13", TODAY)).toBe("in 3 d.");
		expect(dayDistanceLabel("2026-01-12", TODAY)).toBe("in 2 d.");
		expect(dayDistanceLabel("2026-02-09", TODAY)).toBe("in 30 d.");
	});

	it("counts backwards too, for a day that has passed", () => {
		expect(dayDistanceLabel("2026-01-09", TODAY)).toBe("1 d. ago");
		expect(dayDistanceLabel("2026-01-04", TODAY)).toBe("6 d. ago");
	});
});

describe("dayHeadingSeparator", () => {
	// One character for every day heading (0.6.21): the distance, the week number,
	// the day of the year and the word "Today" all open with it, so today's
	// heading cannot go back to being "Sunday, 13 December 2026 Today".
	it("is a middle dot and a space", () => {
		expect(dayHeadingSeparator()).toBe("· ");
	});

	it("brings the space a plain label needs before it", () => {
		expect(dayHeadingSeparator(" ")).toBe(" · ");
	});

	it("reads as the suffix a heading's words follow", () => {
		expect(`${dayHeadingSeparator()}in 3 d.`).toBe("· in 3 d.");
		expect(`${dayHeadingSeparator()}W50`).toBe("· W50");
		expect(`${dayHeadingSeparator()}Today`).toBe("· Today");
	});
});

describe("hasDeadlineWarning", () => {
	it("warns for an unscheduled task due inside the window", () => {
		expect(hasDeadlineWarning(task("- [ ] call 📅 2026-01-12"), TODAY, 3)).toBe(true);
	});

	it("does not warn for a scheduled task — it already has its own day", () => {
		expect(hasDeadlineWarning(task("- [ ] call ⏳ 2026-01-11 📅 2026-01-12"), TODAY, 3)).toBe(false);
	});

	it("does not warn on the due day itself, which is already today's", () => {
		expect(hasDeadlineWarning(task("- [ ] call 📅 2026-01-10"), TODAY, 3)).toBe(false);
	});

	it("does not warn for an overdue or a distant task", () => {
		expect(hasDeadlineWarning(task("- [ ] call 📅 2026-01-09"), TODAY, 3)).toBe(false);
		expect(hasDeadlineWarning(task("- [ ] call 📅 2026-02-09"), TODAY, 3)).toBe(false);
	});

	it("does not warn for a finished task, or with the warning off", () => {
		expect(hasDeadlineWarning(task("- [x] call 📅 2026-01-12"), TODAY, 3)).toBe(false);
		expect(hasDeadlineWarning(task("- [ ] call 📅 2026-01-12"), TODAY, 0)).toBe(false);
	});
});

describe("deadline warning placement", () => {
	const options = {
		showDone: false,
		overdueOnToday: true,
		today: TODAY,
		horizonFrom: "2025-12-01",
		horizonTo: "2026-03-01",
		warningDays: 3,
	};

	it("puts a soon-due unscheduled task under today as well", () => {
		const due = task("- [ ] report 📅 2026-01-12");
		const index = buildTaskIndex([due], options);
		expect(index.get("2026-01-12")?.map((i) => i.date)).toEqual(["2026-01-12"]);
		const today = index.get(TODAY) ?? [];
		expect(today).toHaveLength(1);
		expect(today[0].deadline).toBe(true);
		expect(today[0].overdue).toBe(false);
	});

	it("leaves a scheduled or distant task where it is", () => {
		const scheduled = task("- [ ] report ⏳ 2026-01-11 📅 2026-01-12");
		const distant = task("- [ ] later 📅 2026-03-01");
		const index = buildTaskIndex([scheduled, distant], options);
		expect(index.get(TODAY) ?? []).toEqual([]);
	});

	it("does not list a task twice on one day", () => {
		// Overdue AND due inside the window: one row, not two.
		const task1 = task("- [ ] carry over ⏳ 2026-01-05 📅 2026-01-12");
		const index = buildTaskIndex([task1], options);
		expect(index.get(TODAY)).toHaveLength(1);

		// A task placed on today whose 📅 is inside the window is already today's.
		const here = task("- [ ] here ⏳ 2026-01-10 📅 2026-01-12");
		expect(buildTaskIndex([here], options).get(TODAY)).toHaveLength(1);
	});
});

describe("highPriorityTasks", () => {
	it("picks open 🔺/⏫ tasks dated today or earlier, or due soon", () => {
		const tasks = [
			task("- [ ] overdue 🔺 ⏳ 2026-01-08"),
			task("- [ ] today ⏫ 📅 2026-01-10"),
			task("- [ ] soon 🔺 📅 2026-01-12"),
			task("- [ ] later 🔺 📅 2026-02-01"),
			task("- [ ] medium 🔼 📅 2026-01-10"),
			task("- [ ] done ⏫ 📅 2026-01-10 ✅ 2026-01-10"),
			task("- [-] cancelled ⏫ 📅 2026-01-10"),
			task("- [/] doing ⏫ 📅 2026-01-10"),
		];
		const picked = highPriorityTasks(tasks, TODAY, 3);
		expect(picked.map((p) => `${p.statusSymbol}:${p.text}`)).toEqual([
			" :overdue",
			" :soon",
			"/:doing",
			" :today",
		]);
	});

	it("lists a task once however many reasons apply", () => {
		const tasks = [task("- [ ] both 🔺 ⏳ 2026-01-05 📅 2026-01-11"), task("- [ ] both 🔺 ⏳ 2026-01-05 📅 2026-01-11")];
		expect(highPriorityTasks(tasks, TODAY, 3)).toHaveLength(1);
	});

	it("is empty with no warning window and nothing dated today", () => {
		expect(highPriorityTasks([task("- [ ] later 🔺 📅 2026-01-12")], TODAY, 0)).toEqual([]);
	});
});
