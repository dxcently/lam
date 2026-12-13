import { describe, expect, it } from "vitest";
import {
	contentHash,
	createEventIcs,
	isOwnEventFile,
	newUid,
	noteUri,
	ownEventPath,
	ownFileName,
	ownFolder,
	ownFolderFrom,
	parseOwnEvent,
	renameNoteInIcs,
	updateEventIcs,
	type OwnEventDraft,
} from "./own";

const VAULT = "My Vault";

function draft(overrides: Partial<OwnEventDraft> = {}): OwnEventDraft {
	return {
		uid: "lam-20260105T101530Z-abc123",
		title: "Dentist",
		allDay: false,
		start: "2026-01-05T09:30",
		end: "2026-01-05T10:30",
		location: "Room 1",
		description: "Bring the form\nand a pen",
		notes: [],
		recurring: false,
		...overrides,
	};
}

/** The VEVENT's property map, keyed by the property line as written. */
function properties(source: string): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	for (const line of source.split(/\r?\n/)) {
		if (line.startsWith(" ") || line.startsWith("\t") || !line.includes(":")) continue;
		const colon = line.indexOf(":");
		(out[line.slice(0, colon)] ??= []).push(line.slice(colon + 1));
	}
	return out;
}

describe("the own folder", () => {
	it("is a subfolder of the calendar folder, and only its own files count", () => {
		const folder = ownFolder("02 ◇ BALTHASAR/Calendar");
		expect(folder).toBe("02 ◇ BALTHASAR/Calendar/lam");
		expect(isOwnEventFile(`${folder}/one.ics`, folder)).toBe(true);
		// The calendar folder scan reads this same folder as read-only calendars.
		expect(isOwnEventFile("02 ◇ BALTHASAR/Calendar/Personal.ics", folder)).toBe(false);
		expect(isOwnEventFile(`${folder}/nested/two.ics`, folder)).toBe(false);
		expect(isOwnEventFile(`${folder}/notes.md`, folder)).toBe(false);
	});

	it("takes an explicit setting, and falls back to the first source FOLDER (0.6.16)", () => {
		expect(ownFolderFrom(["Calendar"], "")).toBe("Calendar/lam");
		expect(ownFolderFrom(["Calendar"], " Calendar/Own/ ")).toBe("Calendar/Own");
		// A file source is not a place to put a folder in: the first FOLDER decides.
		expect(ownFolderFrom(["Elsewhere/Holidays.ics", "Other/Calendar"], "")).toBe("Other/Calendar/lam");
		// No folder source at all: the own calendar still lands somewhere sensible.
		expect(ownFolderFrom(["Elsewhere/Holidays.ics"], "")).toBe("Calendar/lam");
		expect(ownFolderFrom([], "")).toBe("Calendar/lam");
	});

	it("names one file per event after its UID", () => {
		expect(ownFileName("lam-20260105T101530Z-abc123")).toBe("lam-20260105T101530Z-abc123.ics");
		expect(ownFileName("a/b:c d")).toBe("a-b-c-d.ics");
		expect(ownFileName("")).toBe("event.ics");
		expect(ownEventPath("Calendar/lam", "u1")).toBe("Calendar/lam/u1.ics");
	});

	it("mints a file-name-safe UID", () => {
		const uid = newUid(new Date(Date.UTC(2026, 0, 5, 10, 15, 30)));
		expect(uid).toMatch(/^lam-20260105T101530Z-[a-z0-9]{6}$/);
		expect(ownFileName(uid)).toBe(`${uid}.ics`);
		expect(newUid()).not.toBe(newUid());
	});
});

describe("an own event file", () => {
	it("round-trips through create → parse", () => {
		const source = createEventIcs(draft(), VAULT);
		expect(source).toContain("PRODID:-//lam//EN");
		expect(source.startsWith("BEGIN:VCALENDAR")).toBe(true);
		expect(source.trimEnd().endsWith("END:VCALENDAR")).toBe(true);

		const parsed = parseOwnEvent(source);
		expect(parsed).toMatchObject({
			uid: "lam-20260105T101530Z-abc123",
			title: "Dentist",
			allDay: false,
			start: "2026-01-05T09:30",
			end: "2026-01-05T10:30",
			location: "Room 1",
			description: "Bring the form\nand a pen",
			notes: [],
			recurring: false,
		});
	});

	it("writes a timed event in UTC and an all-day one with an exclusive DTEND", () => {
		const timed = properties(createEventIcs(draft(), VAULT));
		// The test time zone is UTC, so a UTC `Z` value is the same wall clock.
		expect(timed.DTSTART).toEqual(["20260105T093000Z"]);
		expect(timed.DTEND).toEqual(["20260105T103000Z"]);

		const allDay = properties(
			createEventIcs(draft({ allDay: true, start: "2026-01-08", end: "2026-01-09" }), VAULT),
		);
		expect(allDay["DTSTART;VALUE=DATE"]).toEqual(["20260108"]);
		// Inclusive 8–9 January in Lam = exclusive DTEND 10 January in the file.
		expect(allDay["DTEND;VALUE=DATE"]).toEqual(["20260110"]);

		// …and reading it back gives the inclusive end again.
		const parsed = parseOwnEvent(
			createEventIcs(draft({ allDay: true, start: "2026-01-08", end: "2026-01-09" }), VAULT),
		);
		expect(parsed).toMatchObject({ allDay: true, start: "2026-01-08", end: "2026-01-09" });
	});

	it("stores a single-day all-day event as a one-day span", () => {
		const parsed = parseOwnEvent(
			createEventIcs(draft({ allDay: true, start: "2026-01-08", end: "2026-01-08" }), VAULT),
		);
		expect(parsed).toMatchObject({ allDay: true, start: "2026-01-08", end: "2026-01-08" });
		const file = properties(createEventIcs(draft({ allDay: true, start: "2026-01-08", end: "2026-01-08" }), VAULT));
		expect(file["DTEND;VALUE=DATE"]).toEqual(["20260109"]);
	});

	it("keeps every property it does not manage, and bumps SEQUENCE on edit", () => {
		const existing = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//some other app//EN
BEGIN:VEVENT
UID:foreign-uid
SUMMARY:Old title
DTSTART:20260201T080000Z
DTEND:20260201T090000Z
SEQUENCE:7
CATEGORIES:work,deep
URL:https://example.com/event
X-OTHER-APP;X-FOO=bar:keep me
ATTACH:https://example.com/file.pdf
BEGIN:VALARM
ACTION:DISPLAY
TRIGGER:-PT10M
END:VALARM
END:VEVENT
END:VCALENDAR`;

		const edited = updateEventIcs(existing, draft({ uid: "foreign-uid", title: "New title" }), VAULT);
		const props = properties(edited);
		expect(props.SUMMARY).toEqual(["New title"]);
		expect(props.CATEGORIES).toEqual(["work,deep"]);
		expect(props.URL).toEqual(["https://example.com/event"]);
		expect(props["X-OTHER-APP;X-FOO=bar"]).toEqual(["keep me"]);
		// An attachment Lam did not write is not Lam's to drop.
		expect(props.ATTACH).toEqual(["https://example.com/file.pdf"]);
		expect(edited).toContain("BEGIN:VALARM");
		expect(props.SEQUENCE).toEqual(["8"]);
		expect(props["LAST-MODIFIED"]).toBeDefined();
		expect(props.DTSTAMP).toBeDefined();
	});

	it("starts a new file at SEQUENCE 0 and moves the fields the form edits", () => {
		const source = createEventIcs(draft(), VAULT);
		expect(properties(source).SEQUENCE).toEqual(["0"]);

		const edited = updateEventIcs(source, draft({ title: "Dentist (moved)", start: "2026-01-05T11:00", end: "2026-01-05T12:00" }), VAULT);
		const props = properties(edited);
		expect(props.SUMMARY).toEqual(["Dentist (moved)"]);
		expect(props.DTSTART).toEqual(["20260105T110000Z"]);
		expect(props.SEQUENCE).toEqual(["1"]);
		expect(parseOwnEvent(edited)).toMatchObject({ start: "2026-01-05T11:00", end: "2026-01-05T12:00" });
	});

	it("drops a field the form was emptied, rather than leaving a blank line", () => {
		const edited = updateEventIcs(
			createEventIcs(draft(), VAULT),
			draft({ location: "", description: "" }),
			VAULT,
		);
		const props = properties(edited);
		expect(props.LOCATION).toBeUndefined();
		expect(props.DESCRIPTION).toBeUndefined();
	});

	it("refuses a body that is not iCalendar", () => {
		expect(parseOwnEvent("")).toBeNull();
		expect(parseOwnEvent("not an icalendar")).toBeNull();
		expect(parseOwnEvent("BEGIN:VCALENDAR\nVERSION:2.0\nEND:VCALENDAR")).toBeNull();
		// A body with no usable VEVENT is replaced rather than half-edited.
		expect(updateEventIcs("nonsense", draft(), VAULT)).toContain("BEGIN:VEVENT");
	});

	it("keeps a hand-edited RRULE visible", () => {
		const withRule = createEventIcs(draft(), VAULT).replace(
			"BEGIN:VEVENT",
			"BEGIN:VEVENT\r\nRRULE:FREQ=WEEKLY;COUNT=3",
		);
		expect(parseOwnEvent(withRule)?.recurring).toBe(true);
	});
});

describe("linked notes", () => {
	it("writes one X-LAM-NOTE and one ATTACH per note", () => {
		const source = createEventIcs(draft({ notes: ["Notes/One.md", "Journal/Two.md"] }), VAULT);
		const props = properties(source);

		expect(props["X-LAM-NOTE"]).toEqual(["Notes/One.md", "Journal/Two.md"]);
		expect(props.ATTACH).toEqual([
			"obsidian://open?vault=My%20Vault&file=Notes%2FOne.md",
			"obsidian://open?vault=My%20Vault&file=Journal%2FTwo.md",
		]);
		expect(noteUri(VAULT, "Notes/One.md")).toBe(props.ATTACH[0]);
		expect(parseOwnEvent(source)?.notes).toEqual(["Notes/One.md", "Journal/Two.md"]);
	});

	it("replaces the link set on edit and leaves other attachments alone", () => {
		const existing = createEventIcs(draft({ notes: ["Notes/One.md"] }), VAULT).replace(
			"BEGIN:VEVENT",
			"BEGIN:VEVENT\r\nATTACH:https://example.com/file.pdf",
		);
		const edited = updateEventIcs(existing, draft({ notes: ["Notes/Three.md"] }), VAULT);
		const props = properties(edited);

		expect(props["X-LAM-NOTE"]).toEqual(["Notes/Three.md"]);
		expect(props.ATTACH).toEqual(["https://example.com/file.pdf", noteUri(VAULT, "Notes/Three.md")]);
		expect(parseOwnEvent(edited)?.notes).toEqual(["Notes/Three.md"]);
	});

	it("follows a note that was renamed or moved", () => {
		const source = createEventIcs(draft({ notes: ["Notes/One.md", "Notes/Keep.md"] }), VAULT);
		const renamed = renameNoteInIcs(source, "Notes/One.md", "Archive/One.md", VAULT);

		expect(renamed).not.toBeNull();
		const props = properties(renamed ?? "");
		expect(props["X-LAM-NOTE"]).toEqual(["Archive/One.md", "Notes/Keep.md"]);
		expect(props.ATTACH).toContain(noteUri(VAULT, "Archive/One.md"));
		expect(parseOwnEvent(renamed ?? "")?.notes).toEqual(["Archive/One.md", "Notes/Keep.md"]);
		// Following a moved note is an edit of the event file, so the revision moves.
		expect(props.SEQUENCE).toEqual(["1"]);
	});

	it("follows a note whose folder was renamed", () => {
		const source = createEventIcs(draft({ notes: ["Notes/Deep/One.md"] }), VAULT);
		const renamed = renameNoteInIcs(source, "Notes", "Archive/Notes", VAULT);
		expect(parseOwnEvent(renamed ?? "")?.notes).toEqual(["Archive/Notes/Deep/One.md"]);
	});

	it("reports no change when this event links to nothing that moved", () => {
		const source = createEventIcs(draft({ notes: ["Notes/One.md"] }), VAULT);
		expect(renameNoteInIcs(source, "Other/Two.md", "Other/Three.md", VAULT)).toBeNull();
		expect(renameNoteInIcs("nonsense", "a.md", "b.md", VAULT)).toBeNull();
	});
});

describe("contentHash", () => {
	it("changes when the body changes, and not otherwise", () => {
		const source = createEventIcs(draft(), VAULT);
		expect(contentHash(source)).toBe(contentHash(`${source}`));
		expect(contentHash(source)).not.toBe(contentHash(source.replace("Dentist", "Doctor")));
	});
});
