import { describe, expect, it } from "vitest";
import {
	MARK_GAP,
	MARK_GAP_TIGHT,
	MARK_SIZE,
	MARK_SLOTS,
	MARKERS_SQUARES_CLASS,
	SMALL_MARK_SLOTS,
	dayMarkPlan,
	markRowWidth,
	markerColor,
	squareMarkers,
} from "./marks";

describe("markRowWidth", () => {
	it("is a row of six 5px marks with 2px between them", () => {
		expect(markRowWidth()).toBe(40);
		expect(markRowWidth()).toBe(MARK_SLOTS * MARK_SIZE + (MARK_SLOTS - 1) * MARK_GAP);
	});

	it("is 35px with the tight gap — the row a cramped cell still holds", () => {
		expect(markRowWidth(MARK_SLOTS, MARK_GAP_TIGHT)).toBe(35);
	});

	it("counts no gap after the last mark", () => {
		expect(markRowWidth(1)).toBe(MARK_SIZE);
		expect(markRowWidth(3)).toBe(19);
		expect(markRowWidth(3, MARK_GAP_TIGHT)).toBe(17);
	});
});

describe("dayMarkPlan", () => {
	it("draws everything when the day fits", () => {
		expect(dayMarkPlan(0, 0)).toEqual({ events: 0, tasks: 0, more: false });
		expect(dayMarkPlan(1, 0)).toEqual({ events: 1, tasks: 0, more: false });
		expect(dayMarkPlan(2, 1)).toEqual({ events: 2, tasks: 1, more: false });
		expect(dayMarkPlan(0, 2)).toEqual({ events: 0, tasks: 2, more: false });
	});

	it("draws the full six, and no +, at exactly the cap", () => {
		expect(dayMarkPlan(6, 0)).toEqual({ events: 6, tasks: 0, more: false });
		expect(dayMarkPlan(3, 3)).toEqual({ events: 3, tasks: 3, more: false });
		expect(dayMarkPlan(0, 6)).toEqual({ events: 0, tasks: 6, more: false });
	});

	it("shows five marks and a + past six items", () => {
		expect(dayMarkPlan(7, 0)).toEqual({ events: 5, tasks: 0, more: true });
		expect(dayMarkPlan(0, 7)).toEqual({ events: 0, tasks: 5, more: true });
		expect(dayMarkPlan(4, 4)).toEqual({ events: 4, tasks: 1, more: true });
	});

	it("keeps events first: a day of many events shows no task ring", () => {
		expect(dayMarkPlan(9, 3)).toEqual({ events: 5, tasks: 0, more: true });
		expect(dayMarkPlan(3, 9)).toEqual({ events: 3, tasks: 2, more: true });
	});

	it("works for a smaller cell too — the slots are the only thing that changes", () => {
		expect(dayMarkPlan(2, 1, SMALL_MARK_SLOTS)).toEqual({ events: 2, tasks: 1, more: false });
		expect(dayMarkPlan(3, 0, SMALL_MARK_SLOTS)).toEqual({ events: 3, tasks: 0, more: false });
		expect(dayMarkPlan(4, 0, SMALL_MARK_SLOTS)).toEqual({ events: 2, tasks: 0, more: true });
		expect(dayMarkPlan(2, 2, SMALL_MARK_SLOTS)).toEqual({ events: 2, tasks: 0, more: true });
		expect(dayMarkPlan(0, 3, SMALL_MARK_SLOTS)).toEqual({ events: 0, tasks: 3, more: false });
		expect(dayMarkPlan(0, 5, SMALL_MARK_SLOTS)).toEqual({ events: 0, tasks: 2, more: true });
	});

	it("never draws more marks than it says it draws", () => {
		for (let events = 0; events <= 9; events++) {
			for (let tasks = 0; tasks <= 9; tasks++) {
				const plan = dayMarkPlan(events, tasks);
				expect(plan.events + plan.tasks).toBeLessThanOrEqual(MARK_SLOTS);
				expect(plan.events).toBeLessThanOrEqual(events);
				expect(plan.tasks).toBeLessThanOrEqual(tasks);
				// A `+` means something is left out; no `+` means nothing is.
				expect(plan.more).toBe(events + tasks > MARK_SLOTS);
				if (!plan.more) {
					expect(plan.events).toBe(events);
					expect(plan.tasks).toBe(tasks);
				}
			}
		}
	});

	it("reads a negative count as none", () => {
		expect(dayMarkPlan(-1, 2)).toEqual({ events: 0, tasks: 2, more: false });
	});
});

describe("squareMarkers", () => {
	it("squares the marks only for the Squares setting", () => {
		expect(squareMarkers("squares")).toBe(true);
		expect(squareMarkers("dots")).toBe(false);
	});

	it("rounds them for a missing setting — dots are the default", () => {
		expect(squareMarkers(undefined)).toBe(false);
	});

	it("names the one class a view root and the popup's shell both wear", () => {
		expect(MARKERS_SQUARES_CLASS).toBe("lam-markers-squares");
	});
});

describe("markerColor", () => {
	it("passes a calendar colour through untouched", () => {
		expect(markerColor("#e93147")).toBe("#e93147");
		expect(markerColor("rgb(20, 30, 40)")).toBe("rgb(20, 30, 40)");
	});

	it("trims what a picker or a stored value left around it", () => {
		expect(markerColor("  #e93147 ")).toBe("#e93147");
	});

	it('answers "" for a calendar with no colour, so CSS picks the fallback', () => {
		expect(markerColor("")).toBe("");
		expect(markerColor("   ")).toBe("");
		expect(markerColor(undefined)).toBe("");
		expect(markerColor(null)).toBe("");
	});

	it("treats a leftover none/undefined/null as no colour — it paints nothing", () => {
		expect(markerColor("none")).toBe("");
		expect(markerColor("NONE")).toBe("");
		expect(markerColor("transparent")).toBe("");
		expect(markerColor("undefined")).toBe("");
		expect(markerColor("null")).toBe("");
	});
});
