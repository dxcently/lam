import { describe, expect, it } from "vitest";
import {
	dayInWhen,
	eventPasses,
	overdueSlice,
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
import { EventIndex, type DaySlice } from "./model";
import { makeTask } from "./tasks";
import type { CalendarEvent, CalendarSettings, LamData, TaskInstance, VaultTask } from "./types";

const TODAY = "2026-01-07"; // a Wednesday

/** The stored settings at their defaults — `settings.ts` imports Obsidian, so
 * the fixture is spelled out here (only the fields these rules read). */
function defaults(): LamData {
	return {
		sources: ["Calendar"],
		ownCalendarFile: "",
		ownCalendarFolder: "",
		ownMigrated: true,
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

/**
 * A fixed "now" for the passed rules: noon on TODAY. `event()` runs 09:00–10:00,
 * so it has PASSED; `later()` runs 13:00–14:00 and has not.
 */
const NOW = new Date(Date.UTC(2026, 0, 7, 12, 0, 0));

/** An event of the same day that is still ahead at NOW. */
function later(): CalendarEvent {
	return event({ start: `${TODAY}T13:00`, end: `${TODAY}T14:00` });
}

/** One `calendars` entry for the fixture's file, with the flags a rule reads. */
function calendars(entry: Partial<CalendarSettings> = {}): Record<string, CalendarSettings> {
	return { "Calendar/Personal.ics": { color: "#4f7cff", show: true, ...entry } };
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
		const occurrence = later();
		const done = { [`${occurrence.uid}\u0000${occurrence.start}`]: "2026-01-07T10:00:00Z" };
		expect(eventPasses(occurrence, {}, done, filter({ open: true, done: false }))).toBe(false);
		expect(eventPasses(occurrence, {}, done, filter({ open: false, done: true }))).toBe(true);
		// An unmarked event that has not passed yet is open.
		expect(eventPasses(occurrence, {}, {}, filter({ open: true, done: false }), NOW)).toBe(true);
		expect(eventPasses(occurrence, {}, {}, filter({ open: false, done: true }), NOW)).toBe(false);
	});

	it("counts a PASSED event as done without any mark (0.6.17)", () => {
		// `event()` this morning, at NOW (12:00) — it has passed on its own.
		expect(eventPasses(event(), {}, {}, filter({ open: true, done: false }), NOW)).toBe(false);
		expect(eventPasses(event(), {}, {}, filter({ open: false, done: true }), NOW)).toBe(true);
	});

	it("counts a passed DEADLINE as open, and is what Overdue keeps", () => {
		const deadlines = calendars({ deadline: true });
		const overdue = filter({ when: "overdue", open: true, done: false });
		expect(eventPasses(event(), deadlines, {}, filter({ open: true, done: false }), NOW)).toBe(true);
		expect(eventPasses(event(), deadlines, {}, overdue, NOW)).toBe(true);
		// A plain passed event is never in Overdue.
		expect(eventPasses(event(), {}, {}, overdue, NOW)).toBe(false);
		// …and a deadline that has not passed is not overdue either.
		expect(eventPasses(later(), deadlines, {}, overdue, NOW)).toBe(false);
	});

	it("keeps a passed event the user explicitly un-crossed as open", () => {
		const occurrence = event();
		const not = { [`${occurrence.uid}\u0000${occurrence.start}`]: "not" };
		expect(eventPasses(occurrence, {}, not, filter({ open: true, done: false }), NOW)).toBe(true);
		expect(eventPasses(occurrence, {}, not, filter({ when: "overdue" }), NOW)).toBe(false);
	});
});

describe("filterSlice", () => {
	const done = () => ({
		[`e\u0000${TODAY}T09:00`]: "2026-01-07T10:00:00Z",
	});

	it("keeps both kinds' open rows by default", () => {
		const day = slice({
			allDay: [event({ uid: "a", allDay: true, start: TODAY, end: TODAY })],
			// Still ahead at NOW, so it is genuinely open — a passed event reads done.
			timed: [event({ uid: "b", start: `${TODAY}T13:00`, end: `${TODAY}T14:00` })],
			tasks: [instance(task("- [ ] Buy milk 📅 2026-01-07"))],
		});
		const kept = filterSlice(day, filter(), {}, {}, NOW);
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
			const kept = filterSlice(later, filter({ when }), {}, {}, NOW);
			expect([kept.allDay.length, kept.timed.length, kept.tasks.length]).toEqual([0, 0, 0]);
		}
		// …and "All" keeps everything.
		expect(filterSlice(later, filter(), {}, {}, NOW).timed).toHaveLength(1);
		expect(filterSlice(later, filter(), {}, {}, NOW).tasks).toHaveLength(1);
	});

	it("drops done rows while Done is off, and open ones while Open is off", () => {
		const days = slice({
			timed: [event()],
			tasks: [
				instance(task("- [ ] Buy milk 📅 2026-01-07")),
				instance(task("- [x] Ship it 📅 2026-01-07")),
			],
		});
		const openOnly = filterSlice(days, filter({ open: true, done: false }), done(), {}, NOW);
		expect(openOnly.timed).toHaveLength(0);
		expect(openOnly.tasks.map((row) => row.task.text)).toEqual(["Buy milk"]);
		const doneOnly = filterSlice(days, filter({ open: false, done: true }), done(), {}, NOW);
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
		const kept = filterSlice(days, filter({ when: "overdue" }), {}, {}, NOW);
		expect(kept.timed).toHaveLength(0);
		expect(kept.tasks.map((row) => row.task.text)).toEqual(["Pay rent"]);
	});
});

describe("overdueSlice", () => {
	const empty = (): DaySlice => ({ day: TODAY, allDay: [], timed: [], tasks: [] });
	const deadlines = () => calendars({ deadline: true });

	it("pulls a deadline that ended days ago onto today's rows", () => {
		const old = event({ uid: "old", start: "2026-01-04T09:00", end: "2026-01-04T10:00" });
		const slice = overdueSlice(empty(), new EventIndex([old]), deadlines(), {}, NOW);
		expect(slice.timed.map((item) => item.uid)).toEqual(["old"]);
	});

	it("does not repeat a deadline that ended earlier today", () => {
		// `event()` is on today AND in today's slice already.
		const slice = overdueSlice({ day: TODAY, allDay: [], timed: [event()], tasks: [] },
			new EventIndex([event()]), deadlines(), {}, NOW);
		expect(slice.timed).toHaveLength(1);
	});

	it("leaves plain passed events and future deadlines alone", () => {
		const passed = event({ uid: "p", start: "2026-01-04T09:00", end: "2026-01-04T10:00" });
		expect(overdueSlice(empty(), new EventIndex([passed]), {}, {}, NOW).timed).toEqual([]);
		const ahead = event({ uid: "a", start: "2026-01-09T09:00", end: "2026-01-09T10:00" });
		expect(overdueSlice(empty(), new EventIndex([ahead]), deadlines(), {}, NOW).timed).toEqual([]);
	});

	it("keeps an all-day deadline among the all-day rows", () => {
		const allDay = event({ uid: "ad", allDay: true, start: "2026-01-04", end: "2026-01-04" });
		const slice = overdueSlice(empty(), new EventIndex([allDay]), deadlines(), {}, NOW);
		expect(slice.allDay.map((item) => item.uid)).toEqual(["ad"]);
		expect(slice.timed).toEqual([]);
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
