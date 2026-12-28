import { describe, expect, it } from "vitest";
import { scrollKey, scrollMemo, scrollOffset } from "./scroll";

describe("scrollKey", () => {
	it("is the box's own classes", () => {
		expect(scrollKey(["lam-scroll", "lam-agenda"])).toBe("lam-scroll lam-agenda#0");
		expect(scrollKey([])).toBe("#0");
	});

	it("tells boxes that share a class list apart", () => {
		expect(scrollKey(["lam-strip-col"], 0)).not.toBe(scrollKey(["lam-strip-col"], 1));
	});

	it("reads an ordinal that is not a whole number as none", () => {
		expect(scrollKey(["lam-scroll"], -2)).toBe(scrollKey(["lam-scroll"]));
		expect(scrollKey(["lam-scroll"], Number.NaN)).toBe(scrollKey(["lam-scroll"]));
		expect(scrollKey(["lam-scroll"], 2.7)).toBe(scrollKey(["lam-scroll"], 2));
	});
});

describe("scrollMemo", () => {
	it("keeps every box that was scrolled", () => {
		const memo = scrollMemo([
			{ key: "a#0", top: 120 },
			{ key: "b#0", top: 4 },
		]);
		expect(memo.get("a#0")).toBe(120);
		expect(memo.get("b#0")).toBe(4);
		expect(memo.size).toBe(2);
	});

	it("drops the boxes at rest, and never keeps a negative or broken offset", () => {
		const memo = scrollMemo([
			{ key: "a#0", top: 0 },
			{ key: "b#0", top: -30 },
			{ key: "c#0", top: Number.NaN },
		]);
		expect(memo.size).toBe(0);
	});

	it("keeps the last offset a key was seen at", () => {
		expect(scrollMemo([{ key: "a#0", top: 10 }, { key: "a#0", top: 30 }]).get("a#0")).toBe(30);
	});
});

describe("scrollOffset", () => {
	it("is where a box was scrolled to", () => {
		expect(scrollOffset(new Map([["a#0", 90]]), "a#0")).toBe(90);
	});

	it("is null where nothing was scrolled, so a view opens where it likes", () => {
		expect(scrollOffset(new Map(), "a#0")).toBeNull();
		expect(scrollOffset(new Map([["a#0", 0]]), "a#0")).toBeNull();
		expect(scrollOffset(new Map([["a#0", 90]]), "b#0")).toBeNull();
	});
});
