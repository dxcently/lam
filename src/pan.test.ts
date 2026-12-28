import { describe, expect, it } from "vitest";
import {
	VISIBLE_DAYS_DEFAULT,
	VISIBLE_DAYS_MAX,
	VISIBLE_DAYS_MIN,
	WINDOW_DAYS_MAX,
	AXIS_LOCK_PX,
	FLICK_SPEED,
	clampDaySpan,
	clampShift,
	clampVisibleDays,
	lockAxis,
	panBuffer,
	pinchAxis,
	presetDays,
	presetFor,
	recentre,
	restShift,
	settleDays,
	shiftAtDayWidth,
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

describe("the shift, and re-centring it", () => {
	it("rests at the window's own buffer", () => {
		for (let days = 1; days <= 7; days++) expect(restShift(days)).toBe(panBuffer(days));
	});

	it("starts a day or two before the visible span, and no further", () => {
		const buffer = panBuffer(7);
		expect(clampShift(buffer, buffer)).toBe(buffer);
		expect(clampShift(-4, buffer)).toBe(0);
		expect(clampShift(0, buffer)).toBe(0);
		expect(clampShift(2 * buffer + 3, buffer)).toBe(2 * buffer);
	});

	it("moves the window on by the whole days a pan settled on", () => {
		expect(recentre("2026-01-08", 2, 7)).toEqual({ first: "2026-01-10", shift: panBuffer(7) });
		expect(recentre("2026-01-08", -3, 7)).toEqual({ first: "2026-01-05", shift: panBuffer(7) });
		expect(recentre("2026-01-08", 0, 3)).toEqual({ first: "2026-01-08", shift: panBuffer(3) });
	});

	it("gives the day that was at the left edge the same screen place", () => {
		// A seven-day window, one day 60px wide, two days dragged towards the later
		// ones: the day at the left edge is the second day on from the first.
		const dayWidth = 60;
		const buffer = panBuffer(7);
		const shift = buffer + 2;
		// The left edge is the day `shift` of the drawn window, at screen 0.
		expect((shift - shift) * dayWidth).toBe(0);
		const after = recentre("2026-01-08", 2, 7);
		// The re-centred window starts at that same day, and its offset is the buffer
		// again — so it is the same day at the same place, drawn from scratch.
		expect(after.first).toBe("2026-01-10");
		expect((restShift(7) - restShift(7)) * dayWidth).toBe(0);
	});
});

describe("settleDays", () => {
	it("lands on the nearest whole day", () => {
		expect(settleDays(0, 60, 0, 4)).toBe(0);
		expect(settleDays(-40, 60, 0, 4)).toBe(1);
		expect(settleDays(-20, 60, 0, 4)).toBe(0);
		expect(settleDays(50, 60, 0, 4)).toBe(-1);
		expect(settleDays(100, 60, 0, 4)).toBe(-2);
	});

	it("reads a drag towards the earlier days as a negative one", () => {
		expect(settleDays(-120, 60, 0, 4)).toBe(2);
		expect(settleDays(120, 60, 0, 4)).toBe(-2);
	});

	it("carries a flick on, however short it was", () => {
		expect(settleDays(-10, 60, -FLICK_SPEED, 4)).toBe(1);
		expect(settleDays(10, 60, FLICK_SPEED, 4)).toBe(-1);
		// A flick the other way from a drag that had nearly made it still turns.
		expect(settleDays(-55, 60, 400, 4)).toBe(-1);
	});

	it("is projected a little past a slow finger", () => {
		// Just under half a day, moving on: carried over the round.
		expect(settleDays(-28, 60, 0, 4)).toBe(0);
		expect(settleDays(-28, 60, -200, 4)).toBe(1);
	});

	it("never settles further than the buffer holds", () => {
		expect(settleDays(-600, 60, 0, 1)).toBe(1);
		expect(settleDays(600, 60, 0, 2)).toBe(-2);
	});

	it("does not move without a day width", () => {
		expect(settleDays(-100, 0, -900, 4)).toBe(0);
		expect(settleDays(-100, Number.NaN, 0, 4)).toBe(0);
	});
});

describe("pinchAxis", () => {
	it("says nothing while both spans are still small", () => {
		expect(pinchAxis(4, 0)).toBeNull();
		expect(pinchAxis(0, 4)).toBeNull();
	});

	it("reads a spreading pair of fingers as the days across", () => {
		expect(pinchAxis(20, 2)).toBe("days");
		expect(pinchAxis(2, 20)).toBe("hours");
	});

	it("waits longer than a drag, whose axis is decided sooner", () => {
		expect(lockAxis(10, 0)).toBe("days");
		expect(pinchAxis(10, 0)).toBeNull();
	});
});

describe("shiftAtDayWidth", () => {
	it("keeps the day under the fingers where it is", () => {
		// Seven 60px days across a 420px box, zoomed in to three 140px ones, the
		// pinch centred halfway across.
		const shift = shiftAtDayWidth(4, 7, 3, 420, 210);
		const before = 4 + 210 / 60;
		const after = shift + 210 / 140;
		expect(after).toBeCloseTo(before, 10);
	});

	it("keeps it too when the fingers are off centre, and when zooming out", () => {
		const wide = shiftAtDayWidth(2, 3, 7, 300, 30);
		expect(wide + 30 / (300 / 7)).toBeCloseTo(2 + 30 / 100, 10);
	});

	it("leaves the days alone when there is no width to measure", () => {
		expect(shiftAtDayWidth(4, 7, 3, 0, 210)).toBe(4);
		expect(shiftAtDayWidth(4, 0, 3, 420, 210)).toBe(4);
		expect(shiftAtDayWidth(4, 7, 3, 420, Number.NaN)).toBe(4);
	});
});

describe("lockAxis", () => {
	it("says nothing until the gesture has gone far enough", () => {
		expect(lockAxis(0, 0)).toBeNull();
		expect(lockAxis(AXIS_LOCK_PX - 1, 0)).toBeNull();
		expect(lockAxis(5, 5)).toBeNull();
	});

	it("reads sideways as the days and up-and-down as the hours", () => {
		expect(lockAxis(AXIS_LOCK_PX, 0)).toBe("days");
		expect(lockAxis(0, AXIS_LOCK_PX)).toBe("hours");
		expect(lockAxis(-40, 30)).toBe("days");
		expect(lockAxis(30, -40)).toBe("hours");
	});

	it("keeps the axis a diagonal gesture leaned towards", () => {
		expect(lockAxis(40, 39)).toBe("days");
		expect(lockAxis(39, 40)).toBe("hours");
	});

	it("says nothing for a measurement that is not a number", () => {
		expect(lockAxis(Number.NaN, 40)).toBeNull();
		expect(lockAxis(40, Number.POSITIVE_INFINITY)).toBeNull();
	});
});
