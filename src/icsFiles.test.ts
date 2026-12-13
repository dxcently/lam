import { describe, expect, it } from "vitest";
import {
	calendarEntries,
	calendarName,
	DEFAULT_CALENDAR_FOLDER,
	extraEntries,
	filesForExtra,
	isCalendarFile,
	isCoveredCalendar,
	listIcsFiles,
	normalizeFolder,
	paletteColor,
	PALETTE,
	reconcileCalendarSettings,
} from "./icsFiles";

const FOLDER = DEFAULT_CALENDAR_FOLDER;
const at = (name: string): string => `${FOLDER}/${name}`;

const PATHS = [
	at("Birthdays.ics"),
	at("Personal.ics"),
	at("Work.ICS"),
	at("notes.md"),
	at("archive/Old.ics"),
	"Other/Calendar/Foreign.ics",
	".obsidian/plugins/lam/main.js",
];

describe("the calendar folder", () => {
	it("defaults to the exporter's folder", () => {
		expect(DEFAULT_CALENDAR_FOLDER).toBe("02 ◇ BALTHASAR/Calendar");
	});

	it("normalises a folder path", () => {
		expect(normalizeFolder("  12 CALENDAR/ ")).toBe("12 CALENDAR");
		expect(normalizeFolder("/a/b/")).toBe("a/b");
		expect(normalizeFolder("")).toBe("");
	});

	it("takes every .ics file directly in the folder, and nothing else", () => {
		expect(listIcsFiles(PATHS, FOLDER)).toEqual([at("Birthdays.ics"), at("Personal.ics"), at("Work.ICS")]);
	});

	it("ignores subfolders, other folders and other extensions", () => {
		expect(isCalendarFile(at("archive/Old.ics"), FOLDER)).toBe(false);
		expect(isCalendarFile("Other/Calendar/Foreign.ics", FOLDER)).toBe(false);
		expect(isCalendarFile(at("notes.md"), FOLDER)).toBe(false);
		expect(isCalendarFile(at("Work.ICS"), FOLDER)).toBe(true);
	});

	it("lists the vault root when the folder is empty", () => {
		expect(listIcsFiles(["A.ics", "nested/B.ics"], "")).toEqual(["A.ics"]);
	});

	it("names a calendar after its file", () => {
		expect(calendarName(at("Work.ics"))).toBe("Work");
		expect(calendarName(at("UPPER.ICS"))).toBe("UPPER");
		expect(calendarName(at("2026, Q1 calendar.ics"))).toBe("2026, Q1 calendar");
	});
});

describe("calendar settings", () => {
	it("hands out the palette in file order, then cycles", () => {
		expect(paletteColor(0)).toBe(PALETTE[0]);
		expect(paletteColor(PALETTE.length)).toBe(PALETTE[0]);
		expect(paletteColor(-1)).toBe(PALETTE[PALETTE.length - 1]);
	});

	it("gives a new file a palette colour and starts it shown", () => {
		const entries = calendarEntries(PATHS, FOLDER, {});
		expect(entries.map((entry) => entry.name)).toEqual(["Birthdays", "Personal", "Work"]);
		expect(entries.map((entry) => entry.color)).toEqual([PALETTE[0], PALETTE[1], PALETTE[2]]);
		expect(entries.every((entry) => entry.show)).toBe(true);
	});

	it("keeps a stored colour and a hidden calendar", () => {
		const stored = { [at("Personal.ics")]: { color: "#123456", show: false } };
		const entries = calendarEntries(PATHS, FOLDER, stored);
		const personal = entries.find((entry) => entry.name === "Personal");
		expect(personal).toMatchObject({ color: "#123456", show: false });
	});

	it("adds new files and drops files that are gone", () => {
		const stored = { [at("Deleted.ics")]: { color: "#123456", show: true } };
		const next = reconcileCalendarSettings(calendarEntries(PATHS, FOLDER, stored), stored);
		expect(next).not.toBeNull();
		expect(Object.keys(next ?? {}).sort()).toEqual([at("Birthdays.ics"), at("Personal.ics"), at("Work.ICS")]);
	});

	it("reports no change when nothing moved, so data.json is not rewritten", () => {
		const entries = calendarEntries(PATHS, FOLDER, {});
		const stored = Object.fromEntries(entries.map((entry) => [entry.path, { color: entry.color, show: true }]));
		expect(reconcileCalendarSettings(calendarEntries(PATHS, FOLDER, stored), stored)).toBeNull();
	});
});

describe("additional calendar files", () => {
	const extra = "Elsewhere/Shared.ics";

	it("counts a file in the folder and a chosen file as already covered", () => {
		expect(isCoveredCalendar(at("Personal.ics"), FOLDER, [])).toBe(true);
		expect(isCoveredCalendar(extra, FOLDER, [extra])).toBe(true);
	});

	it("does not count anything else", () => {
		expect(isCoveredCalendar(extra, FOLDER, [])).toBe(false);
		expect(isCoveredCalendar(at("archive/Old.ics"), FOLDER, [])).toBe(false);
		expect(isCoveredCalendar(at("notes.md"), FOLDER, [])).toBe(false);
	});

	it("makes an entry per chosen file, named after it", () => {
		const entries = extraEntries([extra, at("archive/Old.ics")], {}, 3);
		expect(entries.map((entry) => entry.name)).toEqual(["Shared", "Old"]);
		expect(entries.map((entry) => entry.path)).toEqual([extra, at("archive/Old.ics")]);
	});

	it("continues the folder palette so two calendars never share a colour", () => {
		const folder = calendarEntries(PATHS, FOLDER, {});
		const extras = extraEntries([extra], {}, folder.length);
		expect(extras[0].color).toBe(paletteColor(folder.length));
		expect(folder.map((entry) => entry.color)).not.toContain(extras[0].color);
	});

	it("keeps the stored colour of a file whose copy is gone", () => {
		const entries = extraEntries([extra], { [extra]: { color: "#abcdef", show: false } }, 0);
		expect(entries[0]).toMatchObject({ color: "#abcdef", show: false });
	});

	it("reconciles alongside the folder's own files", () => {
		const entries = [...calendarEntries(PATHS, FOLDER, {}), ...extraEntries([extra], {}, 3)];
		const next = reconcileCalendarSettings(entries, {}) ?? {};
		expect(Object.keys(next)).toContain(extra);
		expect(Object.keys(next)).toHaveLength(4);
	});
});

describe("adding a path to the additional files", () => {
	it("takes an .ics file as it is", () => {
		expect(filesForExtra("Other/Calendar/Foreign.ics", PATHS, FOLDER, [])).toEqual(["Other/Calendar/Foreign.ics"]);
	});

	it("takes nothing for a path the vault does not have", () => {
		expect(filesForExtra("Elsewhere/Gone.ics", PATHS, FOLDER, [])).toEqual([]);
	});

	it("takes every .ics file directly inside a folder, not its subfolders", () => {
		expect(filesForExtra("Other/Calendar", PATHS, FOLDER, [])).toEqual(["Other/Calendar/Foreign.ics"]);
		// `archive/` holds one, but it is inside the calendar folder as a subfolder
		// that the folder rule ignores; adding it as a folder picks that file up.
		expect(filesForExtra(at("archive"), PATHS, FOLDER, [])).toEqual([at("archive/Old.ics")]);
	});

	it("leaves out what Lam already reads", () => {
		// The calendar folder itself adds nothing: every file in it is already read.
		expect(filesForExtra(FOLDER, PATHS, FOLDER, [])).toEqual([]);
		expect(filesForExtra(at("Personal.ics"), PATHS, FOLDER, [])).toEqual([]);
		expect(filesForExtra("Other/Calendar", PATHS, FOLDER, ["Other/Calendar/Foreign.ics"])).toEqual([]);
	});

	it("adds nothing for a folder with no .ics file in it", () => {
		expect(filesForExtra("Nowhere", PATHS, FOLDER, [])).toEqual([]);
	});
});
