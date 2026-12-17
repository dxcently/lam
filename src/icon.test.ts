import { describe, expect, it } from "vitest";
import {
	eventIconAt,
	eventIconKey,
	isSingleEmoji,
	pushRecentIcon,
	readEventIcons,
	readIcon,
	readRecentIcons,
	withEventIcon,
} from "./icon";

describe("isSingleEmoji", () => {
	it("accepts one plain emoji", () => {
		expect(isSingleEmoji("🎂")).toBe(true);
		expect(isSingleEmoji("📅")).toBe(true);
	});

	it("accepts a ZWJ family, a skin tone and a flag as one emoji", () => {
		expect(isSingleEmoji("👨‍👩‍👧‍👦")).toBe(true);
		expect(isSingleEmoji("👍🏽")).toBe(true);
		expect(isSingleEmoji("🇯🇵")).toBe(true);
		expect(isSingleEmoji("1️⃣")).toBe(true);
	});

	it("trims whitespace around the emoji", () => {
		expect(isSingleEmoji("  🎂\n")).toBe(true);
	});

	it("refuses two emoji, a letter and an empty string", () => {
		expect(isSingleEmoji("🎂🎉")).toBe(false);
		expect(isSingleEmoji("🎂 🎉")).toBe(false);
		expect(isSingleEmoji("cake")).toBe(false);
		expect(isSingleEmoji("a")).toBe(false);
		expect(isSingleEmoji("")).toBe(false);
		expect(isSingleEmoji("   ")).toBe(false);
		expect(isSingleEmoji("🎂x")).toBe(false);
	});
});

describe("readIcon", () => {
	it("keeps a single emoji and drops anything else", () => {
		expect(readIcon(" 🎂 ")).toBe("🎂");
		expect(readIcon("cake")).toBeUndefined();
		expect(readIcon("")).toBeUndefined();
		expect(readIcon(42)).toBeUndefined();
	});
});

describe("eventIcons", () => {
	it("keys a UID by calendar, the done marks' way", () => {
		expect(eventIconKey("own", "abc")).toBe("own\u0000abc");
	});

	it("reads back one UID's emoji and forgets a cleared one", () => {
		let icons = withEventIcon({}, "caldav:s1:/cal", "uid-1", "🎂");
		expect(eventIconAt(icons, "caldav:s1:/cal", "uid-1")).toBe("🎂");
		expect(eventIconAt(icons, "caldav:s1:/cal", "uid-2")).toBeUndefined();
		icons = withEventIcon(icons, "caldav:s1:/cal", "uid-1", "");
		expect(icons).toEqual({});
	});

	it("drops stored values that are not a single emoji", () => {
		expect(readEventIcons({ a: "🎂", b: "two", c: "🎂🎉", d: 7 })).toEqual({ a: "🎂" });
		expect(readEventIcons(null)).toEqual({});
	});
});

describe("recentIcons", () => {
	it("puts the newest first, once each, capped at twelve", () => {
		expect(pushRecentIcon(["🎂", "🎉"], "🎉")).toEqual(["🎉", "🎂"]);
		expect(pushRecentIcon([], "🎂")).toEqual(["🎂"]);
		expect(pushRecentIcon([], "cake")).toEqual([]);
		const many = Array.from({ length: 20 }, (_, n) => String.fromCodePoint(0x1f300 + n));
		expect(pushRecentIcon(many, "🎂")).toHaveLength(12);
	});

	it("normalises a stored list", () => {
		expect(readRecentIcons(["🎂", "🎂", "cake", "🎉"])).toEqual(["🎂", "🎉"]);
		expect(readRecentIcons("🎂")).toEqual([]);
	});
});
