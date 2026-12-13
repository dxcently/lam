import { describe, expect, it } from "vitest";
import {
	dayOfYear,
	monthGrid,
	startOfWeek,
	weekNumber,
	weekdayHeaders,
	weekdayName,
} from "./dates";

describe("startOfWeek", () => {
	it("uses any of the seven start days", () => {
		// 2026-02-17 is a Tuesday.
		expect(startOfWeek("2026-02-17", 1)).toBe("2026-02-16");
		expect(startOfWeek("2026-02-17", 0)).toBe("2026-02-15");
		expect(startOfWeek("2026-02-17", 2)).toBe("2026-02-17");
		expect(startOfWeek("2026-02-17", 6)).toBe("2026-02-14");
	});

	it("keeps a day that already starts the week where it is", () => {
		expect(startOfWeek("2026-02-16", 1)).toBe("2026-02-16");
		expect(startOfWeek("2026-02-15", 0)).toBe("2026-02-15");
	});
});

describe("weekdayHeaders", () => {
	it("lists the weekdays from the week's first day", () => {
		expect(weekdayHeaders(1)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
		expect(weekdayHeaders(0)).toEqual(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
		expect(weekdayHeaders(6)).toEqual(["Sat", "Sun", "Mon", "Tue", "Wed", "Thu", "Fri"]);
	});
});

describe("weekdayName", () => {
	it("names every day of the week", () => {
		expect(weekdayName(0)).toBe("Sunday");
		expect(weekdayName(1)).toBe("Monday");
		expect(weekdayName(6)).toBe("Saturday");
	});
});

describe("monthGrid", () => {
	it("opens on the week's first day whatever it is", () => {
		// February 2026 starts on a Sunday.
		expect(monthGrid("2026-02", 1)[0]).toBe("2026-01-26");
		expect(monthGrid("2026-02", 0)[0]).toBe("2026-02-01");
		expect(monthGrid("2026-02", 6)[0]).toBe("2026-01-31");
	});

	it("always covers six weeks", () => {
		for (const weekStart of [0, 1, 2, 3, 4, 5, 6]) {
			expect(monthGrid("2026-02", weekStart)).toHaveLength(42);
		}
	});
});

describe("weekNumber — ISO, Monday-start weeks", () => {
	const iso = (ymd: string): number => weekNumber(ymd, 1);

	it("numbers from the week holding the first Thursday", () => {
		// 1 January 2026 is a Thursday, so it is week 1.
		expect(iso("2026-01-01")).toBe(1);
		expect(iso("2026-01-04")).toBe(1);
		// …and the Monday before it already is too.
		expect(iso("2025-12-29")).toBe(1);
	});

	it("keeps a week at the turn of the year in the year its Thursday is in", () => {
		// 2026 has 53 ISO weeks: 31 December and 1 January 2027 share week 53.
		expect(iso("2026-12-31")).toBe(53);
		expect(iso("2027-01-01")).toBe(53);
		expect(iso("2027-01-04")).toBe(1);
		// 2020 was a long year too.
		expect(iso("2020-12-31")).toBe(53);
		expect(iso("2021-01-01")).toBe(53);
	});

	it("counts the weeks inside a year", () => {
		expect(iso("2026-02-17")).toBe(8);
		expect(iso("2028-12-31")).toBe(52);
	});
});

describe("weekNumber — any other start day", () => {
	it("makes week 1 the week containing 1 January", () => {
		// Sundays: 1 January 2026 is a Thursday, so week 1 opens on 28 December 2025.
		expect(weekNumber("2025-12-28", 0)).toBe(1);
		expect(weekNumber("2026-01-01", 0)).toBe(1);
		expect(weekNumber("2026-01-03", 0)).toBe(1);
		expect(weekNumber("2026-01-04", 0)).toBe(2);
	});

	it("gives a week that straddles New Year one number", () => {
		// The Sunday week of 27 December 2026 contains 1 January 2027, so both
		// sides of the turn are week 1.
		expect(weekNumber("2026-12-27", 0)).toBe(1);
		expect(weekNumber("2026-12-30", 0)).toBe(1);
		expect(weekNumber("2027-01-02", 0)).toBe(1);
		expect(weekNumber("2027-01-03", 0)).toBe(2);
	});

	it("works from any other first day", () => {
		// Saturdays: 1 January 2026 is a Thursday, so week 1 opens on 27 December.
		expect(weekNumber("2025-12-27", 6)).toBe(1);
		expect(weekNumber("2026-01-02", 6)).toBe(1);
		expect(weekNumber("2026-01-03", 6)).toBe(2);
		// Saturdays: 2025 starts on a Wednesday, so its week 1 opens on 28 Dec 2024.
		expect(weekNumber("2024-12-28", 6)).toBe(1);
		expect(weekNumber("2025-01-03", 6)).toBe(1);
	});

	it("never numbers a day zero or below", () => {
		for (const weekStart of [0, 2, 3, 4, 5, 6]) {
			expect(weekNumber("2026-01-01", weekStart)).toBe(1);
			expect(weekNumber("2026-06-15", weekStart)).toBeGreaterThan(20);
		}
	});
});

describe("dayOfYear", () => {
	it("counts from 1 on the first of January", () => {
		expect(dayOfYear("2026-01-01")).toBe(1);
		expect(dayOfYear("2026-01-02")).toBe(2);
		expect(dayOfYear("2026-12-31")).toBe(365);
	});

	it("counts the leap day", () => {
		expect(dayOfYear("2028-02-28")).toBe(59);
		expect(dayOfYear("2028-02-29")).toBe(60);
		expect(dayOfYear("2028-03-01")).toBe(61);
		expect(dayOfYear("2028-12-31")).toBe(366);
	});

	it("does not have one in a common year", () => {
		expect(dayOfYear("2026-02-28")).toBe(59);
		expect(dayOfYear("2026-03-01")).toBe(60);
	});
});
