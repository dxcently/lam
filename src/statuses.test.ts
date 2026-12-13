import { describe, expect, it } from "vitest";
import {
	DEFAULT_STATUSES,
	cancelledSymbol,
	checkboxLook,
	doneSymbol,
	isCoreStatusName,
	isDoneType,
	isOpenType,
	nextSymbol,
	normaliseStatuses,
	statusOf,
} from "./statuses";
import type { TaskStatusType } from "./types";

describe("normaliseStatuses", () => {
	it("falls back to Tasks' own defaults when nothing usable is read", () => {
		expect(normaliseStatuses(undefined)).toEqual(DEFAULT_STATUSES);
		expect(normaliseStatuses(null)).toEqual(DEFAULT_STATUSES);
		expect(normaliseStatuses({})).toEqual(DEFAULT_STATUSES);
		expect(normaliseStatuses({ coreStatuses: "nope", customStatuses: [] })).toEqual(DEFAULT_STATUSES);
	});

	it("reads Tasks' core and custom statuses, core first", () => {
		const table = normaliseStatuses({
			coreStatuses: [
				{ symbol: " ", name: "Todo", nextStatusSymbol: "x", type: "TODO" },
				{ symbol: "x", name: "Done", nextStatusSymbol: " ", type: "DONE" },
			],
			customStatuses: [
				{ symbol: "/", name: "In Progress", nextStatusSymbol: "w", type: "IN_PROGRESS" },
				{ symbol: "w", name: "Waiting", nextStatusSymbol: "x", type: "IN_PROGRESS" },
				{ symbol: "-", name: "Cancelled", nextStatusSymbol: " ", type: "CANCELLED" },
			],
		});
		expect(table.map((status) => status.symbol)).toEqual([" ", "x", "/", "w", "-"]);
		expect(table.find((status) => status.symbol === "w")).toMatchObject({ name: "Waiting", type: "IN_PROGRESS" });
	});

	it("keeps the first status for a symbol, so one character has one meaning", () => {
		const table = normaliseStatuses([
			{ symbol: "x", name: "Done", nextStatusSymbol: " ", type: "DONE" },
			{ symbol: "x", name: "Duplicate", nextStatusSymbol: " ", type: "CANCELLED" },
		]);
		expect(table).toHaveLength(1);
		expect(table[0].name).toBe("Done");
	});

	it("skips records that are not statuses and repairs the rest", () => {
		const table = normaliseStatuses([
			null,
			"x",
			{ symbol: "", name: "empty" },
			{ symbol: "two", name: "too long" },
			{ symbol: ">", name: "Forwarded", type: "NONSENSE", nextStatusSymbol: "" },
		]);
		expect(table).toHaveLength(1);
		// An unknown type reads as TODO, and a missing next symbol gets Tasks' one.
		expect(table[0]).toEqual({ symbol: ">", name: "Forwarded", nextStatusSymbol: "x", type: "TODO" });
	});

	it("accepts a bare array of statuses", () => {
		expect(normaliseStatuses([{ symbol: "!", name: "Important", type: "TODO" }])).toHaveLength(1);
	});
});

describe("statusOf", () => {
	const table = normaliseStatuses(undefined);

	it("finds each default status by its character", () => {
		expect(statusOf(table, " ").type).toBe("TODO");
		expect(statusOf(table, "x").type).toBe("DONE");
		expect(statusOf(table, "/").type).toBe("IN_PROGRESS");
		expect(statusOf(table, "-").type).toBe("CANCELLED");
	});

	it("treats a capital X as the same status", () => {
		expect(statusOf(table, "X")).toMatchObject({ symbol: "x", type: "DONE" });
	});

	it("treats an unknown character as a TODO and preserves it", () => {
		expect(statusOf(table, "?")).toEqual({ symbol: "?", name: "", nextStatusSymbol: "x", type: "TODO" });
	});

	it("knows a custom status by its own character", () => {
		const custom = normaliseStatuses({
			customStatuses: [{ symbol: "w", name: "Waiting", nextStatusSymbol: "x", type: "IN_PROGRESS" }],
		});
		expect(statusOf(custom, "w")).toMatchObject({ name: "Waiting", type: "IN_PROGRESS" });
	});
});

describe("nextSymbol", () => {
	const table = normaliseStatuses(undefined);

	it("follows the table's own cycle", () => {
		expect(nextSymbol(table, " ")).toBe("x");
		expect(nextSymbol(table, "x")).toBe(" ");
		expect(nextSymbol(table, "/")).toBe("x");
	});

	it("uses the user's cycle for a custom status", () => {
		const custom = normaliseStatuses({
			customStatuses: [{ symbol: "w", name: "Waiting", nextStatusSymbol: "!", type: "IN_PROGRESS" }],
		});
		expect(nextSymbol(custom, "w")).toBe("!");
	});
});

describe("status type helpers", () => {
	it("splits open from finished types", () => {
		expect(isOpenType("TODO")).toBe(true);
		expect(isOpenType("IN_PROGRESS")).toBe(true);
		expect(isOpenType("DONE")).toBe(false);
		expect(isDoneType("DONE")).toBe(true);
		expect(isDoneType("CANCELLED")).toBe(true);
		expect(isDoneType("NON_TASK")).toBe(false);
	});

	it("knows Tasks' four core names, and only those need no label", () => {
		expect(isCoreStatusName("Todo")).toBe(true);
		expect(isCoreStatusName("in progress")).toBe(true);
		expect(isCoreStatusName("Waiting")).toBe(false);
		expect(isCoreStatusName("")).toBe(false);
	});
});

describe("checkboxLook", () => {
	it("draws a todo as an empty, unchecked box", () => {
		expect(checkboxLook("TODO")).toEqual({ checked: false, symbolShown: false });
	});

	it("draws a done status as the theme's ticked, accent-filled box", () => {
		expect(checkboxLook("DONE")).toEqual({ checked: true, symbolShown: false });
	});

	it("draws every other type as an unchecked box holding its own symbol", () => {
		expect(checkboxLook("IN_PROGRESS")).toEqual({ checked: false, symbolShown: true });
		expect(checkboxLook("CANCELLED")).toEqual({ checked: false, symbolShown: true });
		expect(checkboxLook("NON_TASK")).toEqual({ checked: false, symbolShown: true });
	});

	it("never asks for a tick and a symbol on one box", () => {
		const types: TaskStatusType[] = ["TODO", "IN_PROGRESS", "DONE", "CANCELLED", "NON_TASK"];
		for (const type of types) {
			const look = checkboxLook(type);
			expect(look.checked && look.symbolShown).toBe(false);
		}
	});
});

describe("the symbols a day write uses", () => {
	it("writes Tasks' done symbol, or the table's own DONE status", () => {
		expect(doneSymbol(DEFAULT_STATUSES)).toBe("x");
		const custom = normaliseStatuses({
			coreStatuses: [{ symbol: " ", name: "Todo", nextStatusSymbol: "X", type: "TODO" }],
			customStatuses: [{ symbol: "X", name: "Done", nextStatusSymbol: " ", type: "DONE" }],
		});
		expect(doneSymbol(custom)).toBe("X");
		expect(doneSymbol([])).toBe("x");
	});

	it("writes the table's cancelled symbol, else a dash", () => {
		expect(cancelledSymbol(DEFAULT_STATUSES)).toBe("-");
		expect(cancelledSymbol(normaliseStatuses([{ symbol: "!", name: "Dropped", type: "CANCELLED" }]))).toBe("!");
		expect(cancelledSymbol([])).toBe("-");
	});
});
