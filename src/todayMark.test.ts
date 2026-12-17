import { describe, expect, it } from "vitest";
import { todayMark } from "./todayMark";

describe("todayMark", () => {
	it("says the whole word when the heading fits, its letter when it does not", () => {
		expect(todayMark(true)).toBe("Today");
		expect(todayMark(false)).toBe("T");
	});
});
