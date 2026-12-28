import { describe, expect, it } from "vitest";
import {
	calendarEntries,
	calendarName,
	calendarPaths,
	isCalendarFile,
	isCoveredCalendar,
	isSourceFile,
	listIcsFiles,
	normalizeFolder,
	paletteColor,
	PALETTE,
	readSources,
	separateColors,
	reconcileCalendarSettings,
	sourceToAdd,
} from "./icsFiles";

const FOLDER = "Calendars";
const at = (name: string): string => `${FOLDER}/${name}`;

const PATHS = [
	at("Birthdays.ics"),
	at("Personal.ics"),
	at("Work.ICS"),
	at("notes.md"),
	at("archive/Old.ics"),
	"Other/Calendar/Foreign.ics",
	"Elsewhere/Holidays.ics",
	".obsidian/plugins/lam/main.js",
];

const FOLDERS = [FOLDER, at("archive"), "Other", "Other/Calendar", "Elsewhere"];

describe("folders and files", () => {
	it("normalises a folder path", () => {
		expect(normalizeFolder("  12 CALENDAR/ ")).toBe("12 CALENDAR");
		expect(normalizeFolder("/a/b/")).toBe("a/b");
		expect(normalizeFolder("")).toBe("");
	});

	it("counts only the .ics files directly in a folder", () => {
		expect(listIcsFiles(PATHS, FOLDER)).toEqual([at("Birthdays.ics"), at("Personal.ics"), at("Work.ICS")]);
		expect(isCalendarFile(at("archive/Old.ics"), FOLDER)).toBe(false);
		expect(isCalendarFile("Other/Calendar/Foreign.ics", FOLDER)).toBe(false);
		expect(isCalendarFile(at("notes.md"), FOLDER)).toBe(false);
		expect(isCalendarFile(at("Work.ICS"), FOLDER)).toBe(true);
		// The vault root is a folder too, and only its own files count.
		expect(listIcsFiles(["A.ics", "nested/B.ics"], "")).toEqual(["A.ics"]);
	});

	it("tells a file source from a folder source by its extension", () => {
		expect(isSourceFile("Elsewhere/Holidays.ics")).toBe(true);
		expect(isSourceFile("Elsewhere/Holidays.ICS")).toBe(true);
		expect(isSourceFile("Elsewhere")).toBe(false);
		expect(isSourceFile(FOLDER)).toBe(false);
	});

	it("names a calendar after its file", () => {
		expect(calendarName(at("Work.ics"))).toBe("Work");
		expect(calendarName(at("UPPER.ICS"))).toBe("UPPER");
		expect(calendarName(at("2026, Q1 calendar.ics"))).toBe("2026, Q1 calendar");
	});
});

describe("the calendar sources", () => {
	it("reads a file in a folder source as one calendar of it", () => {
		expect(calendarPaths([FOLDER], PATHS)).toEqual([at("Birthdays.ics"), at("Personal.ics"), at("Work.ICS")]);
	});

	it("takes a single .ics file source as it is, wherever it lives", () => {
		expect(calendarPaths(["Elsewhere/Holidays.ics"], PATHS)).toEqual(["Elsewhere/Holidays.ics"]);
		// …and nothing when the vault no longer has it.
		expect(calendarPaths(["Elsewhere/Gone.ics"], PATHS)).toEqual([]);
	});

	it("mixes several folders and files, in the order they were listed", () => {
		const sources = ["Other/Calendar", "Elsewhere/Holidays.ics", at("archive")];
		expect(calendarPaths(sources, PATHS)).toEqual([
			"Other/Calendar/Foreign.ics",
			"Elsewhere/Holidays.ics",
			at("archive/Old.ics"),
		]);
	});

	it("counts a file reached twice as ONE calendar, at its first position", () => {
		// `archive/Old.ics` is inside the calendar folder but not directly in it, so
		// the folder source does not cover it; the second source names the file.
		const twice = calendarPaths([FOLDER, at("archive/Old.ics"), "Other/Calendar"], PATHS);
		expect(twice).toEqual([
			at("Birthdays.ics"),
			at("Personal.ics"),
			at("Work.ICS"),
			at("archive/Old.ics"),
			"Other/Calendar/Foreign.ics",
		]);
		// The same file as a folder's file and as a file source is one calendar.
		expect(calendarPaths([FOLDER, at("Personal.ics")], PATHS)).toHaveLength(3);
	});

	it("never counts Lam's own calendar file, even inside a source folder (0.6.17)", () => {
		const own = at("Lam.ics");
		const withOwn = [...PATHS, own];
		expect(calendarPaths([FOLDER], withOwn, [own])).toEqual([at("Birthdays.ics"), at("Personal.ics"), at("Work.ICS")]);
		// A file source naming it is excluded the same way.
		expect(calendarPaths([own, own], withOwn, [own])).toEqual([]);
		// …and its row is not built either, so settings and the filter menu never
		// offer it as somebody's read-only calendar.
		expect(calendarEntries(withOwn, [FOLDER], {}, [own]).map((entry) => entry.path)).toEqual([
			at("Birthdays.ics"),
			at("Personal.ics"),
			at("Work.ICS"),
		]);
		// Without the exclusion it IS just another file — the rule is the path.
		expect(calendarPaths([FOLDER], withOwn)).toContain(own);
	});

	it("ignores a subfolder's file when the folder itself is a source", () => {
		expect(calendarPaths([FOLDER], PATHS)).not.toContain(at("archive/Old.ics"));
	});

	it("tells what the sources already cover", () => {
		expect(isCoveredCalendar(at("Personal.ics"), [FOLDER])).toBe(true);
		expect(isCoveredCalendar("Elsewhere/Holidays.ics", ["Elsewhere/Holidays.ics"])).toBe(true);
		expect(isCoveredCalendar("Elsewhere/Holidays.ics", [FOLDER])).toBe(false);
		expect(isCoveredCalendar(at("archive/Old.ics"), [FOLDER])).toBe(false);
		expect(isCoveredCalendar(at("notes.md"), [FOLDER])).toBe(false);
	});
});

describe("migrating 0.6.15's two settings into the one list", () => {
	it("puts the old calendar folder first, then the old additional files", () => {
		expect(readSources(undefined, "Calendar", ["Elsewhere/Holidays.ics"])).toEqual([
			"Calendar",
			"Elsewhere/Holidays.ics",
		]);
	});

	it("reads nothing for a vault that never set one", () => {
		expect(readSources(undefined, "", [])).toEqual([]);
		expect(readSources(undefined, undefined, undefined)).toEqual([]);
	});

	it("drops the duplicates the old pair could hold", () => {
		// A file listed as an extra that also sits in the folder is ONE source: the
		// folder covers it.
		expect(readSources(undefined, "Calendar", ["Calendar/Personal.ics"])).toEqual([
			"Calendar",
			"Calendar/Personal.ics",
		]);
		expect(readSources(undefined, "Calendar/", ["Calendar"])).toEqual(["Calendar"]);
	});

	it("trusts a list it already has, and never re-migrates over it", () => {
		expect(readSources(["Other/Calendar", "Elsewhere/Holidays.ics"], "Calendar", ["Gone.ics"])).toEqual([
			"Other/Calendar",
			"Elsewhere/Holidays.ics",
		]);
	});

	it("normalises what it reads and ignores what it cannot use", () => {
		expect(readSources(["/Calendar/", "", 7, null], undefined, undefined)).toEqual(["Calendar"]);
		// An empty list is a real answer: a fresh install reads no vault folder.
		expect(readSources([], undefined, [])).toEqual([]);
		expect(readSources([], "Calendars", ["Elsewhere/Holidays.ics"])).toEqual([]);
	});
});

describe("what adding a path to the sources adds", () => {
	it("takes an .ics file the vault has", () => {
		expect(sourceToAdd("Elsewhere/Holidays.ics", PATHS, FOLDERS)).toBe("Elsewhere/Holidays.ics");
	});

	it("takes a folder — the folder itself, not its files", () => {
		expect(sourceToAdd("Other/Calendar", PATHS, FOLDERS)).toBe("Other/Calendar");
		expect(sourceToAdd("/Other/Calendar/", PATHS, FOLDERS)).toBe("Other/Calendar");
	});

	it("takes nothing for a path the vault does not have", () => {
		expect(sourceToAdd("Elsewhere/Gone.ics", PATHS, FOLDERS)).toBeNull();
		expect(sourceToAdd("Nowhere", PATHS, FOLDERS)).toBeNull();
		expect(sourceToAdd("   ", PATHS, FOLDERS)).toBeNull();
	});
});

describe("calendar settings", () => {
	it("hands out the palette in source order, then cycles", () => {
		expect(paletteColor(0)).toBe(PALETTE[0]);
		expect(paletteColor(PALETTE.length)).toBe(PALETTE[0]);
		expect(paletteColor(-1)).toBe(PALETTE[PALETTE.length - 1]);
	});

	it("gives a new file a palette colour and starts it shown", () => {
		const entries = calendarEntries(PATHS, [FOLDER], {});
		expect(entries.map((entry) => entry.name)).toEqual(["Birthdays", "Personal", "Work"]);
		expect(entries.map((entry) => entry.color)).toEqual([PALETTE[0], PALETTE[1], PALETTE[2]]);
		expect(entries.every((entry) => entry.show)).toBe(true);
	});

	it("keeps a stored colour and a hidden calendar, across a folder and a file source", () => {
		const stored = {
			[at("Personal.ics")]: { color: "#123456", show: false },
			"Elsewhere/Holidays.ics": { color: "#abcdef", show: true },
		};
		const entries = calendarEntries(PATHS, [FOLDER, "Elsewhere/Holidays.ics"], stored);
		expect(entries.find((entry) => entry.name === "Personal")).toMatchObject({ color: "#123456", show: false });
		expect(entries.find((entry) => entry.name === "Holidays")).toMatchObject({ color: "#abcdef", show: true });
	});

	it("adds new files and drops files that are gone", () => {
		const stored = { [at("Deleted.ics")]: { color: "#123456", show: true } };
		const next = reconcileCalendarSettings(calendarEntries(PATHS, [FOLDER], stored), stored);
		expect(next).not.toBeNull();
		expect(Object.keys(next ?? {}).sort()).toEqual([at("Birthdays.ics"), at("Personal.ics"), at("Work.ICS")]);
	});

	it("reports no change when nothing moved, so data.json is not rewritten", () => {
		const entries = calendarEntries(PATHS, [FOLDER], {});
		const stored = Object.fromEntries(entries.map((entry) => [entry.path, { color: entry.color, show: true }]));
		expect(reconcileCalendarSettings(calendarEntries(PATHS, [FOLDER], stored), stored)).toBeNull();
	});

	it("starts a new calendar's deadlines off, and keeps a stored true", () => {
		const stored = { [at("Personal.ics")]: { color: "#123456", show: true, deadline: true } };
		const next = reconcileCalendarSettings(calendarEntries(PATHS, [FOLDER], stored), stored) ?? {};
		expect(next[at("Birthdays.ics")]?.deadline ?? false).toBe(false);
		expect(next[at("Personal.ics")]?.deadline).toBe(true);
	});
});

describe("calendar colours", () => {
	const cal = (color: string) => ({ color, show: true });

	it("takes shared palette colours apart and leaves hand-picked ones alone", () => {
		const next = separateColors({
			own: cal(PALETTE[2]),
			a: cal(PALETTE[0]),
			b: cal(PALETTE[2]),
			c: cal("#123456"),
			d: cal("#123456"),
		});
		expect(next.own.color).toBe(PALETTE[2]);
		expect(next.b.color).toBe(PALETTE[1]);
		expect(next.c.color).toBe("#123456");
		expect(next.d.color).toBe("#123456");
	});

	it("gives a new file a colour nobody wears", () => {
		const [entry] = calendarEntries(["Calendar/new.ics"], ["Calendar"], { own: cal(PALETTE[0]) });
		expect(entry.color).toBe(PALETTE[1]);
	});
});
