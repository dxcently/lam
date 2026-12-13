import { describe, expect, it } from "vitest";
import { DEFAULT_CALENDAR_FOLDER } from "./icsFiles";
import { IcsCalendar } from "./ics";
import { isIcsPath, resolveIcsTarget, sessionEvents, type SessionCalendar } from "./openFile";
import { ownFolderFrom } from "./own";

const FOLDER = DEFAULT_CALENDAR_FOLDER;
/** The default source list: one folder. */
const SOURCES = [FOLDER];
const OWN = ownFolderFrom(SOURCES, "");

describe("which calendar or event an .ics path means", () => {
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

	it("reads a file in the own folder as one event, not as a calendar", () => {
		expect(resolveIcsTarget(`${OWN}/lam-20260105T101530Z-abc123.ics`, SOURCES, OWN)).toEqual({
			kind: "event",
			path: `${OWN}/lam-20260105T101530Z-abc123.ics`,
		});
	});

	it("checks the own folder first, even when it IS the calendar folder", () => {
		const shared = resolveIcsTarget(`${FOLDER}/event.ics`, SOURCES, FOLDER);
		expect(shared).toEqual({ kind: "event", path: `${FOLDER}/event.ics` });
	});

	it("honours a custom own folder, and leaves its old default alone", () => {
		const custom = "Personal/Events";
		expect(resolveIcsTarget(`${custom}/e1.ics`, SOURCES, custom)).toEqual({ kind: "event", path: `${custom}/e1.ics` });
		// The default location is now just another `.ics` file in a subfolder.
		expect(resolveIcsTarget(`${OWN}/e1.ics`, SOURCES, custom)).toEqual({
			kind: "file",
			path: `${OWN}/e1.ics`,
			name: "e1",
		});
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
		expect(resolveIcsTarget("Root.ics", [""], "lam")).toEqual({ kind: "calendar", path: "Root.ics", name: "Root" });
		expect(resolveIcsTarget("Root.ics", SOURCES, "lam").kind).toBe("file");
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
});
