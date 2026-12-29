import { describe, expect, it } from "vitest";
import { dayNumberClass, focusRange, readViewMode, stepFocus, weekDays } from "./focus";
import { VIEW_MODES, type ViewMode } from "./types";

const MODES: readonly ViewMode[] = VIEW_MODES;

describe("stepFocus", () => {
	it("steps a day in Day", () => {
		expect(stepFocus("2026-01-17", "day", 1)).toBe("2026-01-18");
		expect(stepFocus("2026-01-17", "day", -1)).toBe("2026-01-16");
	});

	it("steps a week in Week, keeping the weekday", () => {
		expect(stepFocus("2026-01-17", "week", 1)).toBe("2026-01-24");
		expect(stepFocus("2026-01-17", "week", -2)).toBe("2026-01-03");
	});

	it("steps a month in Month, keeping the day of the month", () => {
		expect(stepFocus("2026-01-17", "month", 1)).toBe("2026-02-17");
		expect(stepFocus("2026-01-17", "month", -1)).toBe("2025-12-17");
	});

	it("clamps to the last day of a shorter month", () => {
		expect(stepFocus("2026-01-31", "month", 1)).toBe("2026-02-28");
		expect(stepFocus("2026-03-31", "month", -1)).toBe("2026-02-28");
	});

	it("steps a year in Year, keeping month and day", () => {
		expect(stepFocus("2026-12-17", "year", 1)).toBe("2027-12-17");
		// 29 February in a leap year has nowhere to go in a common one.
		expect(stepFocus("2028-02-29", "year", 1)).toBe("2029-02-28");
	});

	it("crosses a year boundary in Month and Week", () => {
		expect(stepFocus("2026-12-15", "month", 1)).toBe("2027-01-15");
		expect(stepFocus("2026-12-31", "week", 1)).toBe("2027-01-07");
	});

	it("moves the 30-day Agenda window", () => {
		expect(stepFocus("2026-01-01", "agenda", 1)).toBe("2026-01-31");
	});

	it("hands the day back unchanged for a zero step", () => {
		for (const mode of MODES) expect(stepFocus("2026-01-17", mode, 0)).toBe("2026-01-17");
	});
});

describe("focusRange", () => {
	it("is the whole year in Year", () => {
		expect(focusRange("year", "2026-12-17", 1)).toEqual({ from: "2026-01-01", to: "2026-12-31" });
	});

	it("is the month's grid in Month — leading and trailing days included", () => {
		// 2026-02-17 is a Tuesday; a Monday-start grid opens on 26 January.
		expect(focusRange("month", "2026-02-17", 1)).toEqual({ from: "2026-01-26", to: "2026-03-08" });
	});

	it("is the week containing the focus date in Week", () => {
		expect(focusRange("week", "2026-02-17", 1)).toEqual({ from: "2026-02-16", to: "2026-02-22" });
		// Sunday-starting weeks put the same day in the previous week.
		expect(focusRange("week", "2026-02-17", 0)).toEqual({ from: "2026-02-15", to: "2026-02-21" });
	});

	it("is the focus day alone in Day", () => {
		expect(focusRange("day", "2026-02-17", 1)).toEqual({ from: "2026-02-17", to: "2026-02-17" });
	});

	it("is the next 30 days from the focus date in Agenda", () => {
		expect(focusRange("agenda", "2026-02-17", 1)).toEqual({ from: "2026-02-17", to: "2026-03-18" });
	});
});

describe("readViewMode", () => {
	it("reads every mode this version draws, and 0.6.49's 3-day one as Week", () => {
		for (const mode of VIEW_MODES) expect(readViewMode(mode)).toBe(mode);
		expect(readViewMode("3day")).toBe("week");
	});

	it("reads anything else as no mode at all", () => {
		expect(readViewMode(undefined)).toBeNull();
		expect(readViewMode(null)).toBeNull();
		expect(readViewMode(7)).toBeNull();
		expect(readViewMode("")).toBeNull();
		expect(readViewMode("4day")).toBeNull();
		expect(readViewMode("Week")).toBeNull();
	});
});

describe("weekDays", () => {
	it("lists seven days from the week's first day", () => {
		expect(weekDays("2026-02-17", 1)).toEqual([
			"2026-02-16",
			"2026-02-17",
			"2026-02-18",
			"2026-02-19",
			"2026-02-20",
			"2026-02-21",
			"2026-02-22",
		]);
	});

	it("obeys any week start day, not only Monday or Sunday", () => {
		// 2026-02-17 is a Tuesday: a Saturday week opens on the 14th, a
		// Wednesday one on the 11th.
		expect(weekDays("2026-02-17", 6)[0]).toBe("2026-02-14");
		expect(weekDays("2026-02-17", 3)[0]).toBe("2026-02-11");
		// A day that IS the week's first day starts its own week.
		expect(weekDays("2026-02-14", 6)[0]).toBe("2026-02-14");
	});
});

describe("dayNumberClass", () => {
	it("is the accent class for the viewed day", () => {
		expect(dayNumberClass(false, true)).toBe("is-focus");
	});

	it("is the darker today class for today while another day is viewed", () => {
		expect(dayNumberClass(true, false)).toBe("is-today");
	});

	it("is the accent class when today IS the viewed day — the viewed day wins", () => {
		expect(dayNumberClass(true, true)).toBe("is-focus");
	});

	it("is no class at all for every other day", () => {
		expect(dayNumberClass(false, false)).toBe("");
	});
});
