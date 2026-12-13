import { describe, expect, it } from "vitest";
import {
	caldavKey,
	caldavKeyParts,
	dedupeEvents,
	isCalDavKey,
	newServerId,
	nonVaultSettings,
	occursWithin,
	ownSettings,
	OWN_KEY,
} from "./sources";
import type { CalendarEvent, CalDavServer } from "./types";

function event(overrides: Partial<CalendarEvent>): CalendarEvent {
	return {
		uid: "e",
		title: "Event",
		allDay: false,
		start: "2026-01-05T09:00",
		end: "2026-01-05T10:00",
		location: "",
		description: "",
		calendarPath: "02 ◇ BALTHASAR/Calendar/Personal.ics",
		calendarName: "Personal",
		color: "#4f7cff",
		source: "vault",
		...overrides,
	};
}

function server(id: string): CalDavServer {
	return { id, name: id, url: "https://host", username: "u", owner: "", secretId: "", refreshMinutes: 15 };
}

describe("calendar keys", () => {
	it("keeps a vault path readable and prefixes a server calendar", () => {
		expect(caldavKey("server-1", "/khoa/personal/")).toBe("caldav:server-1:/khoa/personal/");
		expect(caldavKey("server-1", "khoa/personal/")).toBe("caldav:server-1:/khoa/personal/");
		expect(isCalDavKey("02 ◇ BALTHASAR/Calendar/Personal.ics")).toBe(false);
		expect(isCalDavKey("caldav:server-1:/khoa/personal/")).toBe(true);
	});

	it("round-trips a server key and refuses a vault path", () => {
		expect(caldavKeyParts("caldav:server-2:/khoa/work/")).toEqual({
			serverId: "server-2",
			path: "/khoa/work/",
		});
		expect(caldavKeyParts("02 ◇ BALTHASAR/Calendar/Personal.ics")).toBeNull();
		expect(caldavKeyParts("caldav:noseparator")).toBeNull();
	});

	it("mints an id no existing server uses", () => {
		expect(newServerId([])).toBe("server-1");
		expect(newServerId([server("server-1")])).toBe("server-2");
		expect(newServerId([server("server-1"), server("server-2")])).toBe("server-3");
	});
});

describe("the own calendar in the calendar list", () => {
	it("is keyed `own`, and a vault poll carries it over with the server calendars", () => {
		const stored = {
			[OWN_KEY]: { color: "#111111", show: false },
			"caldav:server-1:/khoa/personal/": { color: "#222222", show: true, name: "personal" },
			"Calendar/A.ics": { color: "#333333", show: true },
		};
		expect(ownSettings(stored)).toEqual({ [OWN_KEY]: { color: "#111111", show: false } });
		expect(nonVaultSettings(stored)).toEqual({
			[OWN_KEY]: { color: "#111111", show: false },
			"caldav:server-1:/khoa/personal/": { color: "#222222", show: true, name: "personal" },
		});
	});

	it("has nothing to carry over before it has been seen", () => {
		expect(ownSettings({ "Calendar/A.ics": { color: "#333333", show: true } })).toEqual({});
	});
});

describe("dedupeEvents", () => {
	it("shows one row per occurrence, preferring the CalDAV copy", () => {
		const fromVault = event({ uid: "dentist@example.com", calendarPath: "Calendar/Personal.ics", color: "#4f7cff" });
		const fromServer = event({
			uid: "dentist@example.com",
			calendarPath: "caldav:server-1:/khoa/personal/",
			calendarName: "personal",
			color: "#e0533d",
			source: "caldav",
		});

		// The vault copy is listed first on purpose: preference must not depend on
		// the order the sources happened to be read in.
		const merged = dedupeEvents([fromVault, fromServer]);
		expect(merged).toHaveLength(1);
		expect(merged[0].source).toBe("caldav");
		expect(merged[0].color).toBe("#e0533d");
	});

	it("keeps the same UID on different days — two occurrences are two rows", () => {
		const first = event({ uid: "standup@example.com", start: "2026-01-05T09:00", end: "2026-01-05T09:15" });
		const second = event({ uid: "standup@example.com", start: "2026-01-06T09:00", end: "2026-01-06T09:15" });
		expect(dedupeEvents([first, second])).toHaveLength(2);
	});

	it("shows the own-calendar copy when the publish target is also ticked as a source", () => {
		const fromServer = event({
			uid: "dentist@example.com",
			calendarPath: "caldav:server-1:/khoa/lam/",
			calendarName: "Lam",
			color: "#e0533d",
			source: "caldav",
		});
		const own = event({
			uid: "dentist@example.com",
			calendarPath: "Calendar/lam/dentist.ics",
			calendarName: "Lam",
			color: "#2f9e6f",
			source: "own",
		});
		const fromVault = event({ uid: "dentist@example.com", calendarPath: "Calendar/Personal.ics" });

		// Listed worst-first on purpose: preference must not depend on order.
		const merged = dedupeEvents([fromVault, fromServer, own]);
		expect(merged).toHaveLength(1);
		expect(merged[0].source).toBe("own");
		expect(merged[0].color).toBe("#2f9e6f");
	});

	it("matches an occurrence moved by RECURRENCE-ID on its new start", () => {
		const master = event({ uid: "weekly@example.com", start: "2026-01-05T09:00" });
		const vaultCopy = event({ uid: "weekly@example.com", start: "2026-01-05T09:00" });
		const movedOnServer = event({
			uid: "weekly@example.com",
			start: "2026-01-05T11:00",
			source: "caldav",
			calendarPath: "caldav:server-1:/khoa/personal/",
		});

		const merged = dedupeEvents([master, vaultCopy, movedOnServer]);
		// The unchanged instance collapses to the server copy; the moved one is its
		// own instance and survives.
		expect(merged.map((item) => item.start)).toEqual(["2026-01-05T11:00", "2026-01-05T09:00"]);
	});

	it("does not confuse an all-day occurrence with a timed one on the same day", () => {
		const allDay = event({ uid: "day@example.com", allDay: true, start: "2026-01-05", end: "2026-01-05" });
		const timed = event({ uid: "day@example.com", allDay: false, start: "2026-01-05T09:00" });
		expect(dedupeEvents([allDay, timed])).toHaveLength(2);
	});

	it("de-duplicates inside one source too", () => {
		const a = event({ uid: "same@example.com", calendarPath: "Calendar/A.ics" });
		const b = event({ uid: "same@example.com", calendarPath: "Calendar/B.ics" });
		expect(dedupeEvents([a, b])).toHaveLength(1);
	});
});

describe("occursWithin", () => {
	it("keeps an occurrence overlapping the window, including a multi-day one", () => {
		expect(occursWithin({ start: "2026-01-05T09:00", end: "2026-01-05T10:00" }, "2026-01-01", "2026-01-31")).toBe(true);
		expect(occursWithin({ start: "2026-01-05", end: "2026-01-08" }, "2026-01-07", "2026-01-10")).toBe(true);
		expect(occursWithin({ start: "2025-12-30", end: "2026-01-01" }, "2026-01-01", "2026-01-31")).toBe(true);
	});

	it("drops an occurrence outside the window", () => {
		expect(occursWithin({ start: "2026-01-05T09:00", end: "2026-01-05T10:00" }, "2026-02-01", "2026-02-28")).toBe(false);
		expect(occursWithin({ start: "2025-11-01", end: "2025-11-02" }, "2026-01-01", "2026-01-31")).toBe(false);
	});
});
