import { describe, expect, it } from "vitest";
import { IcsCalendar } from "./ics";
import { isIcsPath, resolveIcsTarget, sessionEvents, type SessionCalendar } from "./openFile";
import { OWN_FILE_NAME } from "./own";

const FOLDER = "Calendars";
/** A source list: one folder. */
const SOURCES = [FOLDER];
/** The default own calendar file: `Lam.ics` in the vault root. */
const OWN = OWN_FILE_NAME;

describe("which calendar an .ics path means", () => {
	it("claims .ics paths and nothing else", () => {
		expect(isIcsPath(`${FOLDER}/Work.ics`)).toBe(true);
		expect(isIcsPath(`${FOLDER}/Work.ICS`)).toBe(true);
		expect(isIcsPath(`${FOLDER}/notes.md`)).toBe(false);
		expect(resolveIcsTarget(`${FOLDER}/notes.md`, SOURCES, OWN)).toEqual({ kind: "none" });
		expect(resolveIcsTarget("", SOURCES, OWN)).toEqual({ kind: "none" });
	});

	it("reads a file directly in the calendar folder as one calendar, named after it", () => {
		expect(resolveIcsTarget(`${FOLDER}/Work.ics`, SOURCES, OWN)).toEqual({
			kind: "calendar",
			path: `${FOLDER}/Work.ics`,
			name: "Work",
		});
		// The extension is not case-sensitive, and the name drops it either way.
		expect(resolveIcsTarget(`${FOLDER}/Holidays.ICS`, SOURCES, OWN)).toEqual({
			kind: "calendar",
			path: `${FOLDER}/Holidays.ICS`,
			name: "Holidays",
		});
	});

	it("reads Lam's own calendar file as the own calendar (0.6.17)", () => {
		expect(resolveIcsTarget(OWN, SOURCES, OWN)).toEqual({ kind: "own", path: OWN });
		// A leading slash is the same file.
		expect(resolveIcsTarget("/Lam.ics", SOURCES, OWN)).toEqual({ kind: "own", path: "/Lam.ics" });
	});

	it("checks the own file first, even when it sits in a source folder", () => {
		const own = `${FOLDER}/Lam.ics`;
		expect(resolveIcsTarget(own, SOURCES, own)).toEqual({ kind: "own", path: own });
	});

	it("honours a custom own file, and leaves the default path alone", () => {
		const custom = "Personal/Events.ics";
		expect(resolveIcsTarget(custom, SOURCES, custom)).toEqual({ kind: "own", path: custom });
		// With the own file elsewhere, `Lam.ics` at the root is just another file.
		expect(resolveIcsTarget("Lam.ics", SOURCES, custom)).toEqual({ kind: "file", path: "Lam.ics", name: "Lam" });
		// …and so is one in a source folder.
		expect(resolveIcsTarget(`${FOLDER}/Lam.ics`, SOURCES, custom)).toEqual({
			kind: "calendar",
			path: `${FOLDER}/Lam.ics`,
			name: "Lam",
		});
	});

	it("opens an .ics file with no sources at all, as a session file", () => {
		expect(resolveIcsTarget(`${FOLDER}/Work.ics`, [], OWN)).toEqual({
			kind: "file",
			path: `${FOLDER}/Work.ics`,
			name: "Work",
		});
		expect(resolveIcsTarget(OWN, [], OWN)).toEqual({ kind: "own", path: OWN });
	});

	it("treats any other .ics in the vault as a session-only file", () => {
		expect(resolveIcsTarget("Elsewhere/Holidays.ics", SOURCES, OWN)).toEqual({
			kind: "file",
			path: "Elsewhere/Holidays.ics",
			name: "Holidays",
		});
		// A subfolder of the calendar folder is not a calendar of its own.
		expect(resolveIcsTarget(`${FOLDER}/archive/Old.ics`, SOURCES, OWN)).toEqual({
			kind: "file",
			path: `${FOLDER}/archive/Old.ics`,
			name: "Old",
		});
	});

	it("treats a file SOURCE as a calendar, wherever it lives", () => {
		const extra = "Elsewhere/Holidays.ics";
		expect(resolveIcsTarget(extra, [...SOURCES, extra], OWN)).toEqual({
			kind: "calendar",
			path: extra,
			name: "Holidays",
		});
		// Still just a session file when no source names it.
		expect(resolveIcsTarget(extra, SOURCES, OWN).kind).toBe("file");
	});

	it("treats a second folder source's files as calendars too", () => {
		expect(resolveIcsTarget("Other/Calendar/Foreign.ics", [FOLDER, "Other/Calendar"], OWN)).toEqual({
			kind: "calendar",
			path: "Other/Calendar/Foreign.ics",
			name: "Foreign",
		});
	});

	it("treats a file at the vault root as a calendar when a source is the root", () => {
		expect(resolveIcsTarget("Root.ics", [""], "Lam.ics")).toEqual({
			kind: "calendar",
			path: "Root.ics",
			name: "Root",
		});
		expect(resolveIcsTarget("Root.ics", SOURCES, "Lam.ics").kind).toBe("file");
	});
});

describe("a session-parsed calendar file", () => {
	const source = [
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//test//EN",
		"BEGIN:VEVENT",
		"UID:a@test",
		"DTSTAMP:20260101T000000Z",
		"DTSTART;VALUE=DATE:20260112",
		"DTEND;VALUE=DATE:20260113",
		"SUMMARY:Work day",
		"LOCATION:Office",
		"END:VEVENT",
		"END:VCALENDAR",
	].join("\r\n");

	const session: SessionCalendar = {
		path: "Elsewhere/Work.ics",
		name: "Work",
		color: "#4f7cff",
		calendar: IcsCalendar.parse(source) as IcsCalendar,
	};

	it("draws its occurrences as ordinary, read-only events", () => {
		const events = sessionEvents(session, "2026-01-01", "2026-01-31");
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			uid: "a@test",
			title: "Work day",
			allDay: true,
			start: "2026-01-12",
			calendarPath: "Elsewhere/Work.ics",
			calendarName: "Work",
			color: "#4f7cff",
			source: "vault",
		});
		// No notes: the modal must not offer to edit a session-only file.
		expect(events[0].notes).toBeUndefined();
	});

	it("yields nothing outside the window", () => {
		expect(sessionEvents(session, "2026-03-01", "2026-03-31")).toEqual([]);
	});

	it("rewrites the title a rule covers, and keeps the original beside it", () => {
		const rules = [{ match: "Work", replace: "Office", calendar: "Elsewhere/Work.ics" }];
		const [event] = sessionEvents(session, "2026-01-01", "2026-01-31", rules);
		expect(event).toMatchObject({ title: "Office day", rawTitle: "Work day" });
		// A rule scoped to another calendar leaves this one's title alone.
		const elsewhere = [{ match: "Work", replace: "Office", calendar: "Elsewhere/Other.ics" }];
		const [untouched] = sessionEvents(session, "2026-01-01", "2026-01-31", elsewhere);
		expect(untouched).toMatchObject({ title: "Work day", rawTitle: "Work day" });
	});
});
