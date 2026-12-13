import { describe, expect, it } from "vitest";
import {
	HOUR_HEIGHT_DEFAULT,
	HOUR_HEIGHT_MAX,
	HOUR_HEIGHT_MIN,
	clampHourHeight,
	zoomScrollTop,
	zoomedHourHeight,
} from "./zoom";

describe("clampHourHeight", () => {
	it("keeps a height inside the bounds", () => {
		expect(clampHourHeight(60)).toBe(60);
		expect(clampHourHeight(HOUR_HEIGHT_MIN)).toBe(24);
		expect(clampHourHeight(HOUR_HEIGHT_MAX)).toBe(120);
	});

	it("clamps what is outside them", () => {
		expect(clampHourHeight(4)).toBe(24);
		expect(clampHourHeight(400)).toBe(120);
		expect(clampHourHeight(-10)).toBe(24);
	});

	it("rounds to whole pixels", () => {
		expect(clampHourHeight(44.6)).toBe(45);
	});

	it("falls back to the default for a value that is not a number", () => {
		expect(clampHourHeight(undefined)).toBe(HOUR_HEIGHT_DEFAULT);
		expect(clampHourHeight(null)).toBe(HOUR_HEIGHT_DEFAULT);
		expect(clampHourHeight("tall")).toBe(HOUR_HEIGHT_DEFAULT);
		expect(clampHourHeight(Number.NaN)).toBe(HOUR_HEIGHT_DEFAULT);
	});
});

describe("zoomedHourHeight", () => {
	it("applies the factor", () => {
		expect(zoomedHourHeight(44, 2)).toBe(88);
		expect(zoomedHourHeight(44, 0.5)).toBe(22 + 2);
	});

	it("never leaves the bounds, however many steps are taken", () => {
		let height = HOUR_HEIGHT_DEFAULT;
		for (let i = 0; i < 40; i++) height = zoomedHourHeight(height, 1.4);
		expect(height).toBe(HOUR_HEIGHT_MAX);
		for (let i = 0; i < 40; i++) height = zoomedHourHeight(height, 0.7);
		expect(height).toBe(HOUR_HEIGHT_MIN);
	});

	it("ignores a factor that is not a positive number", () => {
		expect(zoomedHourHeight(44, 0)).toBe(44);
		expect(zoomedHourHeight(44, -1)).toBe(44);
		expect(zoomedHourHeight(44, Number.NaN)).toBe(44);
	});
});

describe("zoomScrollTop", () => {
	it("keeps the time under the pointer on the same screen position", () => {
		// A grid whose first hour line is 50px into the content, the pointer 100px
		// down the scroll box, scrolled to the top.
		const gridTop = 50;
		const pointerY = 100;
		const before = 0;
		const oldHeight = 44;
		const newHeight = 88;
		const after = zoomScrollTop(before, pointerY, gridTop, oldHeight, newHeight);
		// The hour under the pointer is the same one, before and after.
		const hourBefore = (before + pointerY - gridTop) / oldHeight;
		const hourAfter = (after + pointerY - gridTop) / newHeight;
		expect(hourAfter).toBeCloseTo(hourBefore, 10);
		expect(after).toBe(50);
	});

	it("keeps it too when the grid was already scrolled", () => {
		const scrollTop = 300;
		const pointerY = 200;
		const gridTop = 50;
		const after = zoomScrollTop(scrollTop, pointerY, gridTop, 44, 60);
		const hourBefore = (scrollTop + pointerY - gridTop) / 44;
		const hourAfter = (after + pointerY - gridTop) / 60;
		expect(hourAfter).toBeCloseTo(hourBefore, 10);
	});

	it("does not scroll above the first hour", () => {
		// Zooming out with the pointer below the grid's top would want a negative
		// scrollTop; the grid stays pinned at its first hour.
		expect(zoomScrollTop(0, 100, 50, 120, 24)).toBe(0);
	});

	it("leaves the scroll alone for a nonsensical height", () => {
		expect(zoomScrollTop(120, 10, 50, 0, 44)).toBe(120);
		expect(zoomScrollTop(120, 10, 50, 44, 0)).toBe(120);
	});
});
