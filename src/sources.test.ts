import { describe, expect, it } from "vitest";
import {
	accountLabel,
	caldavKey,
	caldavKeyParts,
	dedupeEvents,
	filterSections,
	isCalDavKey,
	isSameCalendar,
	newServerId,
	nonVaultSettings,
	occursWithin,
	ownSettings,
	OWN_KEY,
	renameableCalendars,
	setAllCalendarsShown,
	serverWriteRefusal,
	setCalendarShown,
	TASKS_KEY,
	tasksColor,
	tasksSettings,
	tasksShown,
	withTasksCalendar,
} from "./sources";
import type { CalendarEvent, CalendarSettings, CalDavServer } from "./types";
import type { IcsOccurrence } from "./ics";

function event(overrides: Partial<CalendarEvent>): CalendarEvent {
	return {
		uid: "e",
		title: "Event",
		allDay: false,
		start: "2026-01-05T09:00",
		end: "2026-01-05T10:00",
		location: "",
		description: "",
		calendarPath: "Calendars/Personal.ics",
		calendarName: "Personal",
		color: "#4f7cff",
		source: "vault",
		...overrides,
	};
}

function server(id: string): CalDavServer {
	return { id, url: `https://${id}.example.com`, username: "u", owner: "", secretId: "", refreshMinutes: 15 };
}

describe("calendar keys", () => {
	it("keeps a vault path readable and prefixes a server calendar", () => {
		expect(caldavKey("server-1", "/khoa/personal/")).toBe("caldav:server-1:/khoa/personal/");
		expect(caldavKey("server-1", "khoa/personal/")).toBe("caldav:server-1:/khoa/personal/");
		expect(isCalDavKey("Calendars/Personal.ics")).toBe(false);
		expect(isCalDavKey("caldav:server-1:/khoa/personal/")).toBe(true);
	});

	it("round-trips a server key and refuses a vault path", () => {
		expect(caldavKeyParts("caldav:server-2:/khoa/work/")).toEqual({
			serverId: "server-2",
			path: "/khoa/work/",
		});
		expect(caldavKeyParts("Calendars/Personal.ics")).toBeNull();
		expect(caldavKeyParts("caldav:noseparator")).toBeNull();
	});

	it("mints an id no existing server uses", () => {
		expect(newServerId([])).toBe("server-1");
		expect(newServerId([server("server-1")])).toBe("server-2");
		expect(newServerId([server("server-1"), server("server-2")])).toBe("server-3");
	});
});

describe("the account behind a server calendar (0.6.20)", () => {
	it("is the owner the calendars were listed for, plus the login when they differ", () => {
		expect(accountLabel({ ...server("server-1"), username: "magi", owner: "khoa" })).toBe("khoa (login magi)");
	});

	it("is the login alone when it is also the owner", () => {
		expect(accountLabel({ ...server("server-1"), username: "khoa", owner: "khoa" })).toBe("khoa");
	});

	it("falls back to whichever of the two is set", () => {
		expect(accountLabel(server("server-1"))).toBe("u");
		expect(accountLabel({ ...server("server-1"), username: "", owner: "khoa" })).toBe("khoa");
	});

	it("names no secret: the secret id is never part of it", () => {
		const label = accountLabel({ ...server("server-1"), owner: "khoa", secretId: "app:lam/password" });
		expect(label).toBe("khoa (login u)");
		expect(label).not.toContain("app:lam/password");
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

describe("the Tasks calendar", () => {
	it("is not a row in the calendar list any more (0.6.16)", () => {
		const sections = filterSections({
			sources: ["Calendar"],
			vaultPaths: [],
			stored: {
				[OWN_KEY]: { color: "#111111", show: true },
				[TASKS_KEY]: { color: "#222222", show: false },
			},
			servers: [],
		});
		expect(sections).toHaveLength(1);
		expect(sections[0].title).toBe("Lam");
		expect(sections[0].entries).toEqual([{ key: OWN_KEY, name: "Lam", color: "#111111", show: true }]);
	});

	it("is shown unless its own flag says otherwise", () => {
		expect(tasksShown({})).toBe(true);
		expect(tasksShown({ [TASKS_KEY]: { color: "#222222", show: true } })).toBe(true);
		expect(tasksShown({ [TASKS_KEY]: { color: "#222222", show: false } })).toBe(false);
	});

	it("carries its entry over with the other non-vault calendars, and keeps its colour", () => {
		const stored = {
			[OWN_KEY]: { color: "#111111", show: true },
			[TASKS_KEY]: { color: "#222222", show: true },
			"Calendar/A.ics": { color: "#333333", show: true },
		};
		expect(tasksSettings(stored)).toEqual({ [TASKS_KEY]: { color: "#222222", show: true } });
		expect(nonVaultSettings(stored)).toEqual({
			[OWN_KEY]: { color: "#111111", show: true },
			[TASKS_KEY]: { color: "#222222", show: true },
		});
		expect(tasksColor(stored)).toBe("#222222");
		// Before it has a colour of its own, it borrows one rather than drawing nothing.
		expect(tasksColor({})).toBeTruthy();
		expect(tasksSettings({})).toEqual({});
	});
});

describe("migrating `showTasks` into the Tasks calendar (0.6.12)", () => {
	it("starts the calendar hidden when the old flag was off", () => {
		const migrated = withTasksCalendar({}, false);
		expect(migrated.changed).toBe(true);
		expect(migrated.calendars[TASKS_KEY]).toEqual({ color: "", show: false });
		expect(tasksShown(migrated.calendars)).toBe(false);
	});

	it("starts it shown for a vault that never turned tasks off", () => {
		for (const stored of [undefined, null, true, "yes"]) {
			const migrated = withTasksCalendar({}, stored);
			expect(tasksShown(migrated.calendars)).toBe(true);
		}
	});

	it("leaves every other calendar exactly as it was", () => {
		const stored = { [OWN_KEY]: { color: "#111111", show: false } };
		const migrated = withTasksCalendar(stored, true);
		expect(migrated.calendars[OWN_KEY]).toEqual({ color: "#111111", show: false });
		expect(migrated.calendars[TASKS_KEY]).toBeDefined();
		// The record passed in is never modified.
		expect(stored).toEqual({ [OWN_KEY]: { color: "#111111", show: false } });
	});

	it("migrates once: a calendar that already exists keeps its own flag", () => {
		const stored = { [TASKS_KEY]: { color: "#222222", show: true } };
		const migrated = withTasksCalendar(stored, false);
		expect(migrated.changed).toBe(false);
		expect(migrated.calendars).toBe(stored);
		expect(tasksShown(migrated.calendars)).toBe(true);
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

describe("filterSections", () => {
	const folder = "Calendar";
	const vaultPaths = [
		"Calendar/Personal.ics",
		"Calendar/Work.ics",
		"Calendar/notes.md",
		"Elsewhere/Holidays.ics",
		"Elsewhere/not-a-calendar.md",
	];

	/** Two servers, the second one added later, with two calendars each on the first. */
	const servers = [server("server-1"), server("server-2")];

	function stored(): Record<string, CalendarSettings> {
		return {
			// Written out of order on purpose: the key order must decide nothing.
			[caldavKey("server-1", "/khoa/work/")]: { color: "#b46bff", show: true, name: "Work" },
			[caldavKey("server-1", "/khoa/family/")]: { color: "#2f9e6f", show: false, name: "Family" },
			[caldavKey("server-2", "/khoa/todo/")]: { color: "#e0a93d", show: true, name: "Todo" },
			"Calendar/Work.ics": { color: "#e0533d", show: false },
			OWN_KEY: { color: "#27a8b5", show: true },
			TASKS_KEY: { color: "#d95fa0", show: true },
		};
	}

	const build = (overrides: Partial<Parameters<typeof filterSections>[0]> = {}) =>
		filterSections({
			sources: [folder, "Elsewhere/Holidays.ics"],
			vaultPaths,
			stored: stored(),
			servers,
			...overrides,
		});

	/** The same sections as one flat list, which is what the menu's rows are. */
	const flat = (overrides: Partial<Parameters<typeof filterSections>[0]> = {}) =>
		build(overrides).flatMap((section) => section.entries);

	it("groups the calendars by ORIGIN: each server, then the vault files, then Lam", () => {
		expect(build().map((section) => section.title)).toEqual([
			// A server's heading is its host and the account it reads.
			"server-1.example.com · u",
			"server-2.example.com · u",
			// The folder's files and the additional ones are one section.
			"Vault files",
			// The own calendar is a section of its own, always last.
			"Lam",
		]);
		expect(build().map((section) => section.entries.map((entry) => entry.name))).toEqual([
			// Each server's calendars by name.
			["Family", "Work"],
			["Todo"],
			// The folder's .ics files, in file order, then the file source's own.
			["Personal", "Work", "Holidays"],
			["Lam"],
		]);
	});

	it("keys each row the way the settings toggle saves it", () => {
		expect(flat().map((entry) => entry.key)).toEqual([
			caldavKey("server-1", "/khoa/family/"),
			caldavKey("server-1", "/khoa/work/"),
			caldavKey("server-2", "/khoa/todo/"),
			"Calendar/Personal.ics",
			"Calendar/Work.ics",
			"Elsewhere/Holidays.ics",
			OWN_KEY,
		]);
	});

	it("carries each calendar's colour and its saved show flag", () => {
		const byKey = new Map(flat().map((entry) => [entry.key, entry]));
		expect(byKey.get("Calendar/Work.ics")).toEqual({
			key: "Calendar/Work.ics",
			name: "Work",
			color: "#e0533d",
			show: false,
		});
		// A calendar with no colour stored yet gets one from the palette, shown.
		expect(byKey.get("Calendar/Personal.ics")?.color).toBeTruthy();
		expect(byKey.get("Calendar/Personal.ics")?.show).toBe(true);
		// A server calendar keeps the name discovery wrote for it.
		expect(byKey.get(caldavKey("server-1", "/khoa/family/"))?.color).toBe("#2f9e6f");
		expect(byKey.get(caldavKey("server-1", "/khoa/family/"))?.show).toBe(false);
	});

	it("invents the own calendar's row before it has any settings", () => {
		const sections = build({ stored: {}, sources: [folder], servers: [] });
		expect(sections.map((section) => section.title)).toEqual(["Vault files", "Lam"]);
		const own = sections[1].entries[0];
		expect(own.key).toBe(OWN_KEY);
		expect(own.show).toBe(true);
	});

	it("keeps a `Lam` section even when the vault holds no .ics file at all", () => {
		const sections = build({ vaultPaths: [], sources: [] });
		expect(sections.map((section) => section.title)).toEqual([
			"server-1.example.com · u",
			"server-2.example.com · u",
			"Lam",
		]);
	});

	it("names a server calendar after its collection when discovery stored no name", () => {
		const withoutName = stored();
		withoutName[caldavKey("server-2", "/khoa/todo/")] = { color: "#e0a93d", show: true };
		const todo = flat({ stored: withoutName, servers: [server("server-2")] }).find(
			(entry) => entry.key === caldavKey("server-2", "/khoa/todo/"),
		);
		expect(todo?.name).toBe("todo");
	});

	it("heads a server's section with its host and the account it reads", () => {
		const unnamed: CalDavServer = {
			...server("server-1"),
			url: "https://radicale.example.com/caldav/",
			owner: "alex",
		};
		expect(build({ servers: [unnamed] })[0].title).toBe("radicale.example.com · alex");
		// No URL yet (still being typed): the raw text is the best heading there is.
		expect(build({ servers: [{ ...unnamed, url: "radic" }] })[0].title).toBe("radic · alex");
		// No URL at all: the id is the only thing left.
		expect(build({ servers: [{ ...unnamed, url: "" }] })[0].title).toBe("server-1 · alex");
		// No account either: the host stands alone.
		expect(build({ servers: [{ ...unnamed, owner: "", username: "" }] })[0].title).toBe(
			"radicale.example.com",
		);
	});

	it("leaves out a server that was removed, and a calendar it never ticked", () => {
		const names = flat({ servers: [] }).map((entry) => entry.name);
		expect(names).not.toContain("Family");
		expect(names).not.toContain("Todo");
		// A server with nothing ticked is still listed, with no calendars under it.
		const unticked = build({ stored: {}, servers });
		expect(unticked.map((section) => section.title).slice(-2)).toEqual(["Vault files", "Lam"]);
		expect(unticked.slice(0, -2).map((section) => section.entries)).toEqual(servers.map(() => []));
		// A server with no account reads as its host alone.
		expect(build({ servers: [{ ...server("server-1"), username: "" }] }).map((section) => section.title)).toEqual([
			"server-1.example.com",
			"Vault files",
			"Lam",
		]);
	});
});

describe("isSameCalendar — one calendar read from two places", () => {
	it("is true when at least half of the file's UIDs are on the server", () => {
		expect(isSameCalendar(["a", "b", "c", "d"], ["a", "b"])).toBe(true);
		// Three of four is more than half; one of four is not.
		expect(isSameCalendar(["a", "b", "c", "d"], ["a", "b", "c"])).toBe(true);
		expect(isSameCalendar(["a", "b", "c", "d"], ["a"])).toBe(false);
	});

	it("needs one shared UID even for a single-event file", () => {
		expect(isSameCalendar(["a"], ["a"])).toBe(true);
		expect(isSameCalendar(["a"], ["b"])).toBe(false);
	});

	it("is false for no overlap at all, and for an empty file", () => {
		expect(isSameCalendar(["a", "b"], ["c", "d"])).toBe(false);
		// A file Lam has not parsed, or one with no events, is never a twin.
		expect(isSameCalendar([], ["a", "b"])).toBe(false);
		expect(isSameCalendar([], [])).toBe(false);
	});
});

describe("filterSections — the same calendar in two places", () => {
	const personal = "Calendars/personal.ics";
	const work = "Calendars/work.ics";
	const serverKey = caldavKey("server-1", "/alex/personal/");
	const otherKey = caldavKey("server-2", "/alex/work/");

	/** One cached occurrence, as the server fetch stores it. */
	function cached(uid: string): IcsOccurrence {
		return {
			uid,
			title: uid,
			allDay: true,
			start: "2026-01-05",
			end: "2026-01-05",
			location: "",
			description: "",
			recurring: false,
			override: false,
		};
	}

	function entry(uids: readonly string[]): { fetchedAt: number; from: string; to: string; events: IcsOccurrence[] } {
		return { fetchedAt: 0, from: "2026-01-01", to: "2026-12-31", events: uids.map(cached) };
	}

	const build = (overrides: Partial<Parameters<typeof filterSections>[0]> = {}) =>
		filterSections({
			sources: ["Calendars"],
			vaultPaths: [personal, work],
			stored: {
				[serverKey]: { color: "#2f9e6f", show: true, name: "Personal" },
				[otherKey]: { color: "#e0a93d", show: true, name: "Work" },
			},
			servers: [server("server-1"), server("server-2")],
			...overrides,
		});

	/** Each file's UIDs, as the vault read them. */
	const uids = (map: Record<string, readonly string[]>) => (path: string) => map[path] ?? [];

	it("lists a vault export of a server calendar once, under that server", () => {
		const sections = build({
			vaultUids: uids({ [personal]: ["a", "b", "c"], [work]: ["x"] }),
			cache: { [serverKey]: entry(["a", "b", "c"]), [otherKey]: entry(["y"]) },
		});
		// The vault file with no live twin stays under "Vault files".
		expect(sections.map((section) => section.title)).toEqual([
			"server-1.example.com · u",
			"server-2.example.com · u",
			"Vault files",
			"Lam",
		]);
		expect(sections.map((section) => section.entries.map((row) => row.name))).toEqual([
			["Personal"],
			["Work"],
			["work"],
			["Lam"],
		]);
		// The one row stands for both: the server's key, colour and its vault path.
		expect(sections[0].entries[0]).toEqual({
			key: serverKey,
			name: "Personal",
			color: "#2f9e6f",
			show: true,
			twinKey: personal,
			note: `also in ${personal}`,
		});
	});

	it("keeps a file with no live twin under Vault files, with no second line", () => {
		const sections = build({
			vaultUids: uids({ [personal]: ["a"], [work]: ["x"] }),
			cache: { [serverKey]: entry(["a"]), [otherKey]: entry(["y"]) },
		});
		const vault = sections.find((section) => section.title === "Vault files");
		expect(vault?.entries.map((row) => row.key)).toEqual([work]);
		expect(vault?.entries[0].note).toBeUndefined();
		expect(vault?.entries[0].twinKey).toBeUndefined();
	});

	it("chooses the higher overlap when two server calendars could be the twin", () => {
		const sections = build({
			sources: [personal],
			vaultPaths: [personal],
			vaultUids: uids({ [personal]: ["a", "b", "c", "d"] }),
			cache: {
				// One shared UID is enough to be half of a two-event file, but a poor match.
				[otherKey]: entry(["a", "z"]),
				[serverKey]: entry(["a", "b", "c"]),
			},
		});
		const personalRow = sections
			.flatMap((section) => section.entries)
			.find((row) => row.key === serverKey || row.key === otherKey);
		expect(personalRow?.key).toBe(serverKey);
		expect(sections.flatMap((section) => section.entries).filter((row) => row.twinKey)).toHaveLength(1);
	});

	it("shows every vault file under Vault files when no server is configured", () => {
		const sections = build({ servers: [], vaultUids: uids({ [personal]: ["a"] }) });
		expect(sections.map((section) => section.title)).toEqual(["Vault files", "Lam"]);
		expect(sections[0].entries.map((row) => row.key)).toEqual([personal, work]);
	});

	it("toggles the row's vault twin along with it", () => {
		const next = setCalendarShown(
			{ [serverKey]: { color: "#2f9e6f", show: true }, [personal]: { color: "#4f7cff", show: true } },
			{ key: serverKey, color: "#2f9e6f", twinKey: personal },
			false,
		);
		expect(next[serverKey].show).toBe(false);
		expect(next[personal].show).toBe(false);
		// The vault file keeps its own colour: it is still a calendar Lam reads.
		expect(next[personal].color).toBe("#4f7cff");
	});
});

describe("setCalendarShown", () => {
	it("flips one calendar's saved flag and leaves the rest alone", () => {
		const stored: Record<string, CalendarSettings> = {
			"Calendar/A.ics": { color: "#4f7cff", show: true },
			"Calendar/B.ics": { color: "#e0533d", show: false },
		};
		const next = setCalendarShown(stored, { key: "Calendar/A.ics", color: "#4f7cff" }, false);
		expect(next["Calendar/A.ics"].show).toBe(false);
		expect(next["Calendar/B.ics"].show).toBe(false);
		// A new record: the caller's settings object is never edited in place.
		expect(stored["Calendar/A.ics"].show).toBe(true);
		expect(next).not.toBe(stored);
	});

	it("creates the entry for a calendar that had none, keeping its colour", () => {
		const next = setCalendarShown({}, { key: OWN_KEY, color: "#2f9e6f" }, true);
		expect(next[OWN_KEY]).toEqual({ color: "#2f9e6f", show: true });
	});

	it("keeps a server calendar's name and write flag while hiding it", () => {
		const key = caldavKey("server-1", "/khoa/family/");
		const stored: Record<string, CalendarSettings> = {
			[key]: { color: "#2f9e6f", show: true, name: "Family", writable: true },
		};
		const next = setCalendarShown(stored, { key, color: "#2f9e6f" }, false);
		expect(next[key]).toEqual({ color: "#2f9e6f", show: false, name: "Family", writable: true });
	});
});

describe("setAllCalendarsShown", () => {
	const entries = filterSections({
		sources: ["Calendar"],
		vaultPaths: ["Calendar/A.ics", "Calendar/B.ics"],
		stored: { "Calendar/B.ics": { color: "#e0533d", show: false } },
		servers: [],
	}).flatMap((section) => section.entries);

	it("hides every listed calendar at once", () => {
		const next = setAllCalendarsShown({ "Calendar/A.ics": { color: "#4f7cff", show: true } }, entries, false);
		expect(entries.map((entry) => entry.key).every((key) => next[key]?.show === false)).toBe(true);
	});

	it("shows every listed calendar at once, and keeps colours", () => {
		const next = setAllCalendarsShown({ "Calendar/B.ics": { color: "#e0533d", show: false } }, entries, true);
		expect(entries.every((entry) => next[entry.key]?.show === true)).toBe(true);
		expect(next["Calendar/B.ics"].color).toBe("#e0533d");
		// The own calendar was not in the stored record, so it gets a palette colour.
		expect(next[OWN_KEY].show).toBe(true);
	});
});

describe("what Lam may write to", () => {
	const writable = caldavKey("server-1", "/personal/");
	const readOnly = caldavKey("server-1", "/holidays/");
	const mirror = caldavKey("server-2", "/lam/");
	const calendars: Record<string, CalendarSettings> = {
		[writable]: { color: "#111111", show: true, name: "Personal", writable: true },
		[readOnly]: { color: "#222222", show: true, name: "Holidays", writable: false },
		[mirror]: { color: "#333333", show: true, name: "Lam", writable: true },
		[OWN_KEY]: { color: "#444444", show: true },
	};

	it("follows a note rename onto a calendar that granted write, and nowhere else", () => {
		// A note rename is a WRITE: read-only collections and Lam's own one-way
		// mirror are left alone, and so is anything that is not a server calendar.
		expect(renameableCalendars(calendars, mirror)).toEqual([writable]);
		expect(renameableCalendars(calendars, "")).toEqual([writable, mirror]);
		expect(renameableCalendars({}, "")).toEqual([]);
	});

	it("says why a server write is refused, in the words the notice uses", () => {
		expect(serverWriteRefusal(calendars, writable, mirror)).toBe("");
		expect(serverWriteRefusal(calendars, readOnly, mirror)).toContain("read-only");
		expect(serverWriteRefusal(calendars, mirror, mirror)).toContain("own mirror");
		// A calendar nobody ticked is not writable yet, and a vault key never is.
		expect(serverWriteRefusal(calendars, caldavKey("server-9", "/x/"), mirror)).toContain("read-only");
		expect(serverWriteRefusal(calendars, OWN_KEY, mirror)).toBe("that is not a server calendar.");
	});
});
