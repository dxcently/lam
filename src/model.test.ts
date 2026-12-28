import { describe, expect, it } from "vitest";
import { NARROW_SLOT_LIMIT } from "./blocks";
import {
	clampUpcomingRange,
	EventIndex,
	buildTaskIndex,
	daySlice,
	eventTimeRange,
	gridTasks,
	isPointInTime,
	isLongSpan,
	layoutDay,
	MIN_BLOCK_MINUTES,
	POINT_BLOCK_MINUTES,
	taskEvent,
	taskTimeText,
	timedItems,
	upcomingDays,
	UPCOMING_RANGE_DEFAULT,
	UPCOMING_RANGE_MAX,
	UPCOMING_RANGE_MIN,
} from "./model";
import { makeTask } from "./tasks";
import type { CalendarEvent, TaskInstance, VaultTask } from "./types";

function event(overrides: Partial<CalendarEvent>): CalendarEvent {
	return {
		uid: "e",
		title: "Event",
		allDay: false,
		start: "2026-01-05T09:00",
		end: "2026-01-05T10:00",
		location: "",
		description: "",
		calendarPath: "Calendars/Personal.ics",
		calendarName: "Personal",
		color: "#4f7cff",
		source: "vault",
		...overrides,
	};
}

function tasks(...lines: string[]): VaultTask[] {
	return lines.map((line, index) => makeTask("todo.md", index, line)!);
}

const BASE = {
	showDone: false,
	overdueOnToday: true,
	today: "2026-01-10",
	horizonFrom: "2025-12-01",
	horizonTo: "2026-03-01",
};

describe("EventIndex", () => {
	it("indexes a timed event on its day", () => {
		const index = new EventIndex([event({})]);
		expect(index.on("2026-01-05")).toHaveLength(1);
		expect(index.on("2026-01-06")).toHaveLength(0);
	});

	it("spans a multi-day all-day event across every day", () => {
		const index = new EventIndex([
			event({ allDay: true, start: "2026-01-08", end: "2026-01-10" }),
		]);
		expect(index.on("2026-01-08")).toHaveLength(1);
		expect(index.on("2026-01-09")).toHaveLength(1);
		expect(index.on("2026-01-10")).toHaveLength(1);
		expect(index.on("2026-01-11")).toHaveLength(0);
	});

	it("does not spill an event ending at midnight into the next day", () => {
		const index = new EventIndex([
			event({ start: "2026-01-05T22:00", end: "2026-01-06T00:00" }),
		]);
		expect(index.on("2026-01-05")).toHaveLength(1);
		expect(index.on("2026-01-06")).toHaveLength(0);
	});

	it("lists all-day events before timed ones", () => {
		const index = new EventIndex([
			event({ title: "timed", start: "2026-01-05T08:00", end: "2026-01-05T09:00" }),
			event({ title: "allday", allDay: true, start: "2026-01-05", end: "2026-01-05" }),
		]);
		expect(index.on("2026-01-05").map((item) => item.title)).toEqual(["allday", "timed"]);
	});
});

describe("buildTaskIndex", () => {
	const bucket = (index: Map<string, TaskInstance[]>, day: string): TaskInstance[] => index.get(day) ?? [];

	it("places a task on ⏳ when present, else 📅", () => {
		const index = buildTaskIndex(tasks("- [ ] a ⏳ 2026-01-06 📅 2026-01-08", "- [ ] b 📅 2026-01-07"), BASE);
		expect(bucket(index, "2026-01-06").map((item) => item.task.text)).toEqual(["a"]);
		expect(bucket(index, "2026-01-07").map((item) => item.task.text)).toEqual(["b"]);
	});

	it("hides done, ✅ and cancelled tasks by default", () => {
		const index = buildTaskIndex(
			tasks("- [x] done 📅 2026-01-06", "- [ ] shipped ✅ 2026-01-06 📅 2026-01-06", "- [-] cancelled 📅 2026-01-06"),
			BASE,
		);
		expect(bucket(index, "2026-01-06")).toEqual([]);
	});

	it("shows them when showDone is on", () => {
		const index = buildTaskIndex(tasks("- [x] done 📅 2026-01-06"), { ...BASE, showDone: true });
		expect(bucket(index, "2026-01-06")).toHaveLength(1);
	});

	it("draws a finished repeating line on its own day only (0.6.31)", () => {
		// A completed occurrence is history: it is never projected again.
		const lines = tasks(
			"- [x] water plants 📅 2026-01-05 🔁 every 2 days ✅ 2026-01-05",
			"- [-] water plants 📅 2026-01-05 🔁 every 2 days ❌ 2026-01-05",
		);
		const index = buildTaskIndex(lines, { ...BASE, showDone: true, horizonTo: "2026-01-12" });
		expect(bucket(index, "2026-01-05")).toHaveLength(2);
		for (const day of ["2026-01-07", "2026-01-09", "2026-01-11"]) {
			expect(bucket(index, day), day).toEqual([]);
		}
	});

	it("expands 🔁 occurrences as future instances", () => {
		const index = buildTaskIndex(tasks("- [ ] water plants 📅 2026-01-05 🔁 every 2 days"), {
			...BASE,
			horizonTo: "2026-01-12",
		});
		expect(bucket(index, "2026-01-05").map((item) => item.future)).toEqual([false]);
		expect(bucket(index, "2026-01-07").map((item) => item.future)).toEqual([true]);
		expect(bucket(index, "2026-01-09").map((item) => item.future)).toEqual([true]);
		expect(bucket(index, "2026-01-11").map((item) => item.future)).toEqual([true]);
	});

	it("does not expand a completed task", () => {
		const index = buildTaskIndex(tasks("- [x] water plants 📅 2026-01-05 ✅ 2026-01-05 🔁 every 2 days"), {
			...BASE,
			showDone: true,
		});
		expect(bucket(index, "2026-01-07")).toEqual([]);
	});

	it("pulls an overdue task onto today", () => {
		const index = buildTaskIndex(tasks("- [ ] overdue 📅 2026-01-02"), BASE);
		expect(bucket(index, "2026-01-02")).toHaveLength(1);
		const today = bucket(index, "2026-01-10");
		expect(today).toHaveLength(1);
		expect(today[0].overdue).toBe(true);
	});

	it("does not pull overdue tasks when the setting is off", () => {
		const index = buildTaskIndex(tasks("- [ ] overdue 📅 2026-01-02"), { ...BASE, overdueOnToday: false });
		expect(bucket(index, "2026-01-10")).toEqual([]);
	});

	it("marks the copy pulled onto today as carried (0.6.42)", () => {
		const index = buildTaskIndex(tasks("- [ ] overdue 📅 2026-01-02"), BASE);
		expect(bucket(index, "2026-01-02").map((item) => item.carried === true)).toEqual([false]);
		expect(bucket(index, "2026-01-10").map((item) => item.carried === true)).toEqual([true]);
	});

	it("leaves the carried copy out of the grids and keeps it in the lists (0.6.42)", () => {
		const line = "- [ ] overdue 📅 2026-01-09";
		const index = buildTaskIndex(tasks(line), BASE);
		// The list surface draws it twice: on its own day and under today.
		expect(bucket(index, "2026-01-09")).toHaveLength(1);
		expect(bucket(index, "2026-01-10")).toHaveLength(1);
		// A grid draws it on its own day only — today's cell stays empty.
		const grid = gridTasks(index);
		expect(bucket(grid, "2026-01-09")).toHaveLength(1);
		expect(bucket(grid, "2026-01-10")).toEqual([]);
	});

	it("carries nothing with the setting off, and nothing from a done task (0.6.42)", () => {
		const off = buildTaskIndex(tasks("- [ ] overdue 📅 2026-01-09"), {
			...BASE,
			overdueOnToday: false,
		});
		expect(bucket(gridTasks(off), "2026-01-10")).toEqual([]);
		const done = buildTaskIndex(tasks("- [x] done 📅 2026-01-09"), {
			...BASE,
			showDone: true,
		});
		expect(bucket(done, "2026-01-10")).toEqual([]);
		expect(bucket(gridTasks(done), "2026-01-09")).toHaveLength(1);
	});

	it("projects a long-running recurrence into the horizon, not just its early days", () => {
		const index = buildTaskIndex(tasks("- [ ] daily 📅 2020-01-01 🔁 every day"), {
			...BASE,
			horizonFrom: "2026-01-08",
			horizonTo: "2026-01-12",
		});
		expect(bucket(index, "2026-01-09")).toHaveLength(1);
		expect(bucket(index, "2026-01-12")).toHaveLength(1);
	});

	it("drops tasks outside the horizon", () => {
		const index = buildTaskIndex(tasks("- [ ] far away 📅 2027-01-02"), BASE);
		expect(bucket(index, "2027-01-02")).toEqual([]);
	});
});

describe("a timed event with no end (0.6.12)", () => {
	const point = event({ start: "2026-01-05T16:00", end: "2026-01-05T16:00" });

	it("is recognised as a point in time, and a dated all-day event is not", () => {
		expect(isPointInTime(point)).toBe(true);
		expect(isPointInTime(event({}))).toBe(false);
		expect(isPointInTime({ allDay: true, start: "2026-01-05", end: "2026-01-05" })).toBe(false);
	});

	it("says only its start time, never a minute-long range", () => {
		expect(eventTimeRange(point)).toBe("16:00");
		expect(eventTimeRange(point, " – ")).toBe("16:00");
	});

	it("keeps a real range, and an all-day event, as they were", () => {
		expect(eventTimeRange(event({}))).toBe("09:00–10:00");
		expect(eventTimeRange(event({}), " – ")).toBe("09:00 – 10:00");
		expect(eventTimeRange({ allDay: true, start: "2026-01-05", end: "2026-01-07" })).toBe("all day");
	});

	it("still sits in the day it starts on, and gets a block of its own", () => {
		const index = new EventIndex([point]);
		expect(index.on("2026-01-05")).toHaveLength(1);
		expect(index.on("2026-01-06")).toHaveLength(0);

		const placed = layoutDay([point], "2026-01-05");
		expect(placed[0].start).toBe(16 * 60);
		// A sensible minimum height, decided in minutes — the text says nothing.
		expect(placed[0].end).toBe(16 * 60 + POINT_BLOCK_MINUTES);
		expect(POINT_BLOCK_MINUTES).toBeGreaterThan(MIN_BLOCK_MINUTES);
		expect(placed[0].continuesAfter).toBe(false);
	});

	it("gives a point event at midnight a block, not a whole day", () => {
		const midnight = event({ start: "2026-01-05T00:00", end: "2026-01-05T00:00" });
		const placed = layoutDay([midnight], "2026-01-05");
		expect(placed[0].start).toBe(0);
		expect(placed[0].end).toBe(POINT_BLOCK_MINUTES);
	});
});

describe("layoutDay", () => {
	const day = "2026-01-05";

	it("gives non-overlapping events the full width", () => {
		const placed = layoutDay(
			[event({ uid: "a", start: `${day}T09:00`, end: `${day}T10:00` })],
			day,
		);
		expect(placed).toHaveLength(1);
		expect([placed[0].left, placed[0].width, placed[0].depth]).toEqual([0, 1, 0]);
	});

	it("cascades an event that starts inside another instead of squeezing it", () => {
		const placed = layoutDay(
			[
				event({ uid: "a", start: `${day}T09:00`, end: `${day}T11:00` }),
				event({ uid: "b", start: `${day}T09:30`, end: `${day}T10:30` }),
			],
			day,
		);
		const byUid = (uid: string): typeof placed[number] | undefined =>
			placed.find((item) => item.event.uid === uid);
		// The earlier block keeps the whole column, the later one a step in from it.
		expect(byUid("a")?.width).toBe(1);
		expect(byUid("b")?.left).toBeCloseTo(0.2);
		expect(byUid("b")?.width).toBeCloseTo(0.8);
		expect(byUid("b")?.z).toBeGreaterThan(byUid("a")?.z ?? 0);
	});

	it("shares the width for two events at the same start, never squeezing past the limit", () => {
		const same = layoutDay(
			[
				event({ uid: "a", start: `${day}T09:00`, end: `${day}T11:00` }),
				event({ uid: "b", start: `${day}T09:00`, end: `${day}T10:30` }),
			],
			day,
		);
		expect(same.map((item) => item.slots)).toEqual([2, 2]);
		// The longer one takes the left slot; the shorter one is drawn over it.
		expect(same.map((item) => item.slot)).toEqual([0, 1]);
		expect(same[1].left).toBe(0.5);
		const many = layoutDay(
			[9, 9, 9, 9].map((hour, index) =>
				event({ uid: `u${index}`, start: `${day}T${String(hour).padStart(2, "0")}:00`, end: `${day}T10:00` }),
			),
			day,
			{ slotLimit: NARROW_SLOT_LIMIT },
		);
		// A narrow column draws two and counts the two it cannot.
		expect(many.filter((item) => !item.hidden)).toHaveLength(2);
		expect(many.filter((item) => item.hidden)).toHaveLength(2);
	});

	it("restarts the cluster when events no longer overlap", () => {
		const placed = layoutDay(
			[
				event({ uid: "a", start: `${day}T09:00`, end: `${day}T10:00` }),
				event({ uid: "b", start: `${day}T09:30`, end: `${day}T11:00` }),
				event({ uid: "c", start: `${day}T12:00`, end: `${day}T13:00` }),
			],
			day,
		);
		expect(placed.find((item) => item.event.uid === "c")?.slots).toBe(1);
	});

	it("gives every overlapping cluster its own index", () => {
		const placed = layoutDay(
			[
				event({ uid: "a", start: `${day}T09:00`, end: `${day}T10:00` }),
				event({ uid: "b", start: `${day}T09:30`, end: `${day}T11:00` }),
				event({ uid: "c", start: `${day}T12:00`, end: `${day}T13:00` }),
			],
			day,
		);
		const byUid = (uid: string): number | undefined =>
			placed.find((item) => item.event.uid === uid)?.cluster;
		expect(byUid("a")).toBe(byUid("b"));
		expect(byUid("c")).not.toBe(byUid("a"));
	});

	it("marks a continuation of a multi-day event", () => {
		const placed = layoutDay(
			[event({ uid: "a", allDay: false, start: "2026-01-04T22:00", end: "2026-01-05T03:00" })],
			day,
		);
		expect(placed[0].continuesBefore).toBe(true);
		expect(placed[0].start).toBe(0);
	});

	it("clips a block at midnight on either side, and keeps it inside the column", () => {
		const early = layoutDay(
			[event({ uid: "a", start: "2026-01-04T22:00", end: `${day}T03:00` })],
			day,
		);
		const late = layoutDay(
			[event({ uid: "b", start: `${day}T22:00`, end: "2026-01-06T02:00" })],
			day,
		);
		expect([early[0].start, early[0].end, early[0].width]).toEqual([0, 180, 1]);
		expect([late[0].start, late[0].end, late[0].width]).toEqual([1320, 1440, 1]);
		expect(late[0].continuesAfter).toBe(true);
	});
});

describe("daySlice", () => {
	it("splits all-day, timed and tasks", () => {
		const events = new EventIndex([
			event({ title: "allday", allDay: true, start: "2026-01-05", end: "2026-01-05" }),
			event({ title: "timed" }),
		]);
		const index = buildTaskIndex(tasks("- [ ] task 📅 2026-01-05"), BASE);
		const slice = daySlice("2026-01-05", events, index);
		expect(slice.allDay.map((item) => item.title)).toEqual(["allday"]);
		expect(slice.timed.map((item) => item.title)).toEqual(["timed"]);
		expect(slice.tasks.map((item) => item.task.text)).toEqual(["task"]);
	});

	it("puts a whole-day timed event in the strip on every day it touches", () => {
		const events = new EventIndex([
			// Exactly 24 hours: a whole-day thing, in the strip on both days.
			event({ uid: "a", title: "Marathon", start: "2026-01-05T10:00", end: "2026-01-06T10:00" }),
			// Five hours overnight: an ordinary block, in the hours on both days.
			event({ uid: "b", title: "Night", start: "2026-01-05T22:00", end: "2026-01-06T03:00" }),
			// A day and a half.
			event({ uid: "c", title: "Offsite", start: "2026-01-05T08:00", end: "2026-01-06T20:00" }),
		]);
		const first = daySlice("2026-01-05", events, new Map());
		expect(first.allDay.map((item) => item.title).sort()).toEqual(["Marathon", "Offsite"]);
		expect(first.timed.map((item) => item.title)).toEqual(["Night"]);
		const second = daySlice("2026-01-06", events, new Map());
		expect(second.allDay.map((item) => item.title).sort()).toEqual(["Marathon", "Offsite"]);
		expect(second.timed.map((item) => item.title)).toEqual(["Night"]);
		// Nothing of them is left as a block in the hours — the grid draws `timed` only.
		expect(layoutDay(first.timed, "2026-01-05").map((item) => item.event.title)).toEqual(["Night"]);
	});

	it("keeps a 23-hour event in the hours, and counts a clock change as a whole day", () => {
		const short = isLongSpan({ allDay: false, start: "2026-01-05T10:00", end: "2026-01-06T09:00" });
		expect(short).toBe(false);
		expect(isLongSpan({ allDay: false, start: "2026-01-05T10:00", end: "2026-01-06T10:00" })).toBe(true);
		// An all-day event is not a long timed one; it is already in the strip.
		expect(isLongSpan({ allDay: true, start: "2026-01-05", end: "2026-01-06" })).toBe(false);
		// A point in time is no span at all.
		expect(isLongSpan({ allDay: false, start: "2026-01-05T10:00", end: "2026-01-05T10:00" })).toBe(false);
	});
});

describe("timed tasks", () => {
	function slice(day: string, lines: string[], events: CalendarEvent[] = []): ReturnType<typeof daySlice> {
		const index = buildTaskIndex(tasks(...lines), BASE);
		return daySlice(day, new EventIndex(events), index);
	}

	it("sorts a timed task among the timed events by its start", () => {
		const day = "2026-01-05";
		const items = timedItems(
			slice(
				day,
				["- [ ] 8:00 Before 📅 2026-01-05", "- [ ] 10:30 After 📅 2026-01-05"],
				[event({ title: "Nine", start: `${day}T09:00`, end: `${day}T09:30` })],
			),
		);
		expect(items.map((item) => (item.kind === "event" ? item.event.title : item.task.task.text))).toEqual([
			"Before",
			"Nine",
			"After",
		]);
	});

	it("leaves an untimed task out of the timed rows entirely", () => {
		const items = timedItems(slice("2026-01-05", ["- [ ] no time 📅 2026-01-05"]));
		expect(items).toEqual([]);
	});

	it("lays a timed task out as the block an event would be", () => {
		const day = "2026-01-05";
		const items = timedItems(slice(day, ["- [ ] 14:00-15:30 Call 📅 2026-01-05"]));
		expect(items).toHaveLength(1);
		const block = (items[0] as { task: TaskInstance }).task;
		const event = taskEvent(block)!;
		const placed = layoutDay([event], day);
		expect(placed[0].start).toBe(14 * 60);
		expect(placed[0].end).toBe(15 * 60 + 30);
	});

	it("gives a task with no end the block a no-end event gets", () => {
		const day = "2026-01-05";
		const items = timedItems(slice(day, ["- [ ] 14:00 Call 📅 2026-01-05"]));
		const event = taskEvent((items[0] as { task: TaskInstance }).task)!;
		expect(isPointInTime(event)).toBe(true);
		const placed = layoutDay([event], day);
		expect(placed[0].end - placed[0].start).toBe(POINT_BLOCK_MINUTES);
	});

	it("writes each keyword only where the text put one", () => {
		const rowText = (line: string): string => {
			const items = timedItems(slice("2026-01-05", [line]));
			const instance = (items[0] as { task: TaskInstance }).task;
			return taskTimeText(instance.task.time!);
		};
		expect(rowText("- [ ] start 9:30 Call 📅 2026-01-05")).toBe("start 09:30");
		expect(rowText("- [ ] end 15:00 Call 📅 2026-01-05")).toBe("end 15:00");
		expect(rowText("- [ ] due 23:59 Submit 📅 2026-01-05")).toBe("due 23:59");
		expect(rowText("- [ ] 9:30 Call 📅 2026-01-05")).toBe("09:30");
		expect(rowText("- [ ] 14:00-15:00 Call 📅 2026-01-05")).toBe("14:00–15:00");
	});

	it("places end and due at their time, like a no-end event", () => {
		const day = "2026-01-05";
		const items = timedItems(
			slice(day, ["- [ ] end 10:00 Later 📅 2026-01-05", "- [ ] 8:00 Earlier 📅 2026-01-05"]),
		);
		expect(items.map((item) => (item.kind === "event" ? item.event.title : item.task.task.text))).toEqual([
			"Earlier",
			"Later",
		]);
		const block = taskEvent((items[1] as { task: TaskInstance }).task)!;
		expect(isPointInTime(block)).toBe(true);
		expect(layoutDay([block], day)[0].start).toBe(10 * 60);
	});
});

describe("upcomingDays", () => {
	it("lists only the days after the given one that hold something", () => {
		const events = new EventIndex([
			event({ start: "2026-01-12T09:00", end: "2026-01-12T10:00" }),
			event({ start: "2026-01-15T09:00", end: "2026-01-15T10:00" }),
			// Before the selected day, so never listed.
			event({ start: "2026-01-09T09:00", end: "2026-01-09T10:00" }),
		]);
		const index = buildTaskIndex(tasks("- [ ] task 📅 2026-01-14"), BASE);
		expect(upcomingDays("2026-01-10", 7, events, index)).toEqual(["2026-01-12", "2026-01-14", "2026-01-15"]);
	});

	it("skips empty days rather than padding the list with blanks", () => {
		const events = new EventIndex([event({ start: "2026-01-20T09:00", end: "2026-01-20T10:00" })]);
		expect(upcomingDays("2026-01-10", 7, events, new Map())).toEqual(["2026-01-20"]);
	});

	it("stops at the limit", () => {
		const days = ["2026-01-11", "2026-01-12", "2026-01-13"];
		const events = new EventIndex(
			days.map((day) => event({ start: `${day}T09:00`, end: `${day}T10:00` })),
		);
		expect(upcomingDays("2026-01-10", 2, events, new Map())).toEqual(["2026-01-11", "2026-01-12"]);
	});

	it("takes the setting's range as its window", () => {
		const events = new EventIndex([event({ start: "2026-01-20T09:00", end: "2026-01-20T10:00" })]);
		expect(upcomingDays("2026-01-10", 7, events, new Map(), 5)).toEqual([]);
		expect(upcomingDays("2026-01-10", 7, events, new Map(), 14)).toEqual(["2026-01-20"]);
	});

	it("gives up after the scan window instead of walking forever", () => {
		const events = new EventIndex([event({ start: "2026-06-01T09:00", end: "2026-06-01T10:00" })]);
		expect(upcomingDays("2026-01-10", 7, events, new Map(), 30)).toEqual([]);
		expect(upcomingDays("2026-01-10", 7, events, new Map(), 400)).toEqual(["2026-06-01"]);
	});
});

describe("clampUpcomingRange", () => {
	it("is the default when nothing was stored", () => {
		expect(clampUpcomingRange(undefined)).toBe(UPCOMING_RANGE_DEFAULT);
		expect(clampUpcomingRange(null)).toBe(UPCOMING_RANGE_DEFAULT);
		expect(clampUpcomingRange("soon")).toBe(UPCOMING_RANGE_DEFAULT);
	});

	it("keeps a stored number, as whole days", () => {
		expect(clampUpcomingRange(30)).toBe(30);
		expect(clampUpcomingRange(21.6)).toBe(22);
		expect(clampUpcomingRange("7")).toBe(7);
	});

	it("clamps to 1-90, so a hand-edited file cannot scan forever", () => {
		expect(clampUpcomingRange(0)).toBe(UPCOMING_RANGE_MIN);
		expect(clampUpcomingRange(-5)).toBe(UPCOMING_RANGE_MIN);
		expect(clampUpcomingRange(1000)).toBe(UPCOMING_RANGE_MAX);
	});
});
