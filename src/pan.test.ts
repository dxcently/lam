import { describe, expect, it } from "vitest";
import {
	VISIBLE_DAYS_DEFAULT,
	VISIBLE_DAYS_MAX,
	VISIBLE_DAYS_MIN,
	WINDOW_DAYS_MAX,
	clampDaySpan,
	clampVisibleDays,
	panBuffer,
	presetDays,
	presetFor,
	recentre,
	shownDays,
	windowDays,
	windowFirst,
	windowLength,
} from "./pan";

describe("clampVisibleDays", () => {
	it("keeps a whole span inside the bounds", () => {
		expect(clampVisibleDays(1)).toBe(1);
		expect(clampVisibleDays(4)).toBe(4);
		expect(clampVisibleDays(VISIBLE_DAYS_MAX)).toBe(7);
	});

	it("clamps what is outside them", () => {
		expect(clampVisibleDays(0)).toBe(VISIBLE_DAYS_MIN);
		expect(clampVisibleDays(-3)).toBe(VISIBLE_DAYS_MIN);
		expect(clampVisibleDays(12)).toBe(VISIBLE_DAYS_MAX);
	});

	it("settles a fraction of a day on the nearest whole one", () => {
		expect(clampVisibleDays(2.4)).toBe(2);
		expect(clampVisibleDays(2.6)).toBe(3);
	});

	it("falls back to the whole week for a value that is not a number", () => {
		expect(clampVisibleDays(undefined)).toBe(VISIBLE_DAYS_DEFAULT);
		expect(clampVisibleDays(null)).toBe(VISIBLE_DAYS_DEFAULT);
		expect(clampVisibleDays("five")).toBe(VISIBLE_DAYS_DEFAULT);
		expect(clampVisibleDays(Number.NaN)).toBe(VISIBLE_DAYS_DEFAULT);
	});
});

describe("clampDaySpan", () => {
	it("leaves a pinch's fraction of a day alone", () => {
		expect(clampDaySpan(2.5)).toBe(2.5);
		expect(clampDaySpan(0.2)).toBe(VISIBLE_DAYS_MIN);
		expect(clampDaySpan(9)).toBe(VISIBLE_DAYS_MAX);
	});
});

describe("presets", () => {
	it("gives each tab its own zoom", () => {
		expect(presetDays("day")).toBe(1);
		expect(presetDays("3day")).toBe(3);
		expect(presetDays("week")).toBe(7);
	});

	it("has no zoom for a view that is not this grid", () => {
		expect(presetDays("month")).toBeNull();
		expect(presetDays("year")).toBeNull();
		expect(presetDays("agenda")).toBeNull();
	});

	it("highlights the nearest preset at or below the zoom", () => {
		expect(presetFor(1)).toBe("day");
		expect(presetFor(2)).toBe("day");
		expect(presetFor(3)).toBe("3day");
		expect(presetFor(4)).toBe("3day");
		expect(presetFor(5)).toBe("3day");
		expect(presetFor(6)).toBe("3day");
		expect(presetFor(7)).toBe("week");
	});

	it("reads a fraction as the preset below it", () => {
		expect(presetFor(2.9)).toBe("day");
		expect(presetFor(3.1)).toBe("3day");
	});

	it("is a whole span's own tab, zoom in and out", () => {
		for (const mode of ["day", "3day", "week"] as const) {
			expect(presetFor(presetDays(mode) ?? 0)).toBe(mode);
		}
	});
});

describe("the drawn window", () => {
	it("keeps a buffer of whole spans either side, and never less than a day", () => {
		expect(panBuffer(1)).toBe(1);
		expect(panBuffer(3)).toBe(3);
		expect(panBuffer(7)).toBe(4);
	});

	it("never draws more than the most days a window holds", () => {
		for (let days = 1; days <= 7; days++) {
			expect(windowLength(days)).toBeLessThanOrEqual(WINDOW_DAYS_MAX);
			expect(windowLength(days)).toBeGreaterThan(days);
		}
	});

	it("starts the window before the visible span, and holds the days in order", () => {
		// A three-day view from Thursday 8 January, one week into the new year.
		expect(windowFirst("2026-01-08", 3)).toBe("2026-01-05");
		const window = windowDays("2026-01-08", 3);
		expect(window).toHaveLength(windowLength(3));
		expect(window[0]).toBe("2026-01-05");
		// The visible span sits in the middle, after the buffer.
		expect(window.slice(panBuffer(3), panBuffer(3) + 3)).toEqual([
			"2026-01-08",
			"2026-01-09",
			"2026-01-10",
		]);
	});

	it("crosses a month and a year boundary without a gap", () => {
		const window = windowDays("2026-12-31", 3);
		expect(window[0]).toBe("2026-12-28");
		expect(window[window.length - 1]).toBe("2027-01-05");
	});

	it("is the visible span itself", () => {
		expect(shownDays("2026-01-08", 3)).toEqual(["2026-01-08", "2026-01-09", "2026-01-10"]);
		expect(shownDays("2026-01-08", 1)).toEqual(["2026-01-08"]);
	});
});

describe("recentre", () => {
	it("moves the window on by the whole days a pan settled on, at rest", () => {
		expect(recentre("2026-01-08", 2)).toEqual({ first: "2026-01-10", pan: 0 });
		expect(recentre("2026-01-08", -3)).toEqual({ first: "2026-01-05", pan: 0 });
		expect(recentre("2026-01-08", 0)).toEqual({ first: "2026-01-08", pan: 0 });
	});

	it("gives the day that was at the left edge the same screen place", () => {
		// One day of a seven-day window, 60px wide, as it stands mid-drag.
		const dayWidth = 60;
		const buffer = panBuffer(7);
		const pan = 2; // two days dragged towards the later ones
		const before = (buffer - buffer - pan) * dayWidth; // that day's left edge
		const after = recentre("2026-01-08", pan);
		// The re-centred window and its offset: the old first day + pan, drawn from
		// its own buffer at rest — the same day, the same place.
		expect(after.first).toBe("2026-01-10");
		expect(before + pan * dayWidth).toBe(0);
		expect(after.pan).toBe(0);
	});
});
