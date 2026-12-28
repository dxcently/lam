import { describe, expect, it } from "vitest";
import {
	MARK_COUNT_GAP,
	MARK_COUNT_SIZE,
	MARK_GAP,
	MARK_GAP_TIGHT,
	MARK_ICON_ROW,
	MARK_ICON_SIZE,
	MARK_SIZE,
	MARK_SLOTS,
	MARKERS_DOTS_CLASS,
	MARKERS_PER_DAY_DEFAULT,
	MARKERS_PER_DAY_MAX,
	MARKERS_PER_DAY_MIN,
	MARKERS_SQUARES_CLASS,
	MARKERS_SQUIRCLES_CLASS,
	MARKER_STYLE_CLASSES,
	PANEL_CELL_HEIGHT,
	PANEL_COUNT_SIZE,
	SMALL_MARK_SLOTS,
	clampMarkersPerDay,
	countLineHeight,
	countWidth,
	dayMarkPlan,
	fitDayMarks,
	fitMarks,
	markRowWidth,
	markRows,
	markRowsInHeight,
	markRoom,
	hiddenMarkCount,
	hiddenMarkLabel,
	markerColor,
	markerStyleClass,
	readMarkerStyle,
	type MarksRoom,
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

	it("takes the cap \"Markers per day\" gives it — three, six, ten", () => {
		expect(dayMarkPlan(3, 0, 3)).toEqual({ events: 3, tasks: 0, more: false });
		expect(dayMarkPlan(4, 0, 3)).toEqual({ events: 2, tasks: 0, more: true });
		expect(dayMarkPlan(10, 0, 10)).toEqual({ events: 10, tasks: 0, more: false });
		expect(dayMarkPlan(11, 0, 10)).toEqual({ events: 9, tasks: 0, more: true });
		expect(dayMarkPlan(6, 6, 10)).toEqual({ events: 6, tasks: 3, more: true });
		for (const cap of [3, 4, 5, 6, 7, 8, 9, 10]) {
			expect(dayMarkPlan(cap, 0, cap).more).toBe(false);
			const over = dayMarkPlan(cap + 1, 0, cap);
			expect(over.more).toBe(true);
			expect(over.events).toBe(cap - 1);
		}
	});

	it("never draws more marks than its cap", () => {
		for (const cap of [3, 6, 10]) {
			for (let events = 0; events <= 12; events++) {
				for (let tasks = 0; tasks <= 12; tasks++) {
					const plan = dayMarkPlan(events, tasks, cap);
					expect(plan.events + plan.tasks).toBeLessThanOrEqual(plan.more ? cap - 1 : cap);
					expect(plan.more).toBe(events + tasks > cap);
				}
			}
		}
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

describe("clampMarkersPerDay", () => {
	it("keeps a whole number in the range as stored", () => {
		expect(clampMarkersPerDay(3)).toBe(3);
		expect(clampMarkersPerDay(6)).toBe(6);
		expect(clampMarkersPerDay(10)).toBe(10);
	});

	it("pulls a number outside 3–10 to the nearer end", () => {
		expect(clampMarkersPerDay(0)).toBe(MARKERS_PER_DAY_MIN);
		expect(clampMarkersPerDay(2)).toBe(MARKERS_PER_DAY_MIN);
		expect(clampMarkersPerDay(-4)).toBe(MARKERS_PER_DAY_MIN);
		expect(clampMarkersPerDay(11)).toBe(MARKERS_PER_DAY_MAX);
		expect(clampMarkersPerDay(500)).toBe(MARKERS_PER_DAY_MAX);
	});

	it("rounds a fraction — half a mark is not a count", () => {
		expect(clampMarkersPerDay(6.4)).toBe(6);
		expect(clampMarkersPerDay(7.6)).toBe(8);
	});

	it("answers the default for anything that is not a number", () => {
		expect(MARKERS_PER_DAY_DEFAULT).toBe(6);
		expect(clampMarkersPerDay(undefined)).toBe(6);
		expect(clampMarkersPerDay(null)).toBe(6);
		expect(clampMarkersPerDay("8")).toBe(6);
		expect(clampMarkersPerDay("")).toBe(6);
		expect(clampMarkersPerDay(true)).toBe(6);
		expect(clampMarkersPerDay({})).toBe(6);
		expect(clampMarkersPerDay(NaN)).toBe(6);
		expect(clampMarkersPerDay(Infinity)).toBe(6);
	});

	it("feeds the plan straight — a clamped cap is the cap it draws", () => {
		expect(dayMarkPlan(clampMarkersPerDay(2) + 1, 0, clampMarkersPerDay(2))).toEqual({
			events: 2,
			tasks: 0,
			more: true,
		});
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

describe("markRows", () => {
	it("wraps by width, not by count", () => {
		const gap = MARK_GAP;
		expect(markRows([], 40, gap)).toBe(0);
		expect(markRows(new Array(6).fill(MARK_SIZE), 40, gap)).toBe(1);
		// Six 13px emoji are two per row in a 33px-wide cell.
		expect(markRows(new Array(6).fill(13), 33, gap)).toBe(3);
	});
});

describe("fitMarks", () => {
	const gap = MARK_GAP;
	const dot = MARK_SIZE;
	const emoji = 13;

	it("draws every dot when a day's dots fit", () => {
		expect(fitMarks(new Array(6).fill(dot), 40, 2, gap)).toBe(6);
		expect(fitMarks([], 40, 2, gap)).toBe(0);
	});

	it("mixes dots and emoji by their own widths", () => {
		// 40px holds six 5px dots a row, but only two emoji.
		expect(fitMarks([dot, emoji, dot, emoji], 40, 2, gap)).toBe(4);
		expect(fitMarks([emoji, emoji, dot, dot, dot], 40, 2, gap)).toBe(5);
	});

	it("drops emoji from the end until they fit in two rows", () => {
		const sixEmoji = new Array(6).fill(emoji);
		// Two per row: six is three rows, so four of them stay.
		expect(fitMarks(sixEmoji, 40, 2, gap)).toBe(4);
		expect(fitMarks([emoji, emoji, emoji], 20, 2, gap)).toBe(2);
	});

	it("uses the three rows a panel cell has room for", () => {
		// 60px holds three 16px emoji a row, so eight still fit in three rows.
		const panel = 16;
		expect(fitMarks(new Array(8).fill(panel), 60, 3, gap)).toBe(8);
		expect(fitMarks(new Array(10).fill(panel), 60, 3, gap)).toBe(9);
	});

	it("keeps items that exactly fill the rows", () => {
		expect(fitMarks([emoji, emoji, emoji, emoji], 40, 2, gap)).toBe(4);
		expect(fitMarks([emoji, emoji, emoji, emoji, emoji], 40, 2, gap)).toBe(4);
	});

	it("still draws the one mark a row too narrow for it takes", () => {
		expect(fitMarks([emoji], 4, 2, gap)).toBe(1);
	});
});

describe("markRoom", () => {
	// A panel month cell: 8px of padding, a 16px day number and the cell's 4px gap.
	const cell = {
		top: 100,
		bottom: 230,
		paddingTop: 8,
		paddingBottom: 8,
		borderBottom: 1,
		headBottom: 124,
		gap: 4,
		rowHeight: 15,
		rowGap: 2,
	};

	it("gives a tall cell every row under its day number", () => {
		// 230 - 8 - 1 - 124 - 4 = 93px of free height: five 15px rows with gaps.
		expect(markRoom(cell)).toEqual({ free: 93, rows: 5 });
	});

	it("gives a short cell the one row it always has", () => {
		const short = { ...cell, bottom: 140 };
		expect(markRoom(short).rows).toBe(1);
		expect(markRoom({ ...short, headBottom: 140 }).free).toBe(0);
	});

	it("counts from the cell's own padding when it draws no day number", () => {
		expect(markRoom({ ...cell, headBottom: null }).free).toBe(230 - 8 - 1 - 108 - 4);
	});

	it("never hands back a negative height", () => {
		expect(markRoom({ ...cell, headBottom: 400 })).toEqual({ free: 0, rows: 1 });
	});

	it("takes an emoji's taller row into account", () => {
		// 18px rows with the same 2px gap hold four of the 93px, not five.
		expect(markRoom({ ...cell, rowHeight: 18 }).rows).toBe(4);
	});
});

describe("hiddenMarkCount", () => {
	it("is the day's total less what the cell drew", () => {
		expect(hiddenMarkCount(9, 4)).toBe(5);
		expect(hiddenMarkCount(6, 6)).toBe(0);
	});

	it("never counts fewer than none", () => {
		expect(hiddenMarkCount(2, 6)).toBe(0);
		expect(hiddenMarkCount(0, 0)).toBe(0);
		expect(hiddenMarkCount(Number.NaN, 3)).toBe(0);
	});
});

describe("hiddenMarkLabel", () => {
	it("is the corner's +N", () => {
		expect(hiddenMarkLabel(3)).toBe("+3");
		expect(hiddenMarkLabel(12)).toBe("+12");
	});

	it("says nothing when nothing is hidden", () => {
		expect(hiddenMarkLabel(0)).toBe("");
		expect(hiddenMarkLabel(-2)).toBe("");
	});
});

describe("markRowsInHeight", () => {
	// A month cell's emoji: a 15px row and a 2px gap between rows.
	const row = 15;
	const gap = MARK_GAP;

	it("counts a row cut in half as no row at all", () => {
		// 1.5 rows of room (23px) is the one whole row it holds, and no more.
		expect(markRowsInHeight(row + (row + gap) / 2, row, gap)).toBe(1);
		expect(markRowsInHeight(row + gap + row / 2, row, gap)).toBe(1);
	});

	it("counts a second row only once all of it fits", () => {
		expect(markRowsInHeight(row * 2 + gap, row, gap)).toBe(2);
		expect(markRowsInHeight(row * 2 + gap - 1, row, gap)).toBe(1);
		expect(markRowsInHeight(row * 3 + gap * 2, row, gap)).toBe(3);
	});

	it("still offers the one row a cell too short for any has", () => {
		expect(markRowsInHeight(row - 1, row, gap)).toBe(1);
		expect(markRowsInHeight(0, row, gap)).toBe(1);
		expect(markRowsInHeight(-20, row, gap)).toBe(1);
	});

	it("asks nothing of a gap when rows sit flush", () => {
		expect(markRowsInHeight(30, 15, 0)).toBe(2);
		expect(markRowsInHeight(29, 15, 0)).toBe(1);
	});
});

describe("countLineHeight", () => {
	it("is the count's own font size and the gap above it", () => {
		expect(countLineHeight(MARK_COUNT_SIZE)).toBe(MARK_COUNT_SIZE + MARK_COUNT_GAP);
		expect(countLineHeight(11)).toBe(11 + MARK_COUNT_GAP);
	});

	it("never asks for a negative line", () => {
		expect(countLineHeight(-4)).toBe(MARK_COUNT_GAP);
		expect(countLineHeight(Number.NaN)).toBe(MARK_COUNT_GAP);
	});
});

describe("countWidth", () => {
	it("is the label's own digits and the gap beside them", () => {
		expect(countWidth("+3", 9)).toBe(Math.ceil(2 * 9 * 0.62) + MARK_COUNT_GAP);
		expect(countWidth("+12", 11)).toBe(Math.ceil(3 * 11 * 0.62) + MARK_COUNT_GAP);
	});

	it("gives a longer label a wider corner", () => {
		expect(countWidth("+12", 9)).toBeGreaterThan(countWidth("+3", 9));
		expect(countWidth("+3", 11)).toBeGreaterThan(countWidth("+3", 9));
	});

	it("keeps only the gap for a label it cannot measure", () => {
		expect(countWidth("", 9)).toBe(MARK_COUNT_GAP);
		expect(countWidth("+3", Number.NaN)).toBe(MARK_COUNT_GAP);
	});
});

describe("fitDayMarks", () => {
	// A panel month cell's dots: 5px marks, 2px apart, four to a 30px row — and a
	// 15px row of them with a 2px gap.
	const rowWidth = 30;
	const rowHeight = 15;
	const rowGap = 2;
	const gap = MARK_GAP;
	const dot = MARK_SIZE;
	const count = (total: number) => ({ size: MARK_COUNT_SIZE, label: hiddenMarkLabel(total), total });
	const widths = (howMany: number): number[] => new Array(howMany).fill(dot);
	// Five 15px rows and the four 2px gaps between them.
	const fiveRows = 5 * rowHeight + 4 * rowGap;

	it("reserves nothing for a day the cell fits whole", () => {
		const fit = fitDayMarks(widths(3), rowWidth, { free: fiveRows, rows: 5 }, gap, rowHeight, rowGap, count(3));
		expect(fit).toEqual({ drawn: 3, rows: 1, free: fiveRows, countLine: false });
	});

	it("reserves the count's line for a day the cap cut, even where the rows hold", () => {
		// Two slots drawn, eight items: the corner says "+6", so its line is kept.
		const fit = fitDayMarks(widths(2), rowWidth, { free: fiveRows, rows: 5 }, gap, rowHeight, rowGap, count(8));
		expect(fit).toEqual({ drawn: 2, rows: 1, free: fiveRows - countLineHeight(MARK_COUNT_SIZE), countLine: true });
	});

	it("gives an overflowing day the count's line without losing a row it has slack for", () => {
		const room = { free: fiveRows + 10, rows: 5 };
		const fit = fitDayMarks(widths(24), rowWidth, room, gap, rowHeight, rowGap, count(24));
		// 24 marks need six rows; 93px of room less the count's 10px line is still five.
		expect(fit).toEqual({ drawn: 20, rows: 5, free: fiveRows, countLine: true });
	});

	it("loses exactly one row when the count's line is all that does not fit", () => {
		const room = { free: fiveRows, rows: 5 };
		const fit = fitDayMarks(widths(24), rowWidth, room, gap, rowHeight, rowGap, count(24));
		expect(fit).toEqual({ drawn: 16, rows: 4, free: fiveRows - countLineHeight(MARK_COUNT_SIZE), countLine: true });
	});

	it("keeps the only row it has, the count moving to the row's right end", () => {
		const fit = fitDayMarks(widths(11), 60, { free: rowHeight, rows: 1 }, gap, rowHeight, rowGap, count(11));
		// 60px less twice the count's own width still holds three of the eleven marks.
		expect(fit).toEqual({ drawn: 3, rows: 1, free: rowHeight, countLine: false });
		const used = 3 * dot + 2 * gap;
		expect((60 - used) / 2).toBeGreaterThanOrEqual(countWidth(hiddenMarkLabel(11), MARK_COUNT_SIZE));
	});

	it("draws no mark at all in a row too narrow for one beside the count", () => {
		const fit = fitDayMarks(widths(11), rowWidth, { free: rowHeight, rows: 1 }, gap, rowHeight, rowGap, count(11));
		// A 30px row cannot hold a mark AND the count: the corner says what is missing.
		expect(fit).toEqual({ drawn: 0, rows: 0, free: rowHeight, countLine: false });
	});

	it("never loses the one row a cell too short for the count's line has", () => {
		// The line would eat the whole row, so the row is kept at full height.
		const tall = { size: 40, label: "+11", total: 11 };
		const fit = fitDayMarks(widths(11), 60, { free: rowHeight, rows: 1 }, gap, rowHeight, rowGap, tall);
		expect(fit.free).toBe(rowHeight);
		expect(fit.countLine).toBe(false);
	});

	it("reserves nothing at all for an empty day", () => {
		expect(fitDayMarks([], rowWidth, { free: fiveRows, rows: 5 }, gap, rowHeight, rowGap, count(0))).toEqual({
			drawn: 0,
			rows: 0,
			free: fiveRows,
			countLine: false,
		});
	});
});

describe("a phone panel cell against the sidebar's", () => {
	// The boxes styles.css gives each cell (0.6.48). A month cell's emoji is an
	// 11px glyph in a box with 1px above and below: a 13px row.
	const emoji = MARK_ICON_ROW;
	const rowGap = MARK_GAP;

	/** A day cell's room, from its height, its head line and its own gap. */
	function cellRoom(height: number, head: number, gap: number): MarksRoom {
		return markRoom({
			top: 0,
			bottom: height,
			paddingTop: 3,
			paddingBottom: 3,
			borderBottom: 1,
			headBottom: 3 + head,
			gap,
			rowHeight: emoji,
			rowGap,
		});
	}

	// The phone panel: the narrow grid's fixed 72px row, an 18px head, the 2px gap.
	const panelRoom = cellRoom(PANEL_CELL_HEIGHT, 18, 2);
	// The sidebar: the compact grid's 48px row, the same tight padding and head.
	const sideRoom = cellRoom(48, 14, 0);
	// The sidebar's view caps its marks at two rows, whatever the room says.
	const sideRows: MarksRoom = { free: sideRoom.free, rows: Math.min(2, sideRoom.rows) };

	it("is 72px: two emoji rows and the count's own line under the day number", () => {
		const sum = 3 + 3 + 18 + 2 + (emoji * 2 + MARK_GAP) + countLineHeight(PANEL_COUNT_SIZE) + 1 + 5;
		expect(sum).toBe(PANEL_CELL_HEIGHT);
		expect(PANEL_CELL_HEIGHT).toBe(72);
		// 72 less 3+3 of padding, the 1px hairline, the 18px head and its 2px gap.
		expect(panelRoom.free).toBe(45);
		expect(panelRoom.rows).toBe(3);
	});

	it("draws at least as many of twelve emoji as the sidebar does, and counts the rest", () => {
		const widths = new Array(12).fill(MARK_ICON_SIZE);
		const panel = fitDayMarks(
			widths,
			44,
			panelRoom,
			MARK_GAP,
			emoji,
			rowGap,
			{ size: PANEL_COUNT_SIZE, label: hiddenMarkLabel(12), total: 12 },
		);
		const sidebar = fitDayMarks(
			widths,
			35,
			sideRows,
			MARK_GAP_TIGHT,
			emoji,
			rowGap,
			{ size: MARK_COUNT_SIZE, label: hiddenMarkLabel(12), total: 12 },
		);
		// Two rows of three across a 44px cell, and the count's own line under them.
		expect(panel.drawn).toBe(6);
		expect(panel.countLine).toBe(true);
		expect(panel.free).toBe(panelRoom.free - countLineHeight(PANEL_COUNT_SIZE));
		expect(panel.drawn).toBeGreaterThanOrEqual(sidebar.drawn);
	});

	it("is never behind the sidebar's cell, however narrow the phone's column is", () => {
		const widths = new Array(12).fill(MARK_ICON_SIZE);
		for (let panelWidth = 30; panelWidth <= 44; panelWidth++) {
			const gap = panelWidth <= 40 ? MARK_GAP_TIGHT : MARK_GAP;
			const panel = fitDayMarks(
				widths,
				panelWidth,
				panelRoom,
				gap,
				emoji,
				rowGap,
				{ size: PANEL_COUNT_SIZE, label: hiddenMarkLabel(12), total: 12 },
			);
			const sidebar = fitDayMarks(
				widths,
				panelWidth - 9,
				sideRows,
				MARK_GAP_TIGHT,
				emoji,
				rowGap,
				{ size: MARK_COUNT_SIZE, label: hiddenMarkLabel(12), total: 12 },
			);
			expect(panel.drawn).toBeGreaterThanOrEqual(sidebar.drawn);
		}
	});
});
