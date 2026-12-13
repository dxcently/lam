import { describe, expect, it } from "vitest";
import {
	dayDistanceLabel,
	dayHeadingSeparator,
	highPriorityTasks,
	isHighPriority,
	isWithinWarningWindow,
	priorityMark,
	taskLateLabel,
} from "./agenda";
import { buildTaskIndex } from "./model";
import { makeTask } from "./tasks";
import { normaliseStatuses } from "./statuses";
import type { VaultTask } from "./types";

const TODAY = "2026-01-10";

function task(line: string, statuses = normaliseStatuses(undefined)): VaultTask {
	return makeTask("notes/todo.md", 0, line, statuses)!;
}

function late(line: string, today = TODAY, future = false) {
	return taskLateLabel({ task: task(line), future }, today);
}

describe("priorityMark", () => {
	it("draws both top priorities as arrows pointing up, in colour", () => {
		expect(priorityMark("highest")).toEqual({
			icon: "chevrons-up",
			tone: "late",
			label: "Highest priority",
		});
		expect(priorityMark("high")).toEqual({ icon: "chevron-up", tone: "warn", label: "High priority" });
	});

	it("points down, muted, for the two lowest", () => {
		expect(priorityMark("low")).toEqual({ icon: "chevron-down", tone: "muted", label: "Low priority" });
		expect(priorityMark("lowest")).toEqual({
			icon: "chevrons-down",
			tone: "muted",
			label: "Lowest priority",
		});
	});

	it("is a single muted chevron for medium — below it, one more", () => {
		expect(priorityMark("medium")).toEqual({
			icon: "chevron-up",
			tone: "muted",
			label: "Medium priority",
		});
	});

	it("is nothing at all with no priority", () => {
		expect(priorityMark(undefined)).toBeNull();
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

describe("taskLateLabel", () => {
	it("says N d. late for an overdue task", () => {
		expect(late("- [ ] call 📅 2026-01-07")).toBe("3 d. late");
		expect(late("- [ ] call 📅 2026-01-09")).toBe("1 d. late");
	});

	it("says nothing for a task due today or later", () => {
		expect(late("- [ ] call 📅 2026-01-10")).toBeNull();
		expect(late("- [ ] call 📅 2026-01-12")).toBeNull();
	});

	it("says nothing for a scheduled date, whether past, today or ahead", () => {
		expect(late("- [ ] call ⏳ 2026-01-07")).toBeNull();
		expect(late("- [ ] call ⏳ 2026-01-10")).toBeNull();
		expect(late("- [ ] call ⏳ 2026-01-20")).toBeNull();
	});

	it("reads a past 📅 even beside a ⏳ date, and never a ⏳ alone", () => {
		expect(late("- [ ] call ⏳ 2026-01-07 📅 2026-01-08")).toBe("2 d. late");
		expect(late("- [ ] call ⏳ 2026-01-07 📅 2026-02-20")).toBeNull();
	});

	it("says nothing for a finished task, however late it is", () => {
		expect(late("- [x] call 📅 2026-01-07")).toBeNull();
		expect(late("- [-] call 📅 2026-01-07")).toBeNull();
	});

	it("says nothing for a projected future occurrence, whatever the real line says", () => {
		expect(late("- [ ] call 📅 2026-01-07", TODAY, true)).toBeNull();
	});

	it("still labels the real line of a repeating task", () => {
		const repeating = "- [ ] water the plants 📅 2026-01-07 🔁 every week";
		expect(late(repeating)).toBe("3 d. late");
		expect(late(repeating, TODAY, true)).toBeNull();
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

describe("a task appears only under its own day", () => {
	const options = {
		showDone: false,
		overdueOnToday: true,
		today: TODAY,
		horizonFrom: "2025-12-01",
		horizonTo: "2026-03-01",
	};

	it("leaves a task due in the coming days out of today's rows", () => {
		const due = task("- [ ] report 📅 2026-01-12");
		const index = buildTaskIndex([due], options);
		expect(index.get("2026-01-12")?.map((i) => i.date)).toEqual(["2026-01-12"]);
		expect(index.get(TODAY) ?? []).toEqual([]);
	});

	it("leaves a scheduled or a distant task out of today too", () => {
		const scheduled = task("- [ ] report ⏳ 2026-01-11 📅 2026-01-12");
		const distant = task("- [ ] later 📅 2026-03-01");
		const index = buildTaskIndex([scheduled, distant], options);
		expect(index.get(TODAY) ?? []).toEqual([]);
	});

	it("still pulls an overdue task onto today, once", () => {
		const task1 = task("- [ ] carry over 📅 2026-01-05");
		const index = buildTaskIndex([task1], options);
		expect(index.get("2026-01-05")).toHaveLength(1);
		expect(index.get(TODAY)).toHaveLength(1);
	});

	it("repeats nothing: a repeating task keeps its own days", () => {
		const index = buildTaskIndex([task("- [ ] water 📅 2026-01-08 🔁 every day")], options);
		expect(index.get(TODAY)?.map((i) => i.date)).toEqual([TODAY]);
		expect(index.get("2026-01-12")?.map((i) => i.date)).toEqual(["2026-01-12"]);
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
