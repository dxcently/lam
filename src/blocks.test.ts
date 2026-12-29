import { describe, expect, it } from "vitest";
import {
	blockLines,
	blockText,
	CASCADE_MAX_INDENT,
	CASCADE_STEP,
	cascadeIndent,
	cascadeLayout,
	CONFLICT_MINUTES,
	moreChipTop,
	NARROW_SLOT_LIMIT,
	type Span,
} from "./blocks";

/** `span("09:00", "10:00")` as minutes from midnight. */
function span(start: string, end: string): Span {
	const minutes = (clock: string): number => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
	return { start: minutes(start), end: minutes(end) };
}

function at(spans: [string, string][]): Span[] {
	return spans.map(([start, end]) => span(start, end));
}

describe("cascadeLayout", () => {
	it("draws a day with no overlap at the column's full width", () => {
		const placed = cascadeLayout(at([
			["09:00", "10:00"],
			["11:00", "12:00"],
		]));
		expect(placed.map((block) => [block.left, block.width, block.depth])).toEqual([
			[0, 1, 0],
			[0, 1, 0],
		]);
		// Different runs of overlap: each is a cluster of its own.
		expect(placed[0].cluster).not.toBe(placed[1].cluster);
		expect(placed[0].z).toBeLessThan(placed[1].z);
	});

	it("shares the width side by side for two events at the same start", () => {
		// The longer one goes first, on the left; the shorter one is drawn on top.
		const placed = cascadeLayout(at([
			["09:00", "11:00"],
			["09:00", "10:00"],
		]));
		const longer = placed.find((block) => block.item.end === 11 * 60);
		const shorter = placed.find((block) => block.item.end === 10 * 60);
		expect(longer?.slot).toBe(0);
		expect(longer?.left).toBe(0);
		expect(shorter?.slot).toBe(1);
		expect(shorter?.left).toBe(0.5);
		expect(longer?.width).toBe(0.5);
		expect(shorter?.width).toBe(0.5);
		expect(longer?.slots).toBe(2);
		expect(longer?.depth).toBe(0);
		expect(shorter?.depth).toBe(0);
		// One start group, one cluster: they are the same block of the day.
		expect(longer?.group).toBe(shorter?.group);
		expect(longer?.cluster).toBe(shorter?.cluster);
		// The one on the left is drawn first, so the shorter one lies on top of it.
		expect(longer?.z).toBeLessThan(shorter?.z ?? 0);
	});

	it("indents a block that starts inside a longer one, keeping the rest of the width", () => {
		const placed = cascadeLayout(at([
			["09:00", "17:00"],
			["11:00", "12:00"],
		]));
		const outer = placed.find((block) => block.item.start === 9 * 60);
		const inner = placed.find((block) => block.item.start === 11 * 60);
		// The long block keeps the whole column: its title starts at the left edge.
		expect(outer?.left).toBe(0);
		expect(outer?.width).toBe(1);
		expect(outer?.depth).toBe(0);
		// The one inside is a step in from the left and keeps the rest.
		expect(inner?.left).toBeCloseTo(CASCADE_STEP);
		expect(inner?.width).toBeCloseTo(1 - CASCADE_STEP);
		expect(inner?.depth).toBe(1);
		// Later start, higher up in the stack — but never over the left edge.
		expect(inner?.z).toBeGreaterThan(outer?.z ?? 0);
		expect(inner?.left).toBeGreaterThan(outer?.left ?? 0);
	});

	it("keeps a block running past the end of a long one one step in", () => {
		const placed = cascadeLayout(at([
			["09:00", "12:00"],
			["10:00", "11:00"],
			["11:30", "13:00"],
		]));
		const [long, inner, late] = [9, 10, 11.5].map((hour) =>
			placed.find((block) => block.item.start === Math.round(hour * 60)),
		);
		expect(long?.depth).toBe(0);
		expect(inner?.depth).toBe(1);
		// The inner one has ended, so the late one steps in from the long one alone.
		expect(late?.depth).toBe(1);
		expect(inner?.left).toBeCloseTo(CASCADE_STEP);
		expect(late?.left).toBeCloseTo(CASCADE_STEP);
		expect(late?.width).toBeCloseTo(1 - CASCADE_STEP);
		expect(late?.z).toBeGreaterThan(inner?.z ?? 0);
		expect(inner?.z).toBeGreaterThan(long?.z ?? 0);
		expect(placed.map((block) => block.cluster)).toEqual([0, 0, 0]);
	});

	it("stacks five blocks staggered by half an hour, the last indented no further than the cap", () => {
		const placed = cascadeLayout(
			at([
				["09:00", "10:00"],
				["09:30", "10:30"],
				["10:00", "11:00"],
				["10:30", "11:30"],
				["11:00", "12:00"],
			]),
		);
		expect(placed.map((block) => block.depth)).toEqual([0, 1, 2, 3, 4]);
		expect(placed.map((block) => block.left)).toEqual([0, 0.2, 0.4, CASCADE_MAX_INDENT, CASCADE_MAX_INDENT]);
		// The innermost block still keeps half the column.
		for (const block of placed) expect(block.width).toBeGreaterThanOrEqual(0.5);
		expect(placed[4].width).toBeCloseTo(1 - CASCADE_MAX_INDENT);
		// One run of overlaps, and later starts drawn higher.
		expect(new Set(placed.map((block) => block.cluster)).size).toBe(1);
		for (let index = 1; index < placed.length; index++) {
			expect(placed[index].z).toBeGreaterThan(placed[index - 1].z);
		}
	});

	it("treats back-to-back events as two days' worth of separate blocks", () => {
		const placed = cascadeLayout(at([
			["09:00", "10:00"],
			["10:00", "11:00"],
		]));
		expect(placed[0].cluster).not.toBe(placed[1].cluster);
		expect(placed.map((block) => [block.left, block.width])).toEqual([
			[0, 1],
			[0, 1],
		]);
	});

	it("shares the width for starts less than a quarter of an hour apart", () => {
		const placed = cascadeLayout(at([
			["09:00", "10:00"],
			["09:05", "10:00"],
		]));
		expect(placed.map((block) => block.slots)).toEqual([2, 2]);
		expect(placed.map((block) => block.depth)).toEqual([0, 0]);
		expect(placed.map((block) => block.left)).toEqual([0, 0.5]);
		// A quarter of an hour apart is a stack again.
		const apart = cascadeLayout(at([
			["09:00", "10:00"],
			["09:15", "10:00"],
		]));
		expect(apart.map((block) => block.depth)).toEqual([0, 1]);
		expect(CONFLICT_MINUTES).toBe(15);
	});

	it("holds a third later start to three sharing the width", () => {
		const placed = cascadeLayout(at([
			["09:00", "10:00"],
			["09:05", "10:00"],
			["09:10", "10:00"],
		]));
		expect(placed.map((block) => block.slots)).toEqual([3, 3, 3]);
		expect(placed.map((block) => block.left)).toEqual([0, 1 / 3, 2 / 3]);
		expect(placed.map((block) => block.width)).toEqual([1 / 3, 1 / 3, 1 / 3]);
	});

	it("places a block clipped by midnight at the top or the foot of the day", () => {
		// 22:00 yesterday to 03:00 today, and 22:00 today to 02:00 tomorrow.
		const placed = cascadeLayout(at([
			["00:00", "03:00"],
			["22:00", "23:59"],
		]));
		expect(placed.map((block) => [block.item.start, block.item.end])).toEqual([
			[0, 180],
			[1320, 1439],
		]);
		// Midnight to midnight: a 24-hour block fills its column and overlaps nothing.
		const whole = cascadeLayout(at([["00:00", "24:00"]]));
		expect([whole[0].item.start, whole[0].item.end, whole[0].width]).toEqual([0, 1440, 1]);
		// A block starting at 00:00 and one ending at 24:00 are two clusters apart.
		const pair = cascadeLayout(at([
			["00:00", "01:00"],
			["23:00", "24:00"],
		]));
		expect(pair[0].cluster).not.toBe(pair[1].cluster);
		expect(pair.map((block) => block.left)).toEqual([0, 0]);
	});

	it("counts what a narrow column cannot hold side by side", () => {
		const four = cascadeLayout(
			at([
				["09:00", "10:00"],
				["09:00", "10:00"],
				["09:00", "10:00"],
				["09:00", "10:00"],
			]),
			{ slotLimit: NARROW_SLOT_LIMIT },
		);
		// Two drawn across the column, two counted in a `+N` — never five squeezed.
		expect(four.map((block) => block.slots)).toEqual([2, 2, 2, 2]);
		expect(four.map((block) => block.hidden)).toEqual([false, false, true, true]);
		expect(four.map((block) => block.left)).toEqual([0, 0.5, 0.5, 0.5]);
		expect(four[0].width).toBe(0.5);

		// Three is still three across: the limit is not reached until a fourth.
		const three = cascadeLayout(at([
			["09:00", "10:00"],
			["09:00", "10:00"],
			["09:00", "10:00"],
		]), { slotLimit: NARROW_SLOT_LIMIT });
		expect(three.map((block) => block.hidden)).toEqual([false, false, false]);
		expect(three[0].width).toBeCloseTo(1 / 3);
	});

	it("draws every block when no limit is asked for", () => {
		const placed = cascadeLayout(at([
			["09:00", "10:00"],
			["09:00", "10:00"],
			["09:00", "10:00"],
			["09:00", "10:00"],
		]));
		expect(placed.map((block) => block.hidden)).toEqual([false, false, false, false]);
		expect(placed[0].width).toBe(0.25);
	});

	it("takes a span that ends before it starts as no span at all", () => {
		const placed = cascadeLayout([{ start: 600, end: 540 }]);
		expect([placed[0].item.start, placed[0].item.end]).toEqual([600, 540]);
		expect(placed[0].width).toBe(1);
		expect(placed[0].slots).toBe(1);
	});
});

describe("cascadeIndent", () => {
	it("steps in by one twentieth of the column's tenths", () => {
		expect(cascadeIndent(0)).toBe(0);
		expect(cascadeIndent(1)).toBeCloseTo(CASCADE_STEP);
		expect(cascadeIndent(2)).toBeCloseTo(CASCADE_STEP * 2);
	});

	it("never indents past the cap, whatever the depth", () => {
		expect(cascadeIndent(3)).toBe(CASCADE_MAX_INDENT);
		expect(cascadeIndent(50)).toBe(CASCADE_MAX_INDENT);
		// A broken depth is no depth.
		expect(cascadeIndent(Number.NaN)).toBe(0);
		expect(cascadeIndent(-3)).toBe(0);
	});
});

describe("moreChipTop", () => {
	it("stands under the blocks it counts", () => {
		expect(moreChipTop(540, [600, 660], 30)).toBe(660);
	});

	it("never stands above its own group's start", () => {
		expect(moreChipTop(540, [], 30)).toBe(570);
		expect(moreChipTop(540, [541], 30)).toBe(570);
	});

	it("reads a broken span as the group's own start", () => {
		expect(moreChipTop(540, [Number.NaN], 1)).toBe(541);
	});

	it("never stands off the foot of the day", () => {
		// Blocks running to midnight: the chip comes back up into the day.
		expect(moreChipTop(23 * 60, [24 * 60], 30)).toBe(24 * 60 - 30);
		// A group starting in the last few minutes keeps its own start.
		expect(moreChipTop(24 * 60 - 10, [24 * 60], 30)).toBe(24 * 60 - 10);
	});
});

describe("blockLines", () => {
	it("counts only whole lines", () => {
		// 11px text at 1.2, 1px of padding above and below, in a 16px block.
		expect(blockLines(16, 13.2, 1)).toBe(1);
		expect(blockLines(30, 13.2, 1)).toBe(2);
		expect(blockLines(13.2 * 3 + 2, 13.2, 1)).toBe(3);
	});

	it("never reports half a line", () => {
		expect(blockLines(13.2 * 2 + 2, 13.2, 1)).toBe(2);
		expect(blockLines(13.2 * 2 + 2 + 13.1, 13.2, 1)).toBe(2);
		expect(blockLines(13.2 * 3 - 0.5, 13.2, 1)).toBe(2);
	});

	it("keeps back the room a second line of its own needs", () => {
		expect(blockLines(13.2 * 3 + 2, 13.2, 1, 13)).toBe(2);
	});

	it("always has room for one line", () => {
		expect(blockLines(2, 13.2, 4)).toBe(1);
		expect(blockLines(Number.NaN, 13.2, 1)).toBe(1);
	});
});

describe("blockText", () => {
	const times = { start: "09:00", range: "09:00 – 10:00" };

	it("keeps the time off a block with room for one line only", () => {
		expect(blockText(16, 13.2, 1, times, true)).toEqual({ lines: 1, time: "" });
	});

	it("puts the start under a title that fits in one line beside it", () => {
		expect(blockText(30, 13.2, 1, times, true)).toEqual({ lines: 1, time: "09:00" });
	});

	it("gives the whole range the third line", () => {
		expect(blockText(13.2 * 3 + 2, 13.2, 1, times, true)).toEqual({
			lines: 2,
			time: "09:00 – 10:00",
		});
	});

	it("writes no time in a view with no room for one", () => {
		expect(blockText(13.2 * 4 + 2, 13.2, 1, times, false)).toEqual({ lines: 4, time: "" });
	});

	it("writes no time for an event with none of its own", () => {
		expect(blockText(13.2 * 3 + 2, 13.2, 1, { start: "", range: "" }, true)).toEqual({
			lines: 3,
			time: "",
		});
	});
});

describe("clear", () => {
	it("is where the first block on top starts, else the block's own end", () => {
		const [under, over, after] = cascadeLayout([
			{ start: 540, end: 780 },
			{ start: 600, end: 660 },
			{ start: 700, end: 720 },
		]);
		expect(under.clear).toBe(600);
		expect(over.clear).toBe(660);
		expect(after.clear).toBe(720);
	});
});
