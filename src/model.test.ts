import { describe, expect, it } from "vitest";
import { EventIndex, buildTaskIndex, daySlice, layoutDay } from "./model";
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
		calendarPath: "/personal/",
		calendarName: "Personal",
		color: "#4f7cff",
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

describe("layoutDay", () => {
	const day = "2026-01-05";

	it("gives non-overlapping events the full width", () => {
		const placed = layoutDay(
			[event({ uid: "a", start: `${day}T09:00`, end: `${day}T10:00` })],
			day,
		);
		expect(placed).toHaveLength(1);
		expect(placed[0].columns).toBe(1);
	});

	it("puts overlapping events side by side", () => {
		const placed = layoutDay(
			[
				event({ uid: "a", start: `${day}T09:00`, end: `${day}T11:00` }),
				event({ uid: "b", start: `${day}T09:30`, end: `${day}T10:30` }),
			],
			day,
		);
		expect(placed.map((item) => item.column)).toEqual([0, 1]);
		expect(placed.map((item) => item.columns)).toEqual([2, 2]);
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
		expect(placed.find((item) => item.event.uid === "c")?.columns).toBe(1);
	});

	it("marks a continuation of a multi-day event", () => {
		const placed = layoutDay(
			[event({ uid: "a", allDay: false, start: "2026-01-04T22:00", end: "2026-01-05T03:00" })],
			day,
		);
		expect(placed[0].continuesBefore).toBe(true);
		expect(placed[0].start).toBe(0);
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
});
