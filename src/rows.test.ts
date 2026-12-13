import { describe, expect, it } from "vitest";
import { SOURCE_INLINE_COLUMNS, TITLE_MIN_SHARE, sourceColumns, sourcePlacement, sourceText } from "./rows";

describe("sourceColumns", () => {
	it("counts one column per Latin character", () => {
		expect(sourceColumns("Personal")).toBe(8);
		expect(sourceColumns("Notes · Due today")).toBe(17);
	});

	it("counts a full-width character as two", () => {
		expect(sourceColumns("家庭日历")).toBe(8);
		expect(sourceColumns("カレンダー")).toBe(10);
	});

	it("ignores the whitespace around a name and collapses it inside one", () => {
		expect(sourceColumns("  Personal  ")).toBe(8);
		expect(sourceColumns("Work    Calendar")).toBe(13);
	});

	it("is zero for nothing at all", () => {
		expect(sourceColumns("")).toBe(0);
		expect(sourceColumns("   ")).toBe(0);
	});
});

describe("sourceText", () => {
	it("is the name alone when there is no label", () => {
		expect(sourceText("Personal", "")).toBe("Personal");
		expect(sourceText("Personal")).toBe("Personal");
	});

	it("puts ` · ` and the label after the name", () => {
		expect(sourceText("Notes", "Due today")).toBe("Notes · Due today");
		expect(sourceText("Notes", "3 d. late")).toBe("Notes · 3 d. late");
	});

	it("is the label alone when the row has no name", () => {
		expect(sourceText("", "Due today")).toBe("Due today");
		expect(sourceText("", "")).toBe("");
	});
});

describe("sourcePlacement", () => {
	it("keeps a short name on the title's line", () => {
		expect(sourcePlacement("Personal")).toBe("inline");
		expect(sourcePlacement("Notes")).toBe("inline");
		expect(sourcePlacement("Work Cal")).toBe("inline");
	});

	it("moves a long name below the title", () => {
		expect(sourcePlacement("Work Calendar")).toBe("below");
		expect(sourcePlacement("Personal and Family")).toBe("below");
		expect(sourcePlacement("Calendar That Never Ends Indeed")).toBe("below");
	});

	it("moves a multi-word name below when it does not fit, and keeps a short one", () => {
		expect(sourcePlacement("Work Calendar")).toBe("below");
		expect(sourcePlacement("Home Gym")).toBe("inline");
	});

	it("measures a CJK name by its width, not its character count", () => {
		// Four characters, eight columns: still a stamp on the line.
		expect(sourcePlacement("家庭日历")).toBe("inline");
		// Five characters, ten columns: exactly at the limit.
		expect(sourcePlacement("家庭日历日")).toBe("inline");
		// Six characters, twelve columns: past it, so it gets its own line.
		expect(sourcePlacement("家庭日历日程")).toBe("below");
		expect(sourcePlacement("カレンダー")).toBe("inline");
		expect(sourcePlacement("仕事のカレンダー")).toBe("below");
	});

	it("counts the when label as part of the source", () => {
		expect(sourcePlacement(sourceText("Notes", "Due today"))).toBe("below");
		expect(sourcePlacement(sourceText("Notes", "Sched."))).toBe("below");
		expect(sourcePlacement(sourceText("Todo", "A"))).toBe("inline");
	});

	it("is inline when there is nothing to place", () => {
		expect(sourcePlacement("")).toBe("inline");
		expect(sourcePlacement("   ")).toBe("inline");
	});

	it("accepts the row's width in columns, and then keeps the title its share", () => {
		// 8 of 20 leaves the title 12: 60% of the row, so the name may stay.
		expect(sourcePlacement("Personal", 20)).toBe("inline");
		// Roomier still.
		expect(sourcePlacement("Personal", 40)).toBe("inline");
		// 8 of 16 leaves the title 8: half the row, so it goes below instead.
		expect(sourcePlacement("Personal", 16)).toBe("below");
		// A very narrow list drops even a tiny name.
		expect(sourcePlacement("A", 2)).toBe("below");
	});

	it("uses TITLE_MIN_SHARE as the boundary, not a guessed one", () => {
		const columns = 10;
		const row = columns / (1 - TITLE_MIN_SHARE);
		expect(sourcePlacement("x".repeat(columns), row)).toBe("inline");
		expect(sourcePlacement("x".repeat(columns), row - 1)).toBe("below");
	});

	it("never lets a source reach the title's line by being merely short in a narrow row", () => {
		for (let row = 1; row <= SOURCE_INLINE_COLUMNS * 4; row++) {
			const placement = sourcePlacement("Personal", row);
			if (placement === "inline") expect(row - 8).toBeGreaterThanOrEqual(TITLE_MIN_SHARE * row);
		}
	});
});
