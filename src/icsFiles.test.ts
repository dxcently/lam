import { describe, expect, it } from "vitest";
import {
	calendarEntries,
	calendarName,
	DEFAULT_CALENDAR_FOLDER,
	isCalendarFile,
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
