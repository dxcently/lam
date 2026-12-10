import { describe, expect, it } from "vitest";
import { expandOccurrences, parseRecurrence } from "./recur";

describe("parseRecurrence", () => {
	it("parses the simple frequencies", () => {
		expect(parseRecurrence("every day").kind).toBe("daily");
		expect(parseRecurrence("every week").kind).toBe("weekly");
		expect(parseRecurrence("every month").kind).toBe("monthly");
		expect(parseRecurrence("every year").kind).toBe("yearly");
	});

	it("parses intervals", () => {
		expect(parseRecurrence("every 3 days")).toMatchObject({ kind: "daily", interval: 3 });
		expect(parseRecurrence("every 2 weeks")).toMatchObject({ kind: "weekly", interval: 2 });
		expect(parseRecurrence("every 6 months")).toMatchObject({ kind: "monthly", interval: 6 });
		expect(parseRecurrence("every 4 years")).toMatchObject({ kind: "yearly", interval: 4 });
	});

	it("parses weekdays", () => {
		expect(parseRecurrence("every week on Monday, Thursday")).toMatchObject({
			kind: "weekly",
			weekdays: [1, 4],
		});
		expect(parseRecurrence("every week on tue and sun")).toMatchObject({ kind: "weekly", weekdays: [2, 7] });
	});

	it("parses days of the month", () => {
		expect(parseRecurrence("every month on the 1st")).toMatchObject({ kind: "monthly", monthDays: [1] });
		expect(parseRecurrence("every month on the 15th")).toMatchObject({ kind: "monthly", monthDays: [15] });
		expect(parseRecurrence("every month on the last")).toMatchObject({ kind: "monthly", monthDays: ["last"] });
	});

	it("knows when done is not projectable", () => {
		expect(parseRecurrence("when done").kind).toBe("whenDone");
		expect(parseRecurrence("🔁 when done").kind).toBe("whenDone");
	});

	it("marks unrecognised rules as unknown", () => {
		expect(parseRecurrence("every other day").kind).toBe("unknown");
		expect(parseRecurrence("whenever").kind).toBe("unknown");
		expect(parseRecurrence("every week on Blursday").kind).toBe("unknown");
	});
});

describe("expandOccurrences", () => {
	it("expands a daily rule", () => {
		expect(expandOccurrences("every day", "2026-01-01", "2026-01-05")).toEqual([
			"2026-01-02",
			"2026-01-03",
			"2026-01-04",
			"2026-01-05",
		]);
	});

	it("expands every N days", () => {
		expect(expandOccurrences("every 3 days", "2026-01-01", "2026-01-10")).toEqual([
			"2026-01-04",
			"2026-01-07",
			"2026-01-10",
		]);
	});

	it("expands a plain weekly rule", () => {
		expect(expandOccurrences("every week", "2026-01-01", "2026-01-22")).toEqual([
			"2026-01-08",
			"2026-01-15",
			"2026-01-22",
		]);
	});

	it("expands every N weeks", () => {
		expect(expandOccurrences("every 2 weeks", "2026-01-05", "2026-02-10")).toEqual([
			"2026-01-19",
			"2026-02-02",
		]);
	});

	it("expands weekly weekdays from the task's week", () => {
		// 2026-01-01 is a Thursday; Mondays and Thursdays follow from that week.
		expect(expandOccurrences("every week on Monday, Thursday", "2026-01-01", "2026-01-15")).toEqual([
			"2026-01-05",
			"2026-01-08",
			"2026-01-12",
			"2026-01-15",
		]);
	});

	it("expands monthly on the same day, clamped to short months", () => {
		expect(expandOccurrences("every month", "2026-01-31", "2026-04-30")).toEqual([
			"2026-02-28",
			"2026-03-31",
			"2026-04-30",
		]);
	});

	it("expands every N months", () => {
		expect(expandOccurrences("every 3 months", "2026-01-15", "2026-10-15")).toEqual([
			"2026-04-15",
			"2026-07-15",
			"2026-10-15",
		]);
	});

	it("expands a named day of the month", () => {
		expect(expandOccurrences("every month on the 1st", "2026-01-01", "2026-03-31")).toEqual([
			"2026-02-01",
			"2026-03-01",
		]);
	});

	it("expands the last day of the month", () => {
		expect(expandOccurrences("every month on the last", "2026-01-15", "2026-03-31")).toEqual([
			"2026-01-31",
			"2026-02-28",
			"2026-03-31",
		]);
	});

	it("expands yearly, skipping 29 February in common years", () => {
		expect(expandOccurrences("every year", "2024-02-29", "2029-01-01")).toEqual(["2028-02-29"]);
	});

	it("expands nothing for when done or unparseable rules", () => {
		expect(expandOccurrences("when done", "2026-01-01", "2026-12-31")).toEqual([]);
		expect(expandOccurrences("every other day", "2026-01-01", "2026-12-31")).toEqual([]);
	});

	it("never returns the start date itself", () => {
		expect(expandOccurrences("every day", "2026-01-01", "2026-01-01")).toEqual([]);
	});

	it("respects the occurrence cap", () => {
		expect(expandOccurrences("every day", "2026-01-01", "2027-12-31", 5)).toHaveLength(5);
	});

	it("projects into a window far from the anchor without collecting the gap", () => {
		const dates = expandOccurrences("every day", "2020-01-01", "2026-01-10", 400, "2026-01-08");
		expect(dates).toEqual(["2026-01-08", "2026-01-09", "2026-01-10"]);
	});

	it("refuses an inverted window", () => {
		expect(expandOccurrences("every day", "2026-02-01", "2026-01-01")).toEqual([]);
	});
});
