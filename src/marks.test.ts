import { describe, expect, it } from "vitest";
import {
	MARK_GAP,
	MARK_GAP_TIGHT,
	MARK_SIZE,
	MARK_SLOTS,
	MARKERS_DOTS_CLASS,
	MARKERS_SQUARES_CLASS,
	MARKERS_SQUIRCLES_CLASS,
	MARKER_STYLE_CLASSES,
	SMALL_MARK_SLOTS,
	dayMarkPlan,
	markRowWidth,
	markerColor,
	markerStyleClass,
	readMarkerStyle,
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

describe("markerStyleClass", () => {
	it("names one root class per style, and squares and squircles differ", () => {
		expect(markerStyleClass("dots")).toBe(MARKERS_DOTS_CLASS);
		expect(markerStyleClass("squares")).toBe(MARKERS_SQUARES_CLASS);
		expect(markerStyleClass("squircles")).toBe(MARKERS_SQUIRCLES_CLASS);
		expect(MARKERS_DOTS_CLASS).toBe("lam-markers-dots");
		expect(MARKERS_SQUARES_CLASS).toBe("lam-markers-squares");
		expect(MARKERS_SQUIRCLES_CLASS).toBe("lam-markers-squircles");
	});

	it("rounds them for a missing setting — dots are the default", () => {
		expect(markerStyleClass(undefined)).toBe(MARKERS_DOTS_CLASS);
	});

	it("lists every class a root may wear, so one style replaces the last", () => {
		expect(MARKER_STYLE_CLASSES).toEqual([MARKERS_DOTS_CLASS, MARKERS_SQUARES_CLASS, MARKERS_SQUIRCLES_CLASS]);
		const named = (["dots", "squares", "squircles"] as const).map((style) => markerStyleClass(style));
		expect(new Set(named).size).toBe(3);
		for (const cls of named) expect(MARKER_STYLE_CLASSES).toContain(cls);
	});
});

describe("readMarkerStyle", () => {
	it("keeps every style this version draws", () => {
		expect(readMarkerStyle("dots")).toBe("dots");
		expect(readMarkerStyle("squares")).toBe("squares");
		expect(readMarkerStyle("squircles")).toBe("squircles");
	});

	it("falls back to dots for a missing or unknown stored value", () => {
		expect(readMarkerStyle(undefined)).toBe("dots");
		expect(readMarkerStyle(null)).toBe("dots");
		expect(readMarkerStyle("")).toBe("dots");
		expect(readMarkerStyle("triangles")).toBe("dots");
		expect(readMarkerStyle(3)).toBe("dots");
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
