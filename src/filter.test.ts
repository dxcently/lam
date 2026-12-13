import { describe, expect, it } from "vitest";
import {
	dayInWhen,
	eventPasses,
	filterIsActive,
	filterSlice,
	listFilter,
	NEXT_DAYS,
	overdueInstances,
	taskOverdue,
	taskPasses,
	WHEN_OPTIONS,
	type ListFilter,
	type WhenFilter,
} from "./filter";
import type { DaySlice } from "./model";
import { makeTask } from "./tasks";
import type { CalendarEvent, LamData, TaskInstance, VaultTask } from "./types";

const TODAY = "2026-01-07"; // a Wednesday

/** The stored settings at their defaults — `settings.ts` imports Obsidian, so
 * the fixture is spelled out here (only the fields these rules read). */
function defaults(): LamData {
	return {
		sources: ["Calendar"],
		ownCalendarFolder: "",
		calendars: {},
		servers: [],
		cache: {},
		publishServer: "",
		publishPath: "",
		publishTasks: true,
		published: {},
		doneEvents: {},
		weekStart: 1,
		markerStyle: "dots",
		hourHeight: 44,
		showWeekNumbers: false,
		showDayNumbers: false,
		showEvents: true,
		showOpen: true,
		showDone: false,
		overdueOnToday: true,
		deadlineWarningDays: 3,
		upcomingRangeDays: 14,
		excludedFolders: [],
	};
}

function event(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
	return {
		uid: "e",
		title: "Event",
		allDay: false,
		start: `${TODAY}T09:00`,
		end: `${TODAY}T10:00`,
		location: "",
		description: "",
		calendarPath: "Calendar/Personal.ics",
		calendarName: "Personal",
		color: "#4f7cff",
		source: "vault",
		...overrides,
	};
}

function task(line: string): VaultTask {
	const parsed = makeTask("Notes/Todo.md", 0, line);
	if (!parsed) throw new Error(`unparsable task: ${line}`);
	return parsed;
}

function instance(task: VaultTask, date = task.placement, overdue = false): TaskInstance {
	return { date, task, future: false, overdue };
}

function filter(overrides: Partial<ListFilter> = {}): ListFilter {
	return { when: "all", open: true, done: false, today: TODAY, weekStart: 1, ...overrides };
}

function slice(overrides: Partial<DaySlice> = {}): DaySlice {
	return { day: TODAY, allDay: [], timed: [], tasks: [], ...overrides };
}

describe("the When options are the five the menu draws", () => {
	it("lists them in order, All first", () => {
		expect(WHEN_OPTIONS.map((option) => option.value)).toEqual(["all", "today", "week", "next7", "overdue"]);
		expect(WHEN_OPTIONS.map((option) => option.label)).toEqual([
			"All",
			"Today",
			"This week",
			"Next 7 days",
			"Overdue",
		]);
	});
});

describe("dayInWhen", () => {
	it("All reaches every day", () => {
		for (const day of ["2025-12-01", TODAY, "2027-06-30"]) {
			expect(dayInWhen("all", day, TODAY, 1)).toBe(true);
		}
	});

	it("Today is that one day", () => {
		expect(dayInWhen("today", TODAY, TODAY, 1)).toBe(true);
		expect(dayInWhen("today", "2026-01-08", TODAY, 1)).toBe(false);
		expect(dayInWhen("today", "2026-01-06", TODAY, 1)).toBe(false);
	});

	it("This week follows the week-start setting", () => {
		// Monday-first: Mon 5th … Sun 11th.
		expect(dayInWhen("week", "2026-01-05", TODAY, 1)).toBe(true);
		expect(dayInWhen("week", "2026-01-11", TODAY, 1)).toBe(true);
		expect(dayInWhen("week", "2026-01-04", TODAY, 1)).toBe(false);
		expect(dayInWhen("week", "2026-01-12", TODAY, 1)).toBe(false);
		// Sunday-first: Sun 4th … Sat 10th.
		expect(dayInWhen("week", "2026-01-04", TODAY, 0)).toBe(true);
		expect(dayInWhen("week", "2026-01-10", TODAY, 0)).toBe(true);
		expect(dayInWhen("week", "2026-01-11", TODAY, 0)).toBe(false);
	});

	it("Next 7 days is today and the six after it — never the past", () => {
		expect(NEXT_DAYS).toBe(7);
		expect(dayInWhen("next7", TODAY, TODAY, 1)).toBe(true);
		expect(dayInWhen("next7", "2026-01-13", TODAY, 1)).toBe(true);
		expect(dayInWhen("next7", "2026-01-14", TODAY, 1)).toBe(false);
		expect(dayInWhen("next7", "2026-01-06", TODAY, 1)).toBe(false);
	});

	it("Overdue is the day its items are shown on — today", () => {
		expect(dayInWhen("overdue", TODAY, TODAY, 1)).toBe(true);
		expect(dayInWhen("overdue", "2026-01-06", TODAY, 1)).toBe(false);
	});
});

describe("the overdue definition", () => {
	it("is an open task placed before today", () => {
		expect(taskOverdue(instance(task("- [ ] Pay rent 📅 2026-01-05"), TODAY), TODAY)).toBe(true);
		expect(taskOverdue(instance(task("- [ ] Pay rent 📅 2026-01-07"), TODAY), TODAY)).toBe(false);
		expect(taskOverdue(instance(task("- [ ] Pay rent 📅 2026-01-09"), TODAY), TODAY)).toBe(false);
	});

	it("reads the ⏳ placement, and a 📅 due date later than it", () => {
		// Placed yesterday, due tomorrow: still overdue — it is late to start.
		expect(taskOverdue(instance(task("- [ ] Draft ⏳ 2026-01-06 📅 2026-01-08"), TODAY), TODAY)).toBe(true);
		// Placed today, due yesterday: the due date alone is late.
		expect(taskOverdue(instance(task("- [ ] Draft ⏳ 2026-01-07 📅 2026-01-06"), TODAY), TODAY)).toBe(true);
	});

	it("is never a finished task", () => {
		expect(taskOverdue(instance(task("- [x] Pay rent 📅 2026-01-05"), TODAY), TODAY)).toBe(false);
		expect(taskOverdue(instance(task("- [-] Pay rent 📅 2026-01-05"), TODAY), TODAY)).toBe(false);
	});
});

describe("Status: Open and Done", () => {
	it("passes an open task only while Open is on", () => {
		const open = instance(task("- [ ] Buy milk 📅 2026-01-07"));
		expect(taskPasses(open, filter({ open: true, done: false }))).toBe(true);
		expect(taskPasses(open, filter({ open: false, done: true }))).toBe(false);
	});

	it("passes a done task — DONE or CANCELLED — only while Done is on", () => {
		for (const line of ["- [x] Buy milk 📅 2026-01-07", "- [-] Buy milk 📅 2026-01-07"]) {
			const done = instance(task(line));
			expect(taskPasses(done, filter({ open: false, done: true }))).toBe(true);
			expect(taskPasses(done, filter({ open: true, done: false }))).toBe(false);
		}
	});

	it("passes an event by its done mark", () => {
		const occurrence = event();
		const done = { [`${occurrence.uid}\u0000${occurrence.start}`]: "2026-01-07T10:00:00Z" };
		expect(eventPasses(occurrence, done, filter({ open: true, done: false }))).toBe(false);
		expect(eventPasses(occurrence, done, filter({ open: false, done: true }))).toBe(true);
		// An unmarked event is open.
		expect(eventPasses(occurrence, {}, filter({ open: true, done: false }))).toBe(true);
		expect(eventPasses(occurrence, {}, filter({ open: false, done: true }))).toBe(false);
	});
});

describe("filterSlice", () => {
	const done = () => ({
		[`e\u0000${TODAY}T09:00`]: "2026-01-07T10:00:00Z",
	});

	it("keeps both kinds' open rows by default", () => {
		const day = slice({
			allDay: [event({ uid: "a", allDay: true, start: TODAY, end: TODAY })],
			timed: [event({ uid: "b" })],
			tasks: [instance(task("- [ ] Buy milk 📅 2026-01-07"))],
		});
		const kept = filterSlice(day, filter(), {});
		expect(kept.allDay).toHaveLength(1);
		expect(kept.timed).toHaveLength(1);
		expect(kept.tasks).toHaveLength(1);
	});

	it("empties a day the When window does not reach", () => {
		const later = slice({
			day: "2026-02-20",
			timed: [event({ start: "2026-02-20T09:00", end: "2026-02-20T10:00" })],
			tasks: [instance(task("- [ ] Buy milk 📅 2026-02-20"))],
		});
		for (const when of ["today", "week", "next7", "overdue"] as WhenFilter[]) {
			const kept = filterSlice(later, filter({ when }), {});
			expect([kept.allDay.length, kept.timed.length, kept.tasks.length]).toEqual([0, 0, 0]);
		}
		// …and "All" keeps everything.
		expect(filterSlice(later, filter(), {}).timed).toHaveLength(1);
		expect(filterSlice(later, filter(), {}).tasks).toHaveLength(1);
	});

	it("drops done rows while Done is off, and open ones while Open is off", () => {
		const days = slice({
			timed: [event()],
			tasks: [
				instance(task("- [ ] Buy milk 📅 2026-01-07")),
				instance(task("- [x] Ship it 📅 2026-01-07")),
			],
		});
		const openOnly = filterSlice(days, filter({ open: true, done: false }), done());
		expect(openOnly.timed).toHaveLength(0);
		expect(openOnly.tasks.map((row) => row.task.text)).toEqual(["Buy milk"]);
		const doneOnly = filterSlice(days, filter({ open: false, done: true }), done());
		expect(doneOnly.timed).toHaveLength(1);
		expect(doneOnly.tasks.map((row) => row.task.text)).toEqual(["Ship it"]);
	});

	it("keeps only the overdue tasks for the Overdue choice", () => {
		const days = slice({
			timed: [event()],
			tasks: [
				instance(task("- [ ] Pay rent 📅 2026-01-05"), TODAY, true),
				instance(task("- [ ] Buy milk 📅 2026-01-07"), TODAY),
			],
		});
		const kept = filterSlice(days, filter({ when: "overdue" }), {});
		expect(kept.timed).toHaveLength(0);
		expect(kept.tasks.map((row) => row.task.text)).toEqual(["Pay rent"]);
	});
});

describe("overdueInstances", () => {
	it("places every open past task on today, marked overdue", () => {
		const instances = overdueInstances(
			[
				task("- [ ] Pay rent 📅 2026-01-05"),
				task("- [ ] Buy milk 📅 2026-01-07"),
				task("- [x] Old thing 📅 2026-01-02"),
			],
			TODAY,
		);
		expect(instances).toHaveLength(1);
		expect(instances[0]).toMatchObject({ date: TODAY, overdue: true, future: false });
		expect(instances[0].task.text).toBe("Pay rent");
	});
});

describe("listFilter", () => {
	it("takes the two status flags from settings, and All for When", () => {
		const settings: LamData = { ...defaults(), showOpen: false, showDone: true, weekStart: 0 };
		expect(listFilter(settings, "today", TODAY)).toEqual({
			when: "today",
			open: false,
			done: true,
			today: TODAY,
			weekStart: 0,
		});
	});
});

describe("filterIsActive", () => {
	const base = (): LamData => defaults();

	it("is false for a vault at its defaults, on All", () => {
		expect(filterIsActive(base(), "all")).toBe(false);
	});

	it("is true for each saved deviation", () => {
		const deviations: Partial<LamData>[] = [
			{ showEvents: false },
			{ showOpen: false },
			{ showDone: true },
			{ calendars: { "Calendar/A.ics": { color: "#4f7cff", show: false } } },
			{ calendars: { tasks: { color: "#e0533d", show: false } } },
		];
		for (const deviation of deviations) {
			expect(filterIsActive({ ...defaults(), ...deviation }, "all")).toBe(true);
		}
	});

	it("is true for any When other than All, saved or not", () => {
		const whens: WhenFilter[] = ["today", "week", "next7", "overdue"];
		for (const when of whens) expect(filterIsActive(base(), when)).toBe(true);
	});
});
