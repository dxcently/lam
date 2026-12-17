import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import ICAL from "ical.js";
import {
	OwnFileUnreadable,
	queueOwnWrite,
	conflictCopyKind,
	contentHash,
	createEventIcs,
	eventIcs,
	folderOf,
	isLamCalendar,
	isOwnFile,
	mergeOwnCalendars,
	newUid,
	noteUri,
	ownDraftFor,
	ownFileName,
	ownFilePath,
	ownFolder,
	ownFolderFrom,
	parseOwnCalendar,
	parseOwnEvent,
	removeOwnEvent,
	renameNoteInIcs,
	renameNoteInOwnCalendar,
	serializeOwnCalendar,
	setIconInIcs,
	updateEventInCalendar,
	upsertOwnEvent,
	OWN_FILE_NAME,
	type OwnEventDraft,
} from "./own";
import { formatLocalDateTime } from "./dates";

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

describe("the own calendar file", () => {
	it("is Lam.ics in the vault root unless it was pointed somewhere", () => {
		expect(OWN_FILE_NAME).toBe("Lam.ics");
		expect(ownFilePath("")).toBe("Lam.ics");
		expect(ownFilePath("  ")).toBe("Lam.ics");
		expect(ownFilePath("/Lam.ics/")).toBe("Lam.ics");
		expect(ownFilePath("Calendar/My Lam.ics")).toBe("Calendar/My Lam.ics");
	});

	it("is recognised by its path, and nothing else is", () => {
		expect(isOwnFile("Lam.ics", "")).toBe(true);
		expect(isOwnFile("/Lam.ics", "")).toBe(true);
		expect(isOwnFile("Calendar/Lam.ics", "")).toBe(false);
		expect(isOwnFile("Other.ics", "")).toBe(false);
		expect(isOwnFile("Calendar/Tasks.ics", "Calendar/Tasks.ics")).toBe(true);
	});

	it("knows its folder and its file name", () => {
		expect(folderOf("Lam.ics")).toBe("");
		expect(folderOf("Calendar/Own/Lam.ics")).toBe("Calendar/Own");
		expect(ownFileName("lam-20260105T101530Z-abc123")).toBe("lam-20260105T101530Z-abc123.ics");
	});

	it("still knows where the PRE-0.6.17 folder was, for the migration", () => {
		expect(ownFolderFrom(["Calendar"], "")).toBe("Calendar/lam");
		expect(ownFolder("Calendars")).toBe("Calendars/lam");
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

	it("names one file per event after its UID, for the published resource", () => {
		expect(ownFileName("a/b:c d")).toBe("a-b-c-d.ics");
		expect(ownFileName("")).toBe("event.ics");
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

		const edited = upsertOwnEvent(existing, draft({ uid: "foreign-uid", title: "New title" }), VAULT);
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

		const edited = upsertOwnEvent(source, draft({ title: "Dentist (moved)", start: "2026-01-05T11:00", end: "2026-01-05T12:00" }), VAULT);
		const props = properties(edited);
		expect(props.SUMMARY).toEqual(["Dentist (moved)"]);
		expect(props.DTSTART).toEqual(["20260105T110000Z"]);
		expect(props.SEQUENCE).toEqual(["1"]);
		expect(parseOwnEvent(edited)).toMatchObject({ start: "2026-01-05T11:00", end: "2026-01-05T12:00" });
	});

	it("drops a field the form was emptied, rather than leaving a blank line", () => {
		const edited = upsertOwnEvent(createEventIcs(draft(), VAULT), draft({ location: "", description: "" }), VAULT);
		const props = properties(edited);
		expect(props.LOCATION).toBeUndefined();
		expect(props.DESCRIPTION).toBeUndefined();
	});

	it("refuses a body that is not iCalendar", () => {
		expect(parseOwnEvent("")).toBeNull();
		expect(parseOwnEvent("not an icalendar")).toBeNull();
		expect(parseOwnEvent("BEGIN:VCALENDAR\nVERSION:2.0\nEND:VCALENDAR")).toBeNull();
		// A body that is not a calendar is never replaced: the write is refused.
		expect(() => upsertOwnEvent("nonsense", draft(), VAULT)).toThrow(OwnFileUnreadable);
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
		const edited = upsertOwnEvent(existing, draft({ notes: ["Notes/Three.md"] }), VAULT);
		const props = properties(edited);

		expect(props["X-LAM-NOTE"]).toEqual(["Notes/Three.md"]);
		expect(props.ATTACH).toEqual(["https://example.com/file.pdf", noteUri(VAULT, "Notes/Three.md")]);
		expect(parseOwnEvent(edited)?.notes).toEqual(["Notes/Three.md"]);
	});

	it("drops a note path that would break its property onto a second line", () => {
		// A note path is a property VALUE: a line break in it writes properties of
		// its own, so it is refused rather than escaped.
		const notes = ["Notes/One.md", "bad\nX-LAM-NOTE:Injected.md", "bad\rX-LAM-NOTE:Injected.md", "bad\u0000.md"];
		const created = properties(createEventIcs(draft({ notes }), VAULT));
		expect(created["X-LAM-NOTE"]).toEqual(["Notes/One.md"]);
		expect(created.ATTACH).toEqual([noteUri(VAULT, "Notes/One.md")]);
		expect(Object.keys(created).filter((key) => key.startsWith("bad"))).toEqual([]);

		// The same on an edit, over a body that already links a note.
		const existing = createEventIcs(draft({ notes: ["Notes/One.md"] }), VAULT);
		const edited = properties(upsertOwnEvent(existing, draft({ notes }), VAULT));
		expect(edited["X-LAM-NOTE"]).toEqual(["Notes/One.md"]);
		expect(parseOwnEvent(upsertOwnEvent(existing, draft({ notes }), VAULT))?.notes).toEqual(["Notes/One.md"]);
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

/* ------------------------------------------------------------------ */
/* ------------------------------------------------------------------ */

/** A file holding the drafts given, in the order they are added. */
function calendarOf(drafts: OwnEventDraft[]): string {
	let body = "";
	for (const draft of drafts) {
		body = body === "" ? createEventIcs(draft, VAULT) : upsertOwnEvent(body, draft, VAULT);
	}
	return body;
}

/** The UIDs a body holds, in file order. */
function uids(source: string): string[] {
	return parseOwnCalendar(source).entries.map((entry) => entry.uid);
}

describe("one own calendar file", () => {
	const first = draft({ uid: "lam-b", title: "Dentist" });
	const second = draft({ uid: "lam-a", title: "Dinner", start: "2026-01-06T19:00", end: "2026-01-06T21:00" });

	it("holds several events, and reads every one back", () => {
		const body = calendarOf([first, second]);
		expect(body.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
		expect(body).toContain("PRODID:-//lam//EN");
		expect(body).toContain("VERSION:2.0");
		expect(body.trimEnd().endsWith("END:VCALENDAR")).toBe(true);

		const calendar = parseOwnCalendar(body);
		expect(calendar.lam).toBe(true);
		expect(calendar.entries).toHaveLength(2);
		expect(calendar.entries.map((entry) => entry.draft?.title)).toEqual(["Dinner", "Dentist"]);
		expect(calendar.entries[0].draft).toMatchObject({ uid: "lam-a", start: "2026-01-06T19:00" });
	});

	it("writes the VEVENTs in UID order, whatever order they were added in", () => {
		expect(uids(calendarOf([first, second]))).toEqual(["lam-a", "lam-b"]);
		// …and the same file twice is the same file.
		expect(calendarOf([second, first])).toBe(calendarOf([first, second]));
	});

	it("writes CRLF, never a bare LF", () => {
		const body = calendarOf([first]);
		expect(body).toContain("\r\n");
		expect(/(^|[^\r])\n/.test(body)).toBe(false);
	});

	it("edits one event in place and leaves the others alone", () => {
		const body = calendarOf([first, second]);
		const edited = upsertOwnEvent(body, draft({ uid: "lam-b", title: "Dentist (moved)" }), VAULT);
		const calendar = parseOwnCalendar(edited);
		expect(calendar.entries).toHaveLength(2);
		expect(calendar.entries.find((entry) => entry.uid === "lam-b")?.draft?.title).toBe("Dentist (moved)");
		// The other event's properties did not move.
		expect(calendar.entries.find((entry) => entry.uid === "lam-a")?.draft?.start).toBe("2026-01-06T19:00");
		expect(properties(edited).SEQUENCE).toBeDefined();
	});

	it("keeps every property it does not manage, VALARMs included", () => {
		const body = calendarOf([first]).replace(
			"BEGIN:VEVENT",
			"BEGIN:VEVENT\r\nX-OTHER-APP:keep me\r\nCATEGORIES:work\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT10M\r\nEND:VALARM",
		);
		const edited = upsertOwnEvent(body, draft({ uid: "lam-b", title: "Renamed" }), VAULT);
		const props = properties(edited);
		expect(props.SUMMARY).toEqual(["Renamed"]);
		expect(props["X-OTHER-APP"]).toEqual(["keep me"]);
		expect(props.CATEGORIES).toEqual(["work"]);
		expect(edited).toContain("BEGIN:VALARM");
	});

	it("adds an event that is not in the file yet", () => {
		const body = upsertOwnEvent(calendarOf([first]), second, VAULT);
		expect(uids(body)).toEqual(["lam-a", "lam-b"]);
	});

	it("starts a file from nothing, and refuses to replace a body it cannot read", () => {
		expect(uids(upsertOwnEvent("", first, VAULT))).toEqual(["lam-b"]);
		expect(() => upsertOwnEvent("not an icalendar", first, VAULT)).toThrow(OwnFileUnreadable);
	});

	it("removes one event and keeps the rest", () => {
		const body = removeOwnEvent(calendarOf([first, second]), "lam-a");
		expect(body).not.toBeNull();
		expect(uids(body ?? "")).toEqual(["lam-b"]);
		expect(removeOwnEvent(body ?? "", "lam-a")).toBeNull();
		expect(() => removeOwnEvent("nonsense", "lam-a")).toThrow(OwnFileUnreadable);
	});

	it("splits one event out for publishing, its own VTIMEZONE included", () => {
		// Another app's event, in a zone: the split has to carry that zone's
		// definition, or the resource does not stand on its own.
		const foreign = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//lam//EN\r\nBEGIN:VTIMEZONE\r\nTZID:Europe/Paris\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT\r\nUID:lam-a\r\nSUMMARY:Paris\r\nDTSTART;TZID=Europe/Paris:20260105T093000\r\nDTEND;TZID=Europe/Paris:20260105T103000\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
		const one = eventIcs(foreign, "lam-a");
		expect(one).not.toBeNull();
		expect(uids(one ?? "")).toEqual(["lam-a"]);
		expect(one).toContain("BEGIN:VTIMEZONE");
		expect(one).toContain("TZID:Europe/Paris");

		// An event with no TZID of its own carries no zone: Lam writes UTC.
		const own = calendarOf([first, second]);
		expect(eventIcs(own, "lam-b")).not.toContain("BEGIN:VTIMEZONE");
		expect(uids(eventIcs(own, "lam-b") ?? "")).toEqual(["lam-b"]);
		expect(eventIcs(own, "nobody")).toBeNull();
	});

	it("follows a moved note in every event that links to it", () => {
		const body = calendarOf([
			draft({ uid: "lam-a", notes: ["Notes/One.md"] }),
			draft({ uid: "lam-b", notes: ["Notes/Keep.md"] }),
		]);
		const renamed = renameNoteInOwnCalendar(body, "Notes/One.md", "Archive/One.md", VAULT);
		expect(renamed).not.toBeNull();
		const calendar = parseOwnCalendar(renamed ?? "");
		expect(calendar.entries.find((entry) => entry.uid === "lam-a")?.draft?.notes).toEqual(["Archive/One.md"]);
		expect(calendar.entries.find((entry) => entry.uid === "lam-b")?.draft?.notes).toEqual(["Notes/Keep.md"]);
		expect(renameNoteInOwnCalendar(body, "Other/Two.md", "Other/Three.md", VAULT)).toBeNull();
	});

	it("says whether a body is Lam's", () => {
		expect(isLamCalendar(calendarOf([first]))).toBe(true);
		expect(isLamCalendar("BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//other//EN\nEND:VCALENDAR")).toBe(false);
		expect(isLamCalendar("nonsense")).toBe(false);
	});

	it("serializes what it parses, unchanged", () => {
		const body = calendarOf([first, second]);
		const calendar = parseOwnCalendar(body);
		expect(calendar.root).not.toBeNull();
		expect(serializeOwnCalendar(calendar.root!)).toBe(body);
	});
});

describe("merging calendars by UID", () => {
	const mine = (uid: string, title: string, sequence: number, modified?: string): string => {
		const body = createEventIcs(draft({ uid, title }), VAULT);
		const withSequence = body.replace("SEQUENCE:0", `SEQUENCE:${sequence}`);
		return modified === undefined
			? withSequence
			: withSequence.replace(/LAST-MODIFIED:[^\r\n]*/, `LAST-MODIFIED:${modified}`);
	};

	it("takes the union of two disjoint calendars", () => {
		const merged = mergeOwnCalendars(calendarOf([draft({ uid: "lam-a" })]), [calendarOf([draft({ uid: "lam-b" })])]);
		expect(merged.added).toBe(1);
		expect(merged.updated).toBe(0);
		expect(merged.merged).toBe(1);
		expect(uids(merged.body)).toEqual(["lam-a", "lam-b"]);
	});

	it("keeps the copy with the higher SEQUENCE", () => {
		const base = calendarOf([draft({ uid: "lam-a", title: "Mine" })]).replace("SEQUENCE:0", "SEQUENCE:2");
		const newer = mine("lam-a", "Theirs (newer)", 3);
		const merged = mergeOwnCalendars(base, [newer]);
		expect(merged.updated).toBe(1);
		expect(parseOwnCalendar(merged.body).entries[0].draft?.title).toBe("Theirs (newer)");

		const older = mine("lam-a", "Theirs (older)", 1);
		const kept = mergeOwnCalendars(base, [older]);
		expect(kept.updated).toBe(0);
		expect(parseOwnCalendar(kept.body).entries[0].draft?.title).toBe("Mine");
	});

	it("breaks a SEQUENCE tie by LAST-MODIFIED, then by the base's own copy", () => {
		const base = mine("lam-a", "Mine", 2, "20260105T120000Z");
		const later = mine("lam-a", "Theirs (later)", 2, "20260106T120000Z");
		expect(parseOwnCalendar(mergeOwnCalendars(base, [later]).body).entries[0].draft?.title).toBe("Theirs (later)");

		const earlier = mine("lam-a", "Theirs (earlier)", 2, "20260104T120000Z");
		expect(parseOwnCalendar(mergeOwnCalendars(base, [earlier]).body).entries[0].draft?.title).toBe("Mine");

		// Identical timestamps: the main file's own copy wins, and nothing changed.
		const same = mine("lam-a", "Theirs (identical)", 2, "20260105T120000Z");
		const result = mergeOwnCalendars(base, [same]);
		expect(result.updated).toBe(0);
		expect(parseOwnCalendar(result.body).entries[0].draft?.title).toBe("Mine");
	});

	it("merges an identical copy to itself", () => {
		const body = calendarOf([draft({ uid: "lam-a" }), draft({ uid: "lam-b" })]);
		const merged = mergeOwnCalendars(body, [body]);
		expect(merged.body).toBe(body);
		expect(merged.added).toBe(0);
		expect(merged.updated).toBe(0);
		expect(merged.merged).toBe(2);
	});

	it("ignores a malformed copy entirely", () => {
		const body = calendarOf([draft({ uid: "lam-a" })]);
		const merged = mergeOwnCalendars(body, ["not an icalendar", ""]);
		expect(merged.body).toBe(body);
		expect(merged.merged).toBe(0);
	});

	it("keeps an event only one side has — a deletion cannot be read from a file", () => {
		// The conflict copy still holds an event deleted on this device: it comes back.
		const merged = mergeOwnCalendars(calendarOf([draft({ uid: "lam-a" })]), [calendarOf([draft({ uid: "lam-gone" })])]);
		expect(uids(merged.body)).toEqual(["lam-a", "lam-gone"]);
	});

	it("creates the file from a copy when there is nothing to merge into", () => {
		const merged = mergeOwnCalendars("", [calendarOf([draft({ uid: "lam-a" })])]);
		expect(uids(merged.body)).toEqual(["lam-a"]);
		expect(isLamCalendar(merged.body)).toBe(true);
	});
});

describe("conflictCopyKind", () => {
	const own = "Calendar/Lam.ics";

	it("is Syncthing's name", () => {
		expect(conflictCopyKind("Calendar/Lam.sync-conflict-20260105-101530-ABCDEFG.ics", own)).toBe("syncthing");
	});

	it("is Obsidian Sync's conflicted copy", () => {
		expect(conflictCopyKind("Calendar/Lam (conflicted copy 2026-01-05 101530).ics", own)).toBe("obsidian");
	});

	it("is a numbered duplicate", () => {
		expect(conflictCopyKind("Calendar/Lam 1.ics", own)).toBe("numbered");
		expect(conflictCopyKind("Calendar/Lam 12.ics", own)).toBe("numbered");
	});

	it("is nothing else — another calendar, another folder, a temp file", () => {
		for (const path of [
			own,
			"Calendar/Work.ics",
			"Calendar/Lam 1.md",
			"Elsewhere/Lam 1.ics",
			"Elsewhere/Lam.sync-conflict-20260105-101530-ABCDEFG.ics",
			"Calendar/Lam.ics.tmp",
			"Calendar/My Lam 1.ics",
		]) {
			expect(conflictCopyKind(path, own)).toBeNull();
		}
	});

	it("reads the own file at the vault root too", () => {
		expect(conflictCopyKind("Lam 1.ics", "Lam.ics")).toBe("numbered");
		expect(conflictCopyKind("Calendar/Lam 1.ics", "Lam.ics")).toBeNull();
	});
});

describe("migrating the old one-file-per-event folder", () => {
	const perEvent = (uid: string, title: string, sequence = 0): string =>
		createEventIcs(draft({ uid, title }), VAULT).replace("SEQUENCE:0", `SEQUENCE:${sequence}`);

	it("folds every event of the folder into the one file", () => {
		const folder = [perEvent("lam-a", "Dinner"), perEvent("lam-b", "Dentist"), perEvent("lam-c", "Call")];
		const migrated = mergeOwnCalendars("", folder);
		expect(migrated.added).toBe(3);
		expect(migrated.merged).toBe(3);
		expect(uids(migrated.body)).toEqual(["lam-a", "lam-b", "lam-c"]);
		expect(parseOwnCalendar(migrated.body).entries.map((entry) => entry.draft?.title)).toEqual([
			"Dinner",
			"Dentist",
			"Call",
		]);
	});

	it("is idempotent: merging the same folder twice is merging once", () => {
		const folder = [perEvent("lam-a", "Dinner"), perEvent("lam-b", "Dentist")];
		const once = mergeOwnCalendars("", folder).body;
		const twice = mergeOwnCalendars(once, folder);
		expect(twice.body).toBe(once);
		expect([twice.added, twice.updated]).toEqual([0, 0]);
	});

	it("keeps the file's own copy of an event the folder also holds, when it is newer", () => {
		// The own file already has `lam-a` at SEQUENCE 2; the old per-event file is 0.
		const own = calendarOf([draft({ uid: "lam-a", title: "Kept" })]).replace("SEQUENCE:0", "SEQUENCE:2");
		const migrated = mergeOwnCalendars(own, [perEvent("lam-a", "Stale"), perEvent("lam-b", "New")]);
		expect(migrated.updated).toBe(0);
		expect(migrated.added).toBe(1);
		const titles = parseOwnCalendar(migrated.body).entries.map((entry) => entry.draft?.title);
		expect(titles).toEqual(["Kept", "New"]);
	});

	it("takes the folder's copy when it is the newer one", () => {
		const own = calendarOf([draft({ uid: "lam-a", title: "Stale" })]);
		const migrated = mergeOwnCalendars(own, [perEvent("lam-a", "Edited elsewhere", 1)]);
		expect(migrated.updated).toBe(1);
		expect(parseOwnCalendar(migrated.body).entries[0].draft?.title).toBe("Edited elsewhere");
	});
});

describe("a sync-conflict copy beside the own file", () => {
	const mine = calendarOf([draft({ uid: "lam-a", title: "Dinner" })]);
	// What the other device's copy holds: one event both sides have (edited there),
	// one this side has never seen.
	const theirs = mergeOwnCalendars("", [
		createEventIcs(draft({ uid: "lam-a", title: "Dinner (moved)" }), VAULT).replace("SEQUENCE:0", "SEQUENCE:4"),
		createEventIcs(draft({ uid: "lam-z", title: "Added offline" }), VAULT),
	]).body;

	it("is recognised as a copy and merged into the one file", () => {
		expect(conflictCopyKind("Calendar/Lam (conflicted copy 2026-01-05 101530).ics", "Calendar/Lam.ics")).toBe(
			"obsidian",
		);
		const merged = mergeOwnCalendars(mine, [theirs]);
		expect(uids(merged.body)).toEqual(["lam-a", "lam-z"]);
		// The newer SEQUENCE wins the UID both sides hold…
		expect(parseOwnCalendar(merged.body).entries[0].draft?.title).toBe("Dinner (moved)");
		// …and the event only the copy had is kept, not dropped.
		expect(merged.merged).toBe(2);
	});

	it("is merged once, so the second pass changes nothing", () => {
		const once = mergeOwnCalendars(mine, [theirs]).body;
		const twice = mergeOwnCalendars(once, [theirs]);
		expect(twice.body).toBe(once);
		expect([twice.added, twice.updated]).toEqual([0, 0]);
	});
});

describe("editing an own event", () => {
	const twoEvents = upsertOwnEvent(
		createEventIcs(draft({ uid: "lam-a", title: "Dentist" }), VAULT),
		draft({ uid: "lam-z", title: "Dinner", start: "2026-01-06T18:00", end: "2026-01-06T19:00" }),
		VAULT,
	);

	it("finds each draft by UID in the one file, and never by its path", () => {
		expect(ownDraftFor(twoEvents, "lam-z")?.title).toBe("Dinner");
		expect(ownDraftFor(twoEvents, "lam-a")?.title).toBe("Dentist");
		// The path the edit form used to look the draft up by is no event's UID.
		expect(ownDraftFor(twoEvents, "Lam.ics")).toBeNull();
		expect(ownDraftFor("", "lam-a")).toBeNull();
	});

	it("is opened from its event, so the lookup is always its UID", () => {
		const event = { uid: "lam-z", calendarPath: "Lam.ics" };
		expect(ownDraftFor(twoEvents, event.uid)?.title).toBe("Dinner");
	});
});

describe("an own file that exists but cannot be read", () => {
	const garbage = "hello, this is not a calendar";
	// A body cut off mid-VEVENT: ical.js refuses it, and so must Lam.
	const truncated = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:lam-a\r\nSUMMARY:Dentist\r\n";

	it("refuses an upsert instead of replacing it with a new calendar", () => {
		for (const base of [garbage, truncated]) {
			expect(() => upsertOwnEvent(base, draft({ uid: "lam-b" }), VAULT)).toThrow(OwnFileUnreadable);
			expect(base).not.toContain("lam-b");
		}
	});

	it("refuses a delete, a note rename and a merge for the same reason", () => {
		for (const base of [garbage, truncated]) {
			expect(() => removeOwnEvent(base, "lam-a")).toThrow(OwnFileUnreadable);
			expect(() => renameNoteInOwnCalendar(base, "a.md", "b.md", VAULT)).toThrow(OwnFileUnreadable);
			expect(() => mergeOwnCalendars(base, [createEventIcs(draft({ uid: "lam-z" }), VAULT)])).toThrow(
				OwnFileUnreadable,
			);
		}
	});

	it("still creates a new calendar for a missing (empty) file", () => {
		const created = upsertOwnEvent("", draft({ uid: "lam-a" }), VAULT);
		expect(parseOwnCalendar(created).entries.map((entry) => entry.uid)).toEqual(["lam-a"]);
		expect(upsertOwnEvent("   \n", draft({ uid: "lam-b" }), VAULT)).toContain("UID:lam-b");
		expect(removeOwnEvent("", "lam-a")).toBeNull();
	});

	it("lands two queued writes one after the other", async () => {
		let body = "";
		const write = (event: OwnEventDraft): Promise<void> =>
			queueOwnWrite(async () => {
				const source = body;
				await new Promise((resolve) => setTimeout(resolve, 1));
				body = source.trim() === "" ? createEventIcs(event, VAULT) : upsertOwnEvent(source, event, VAULT);
			});
		await Promise.all([write(draft({ uid: "lam-a", title: "Dentist" })), write(draft({ uid: "lam-b", title: "Dinner" }))]);
		expect(parseOwnCalendar(body).entries.map((entry) => entry.uid).sort()).toEqual(["lam-a", "lam-b"]);
	});

	it("keeps the queue going after a refused write", async () => {
		let done = "";
		await queueOwnWrite(async () => {
			throw new OwnFileUnreadable("nope");
		}).catch(() => undefined);
		await queueOwnWrite(async () => {
			done = "second";
		});
		expect(done).toBe("second");
	});
});

/* ------------------------------------------------------------------ */
/* A time another app wrote in its own zone                            */
/* ------------------------------------------------------------------ */

/** A real Europe/Berlin definition: the DST rules matter to these cases. */
const BERLIN_ZONE = [
	"BEGIN:VTIMEZONE",
	"TZID:Europe/Berlin",
	"BEGIN:STANDARD",
	"DTSTART:19701025T030000",
	"TZOFFSETFROM:+0200",
	"TZOFFSETTO:+0100",
	"RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
	"TZNAME:CET",
	"END:STANDARD",
	"BEGIN:DAYLIGHT",
	"DTSTART:19700329T020000",
	"TZOFFSETFROM:+0100",
	"TZOFFSETTO:+0200",
	"RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
	"TZNAME:CEST",
	"END:DAYLIGHT",
	"END:VTIMEZONE",
];

/** A weekly series at 14:00 Berlin, as another app's server hands it over. */
const ZONED_SERIES = [
	"BEGIN:VCALENDAR",
	"VERSION:2.0",
	"PRODID:-//DAVx5//EN",
	...BERLIN_ZONE,
	"BEGIN:VEVENT",
	"UID:series@example.com",
	"DTSTAMP:20260101T000000Z",
	"DTSTART;TZID=Europe/Berlin:20260105T140000",
	"DTEND;TZID=Europe/Berlin:20260105T150000",
	"RRULE:FREQ=WEEKLY",
	"SUMMARY:Standup",
	"SEQUENCE:2",
	"END:VEVENT",
	"END:VCALENDAR",
].join("\r\n") + "\r\n";

/** `source`'s first VEVENT as ical.js sees it, with the file's own zone. */
function veventOf(source: string): { event: ICAL.Component; zone: ICAL.Timezone } {
	const root = new ICAL.Component(ICAL.parse(source));
	const event = root.getAllSubcomponents("vevent")[0];
	const zone = root.getTimeZoneByID("Europe/Berlin");
	return { event, zone };
}

/** A draft value one hour later than `value`, as a local wall clock. */
function anHourAfter(value: string): string {
	const parsed = new Date(`${value.length === 16 ? value : `${value}T00:00`}:00`);
	return formatLocalDateTime(new Date(parsed.getTime() + 3600_000)).slice(0, 16);
}

describe("editing an event another app wrote in a time zone", () => {
	it("leaves DTSTART and DTEND byte-for-byte when only the title changed", () => {
		const loaded = parseOwnEvent(ZONED_SERIES);
		expect(loaded).not.toBeNull();
		const renamed: OwnEventDraft = { ...(loaded as OwnEventDraft), title: "Standup (renamed)" };
		const edited = updateEventInCalendar(ZONED_SERIES, renamed, VAULT);
		expect(edited).not.toBeNull();

		const before = properties(ZONED_SERIES);
		const after = properties(edited ?? "");
		// The property line, its TZID parameter and its value all survive untouched:
		// a rewrite here is what wrote `TZID=…:…Z` and shifted the series at DST.
		expect(after["DTSTART;TZID=Europe/Berlin"]).toEqual(before["DTSTART;TZID=Europe/Berlin"]);
		expect(after["DTEND;TZID=Europe/Berlin"]).toEqual(before["DTEND;TZID=Europe/Berlin"]);
		expect(after["DTSTART;TZID=Europe/Berlin"]).toEqual(["20260105T140000"]);
		expect(after.SUMMARY).toEqual(["Standup (renamed)"]);
		expect(after.SEQUENCE).toEqual(["3"]);
	});

	it("moves a TZID event by its own wall clock, never as TZID plus Z", () => {
		const loaded = parseOwnEvent(ZONED_SERIES) as OwnEventDraft;
		const moved: OwnEventDraft = {
			...loaded,
			start: anHourAfter(loaded.start),
			end: anHourAfter(loaded.end),
		};
		const edited = updateEventInCalendar(ZONED_SERIES, moved, VAULT);
		expect(edited).not.toBeNull();
		const source = edited ?? "";

		// A valid TZID value is floating: the instant is the zone's job, not a `Z`'s.
		expect(properties(source)["DTSTART;TZID=Europe/Berlin"]).toEqual(["20260105T150000"]);
		expect(properties(source)["DTEND;TZID=Europe/Berlin"]).toEqual(["20260105T160000"]);
		expect(source).not.toMatch(/TZID=[^:\r\n]+:[^:\r\n]*Z/);

		// …and the form reads it back as the same local time it asked for.
		expect(parseOwnEvent(source)?.start).toBe(moved.start);
		expect(parseOwnEvent(source)?.end).toBe(moved.end);
	});

	it("keeps every instance of the series at that wall clock across a DST change", () => {
		const loaded = parseOwnEvent(ZONED_SERIES) as OwnEventDraft;
		const edited = updateEventInCalendar(ZONED_SERIES, { ...loaded, title: "Standup" }, VAULT);
		const { event, zone } = veventOf(edited ?? "");
		const series = new ICAL.Event(event);
		const iterator = series.iterator();

		const hours: number[] = [];
		const offsets: number[] = [];
		for (let i = 0; i < 40; i++) {
			const next = iterator.next();
			if (!next) break;
			hours.push(next.convertToZone(zone).hour);
			offsets.push(next.convertToZone(ICAL.Timezone.utcTimezone).hour);
		}
		// 40 weekly instances reach July, so both sides of the March change are in.
		expect(hours).toHaveLength(40);
		expect(new Set(hours)).toEqual(new Set([14]));
		// The instant moves with the offset; the wall clock does not.
		expect(new Set(offsets)).toEqual(new Set([13, 12]));
	});

	it("writes UTC and drops a TZID it cannot resolve", () => {
		const unknown = [
			"BEGIN:VCALENDAR",
			"VERSION:2.0",
			"PRODID:-//DAVx5//EN",
			"BEGIN:VEVENT",
			"UID:odd@example.com",
			"DTSTART;TZID=Mars/Olympus:20260105T140000",
			"DTEND;TZID=Mars/Olympus:20260105T150000",
			"SUMMARY:Odd zone",
			"END:VEVENT",
			"END:VCALENDAR",
		].join("\r\n");
		const loaded = parseOwnEvent(unknown) as OwnEventDraft;
		const edited = updateEventInCalendar(
			unknown,
			{ ...loaded, start: anHourAfter(loaded.start), end: anHourAfter(loaded.end) },
			VAULT,
		);
		const props = properties(edited ?? "");
		// A TZID and a `Z` value must never stand together, so the TZID goes.
		expect(Object.keys(props).filter((key) => key.startsWith("DTSTART"))).toEqual(["DTSTART"]);
		expect(props.DTSTART?.[0]).toMatch(/^\d{8}T\d{6}Z$/);
	});

	it("keeps a UTC event UTC and a floating one floating", () => {
		const utc = [
			"BEGIN:VCALENDAR",
			"VERSION:2.0",
			"PRODID:-//other//EN",
			"BEGIN:VEVENT",
			"UID:utc@example.com",
			"DTSTART:20260105T140000Z",
			"DTEND:20260105T150000Z",
			"SUMMARY:UTC",
			"END:VEVENT",
			"END:VCALENDAR",
		].join("\r\n");
		const utcDraft = parseOwnEvent(utc) as OwnEventDraft;
		const utcEdited = updateEventInCalendar(utc, { ...utcDraft, title: "UTC (renamed)" }, VAULT);
		// An unchanged UTC value is not rewritten at all.
		expect(properties(utcEdited ?? "").DTSTART).toEqual(["20260105T140000Z"]);

		const utcMoved = updateEventInCalendar(
			utc,
			{ ...utcDraft, start: anHourAfter(utcDraft.start), end: anHourAfter(utcDraft.end) },
			VAULT,
		);
		expect(properties(utcMoved ?? "").DTSTART).toEqual(["20260105T150000Z"]);
		expect(Object.keys(properties(utcMoved ?? ""))).not.toContain("DTSTART;TZID=");

		const floating = utc.replace("T140000Z", "T140000").replace("T150000Z", "T150000");
		const floatingDraft = parseOwnEvent(floating) as OwnEventDraft;
		const floatingMoved = updateEventInCalendar(
			floating,
			{ ...floatingDraft, start: anHourAfter(floatingDraft.start), end: anHourAfter(floatingDraft.end) },
			VAULT,
		);
		// Lam writes a floating value as UTC, and reads it back at the same hour.
		expect(parseOwnEvent(floatingMoved ?? "")?.start).toBe(anHourAfter(floatingDraft.start));
	});

	it("keeps an all-day event all-day, VALUE=DATE included", () => {
		const allDay = calendarOf([draft({ uid: "lam-a", allDay: true, start: "2026-01-08", end: "2026-01-09" })]);
		const loaded = parseOwnEvent(allDay) as OwnEventDraft;
		expect(loaded.allDay).toBe(true);

		const renamed = updateEventInCalendar(allDay, { ...loaded, title: "Off" }, VAULT);
		expect(properties(renamed ?? "")["DTSTART;VALUE=DATE"]).toEqual(["20260108"]);
		expect(properties(renamed ?? "")["DTEND;VALUE=DATE"]).toEqual(["20260110"]);

		const moved = updateEventInCalendar(allDay, { ...loaded, start: "2026-01-09", end: "2026-01-09" }, VAULT);
		expect(properties(moved ?? "")["DTSTART;VALUE=DATE"]).toEqual(["20260109"]);
		expect(properties(moved ?? "")["DTEND;VALUE=DATE"]).toEqual(["20260110"]);
		expect(parseOwnEvent(moved ?? "")).toMatchObject({ allDay: true, start: "2026-01-09", end: "2026-01-09" });
	});
});

describe("editing a zoned event from a device that is not on UTC", () => {
	// The conversion reads local time, so it is checked in a zone that is not UTC.
	beforeAll(() => {
		vi.stubEnv("TZ", "America/New_York");
	});
	afterAll(() => {
		vi.unstubAllEnvs();
	});

	it("reads and writes the same wall clock from another zone", () => {
		// 14:00 Berlin in January is 13:00 UTC, which is 08:00 in New York.
		const loaded = parseOwnEvent(ZONED_SERIES) as OwnEventDraft;
		expect(loaded.start).toBe("2026-01-05T08:00");
		expect(loaded.end).toBe("2026-01-05T09:00");

		const moved: OwnEventDraft = {
			...loaded,
			start: anHourAfter(loaded.start),
			end: anHourAfter(loaded.end),
		};
		const edited = updateEventInCalendar(ZONED_SERIES, moved, VAULT);
		// The intended instant survives a device in another zone…
		expect(properties(edited ?? "")["DTSTART;TZID=Europe/Berlin"]).toEqual(["20260105T150000"]);
		// …and so does the local time the form reads back.
		expect(parseOwnEvent(edited ?? "")?.start).toBe("2026-01-05T09:00");
	});

	it("still leaves an untouched zoned value alone", () => {
		const loaded = parseOwnEvent(ZONED_SERIES) as OwnEventDraft;
		const edited = updateEventInCalendar(ZONED_SERIES, { ...loaded, title: "Standup (renamed)" }, VAULT);
		expect(properties(edited ?? "")["DTSTART;TZID=Europe/Berlin"]).toEqual(["20260105T140000"]);
	});
});

describe("an own event's emoji", () => {
	const source = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//lam//EN
BEGIN:VEVENT
UID:other@example.com
SUMMARY:Other
DTSTART:20260105T090000Z
DTEND:20260105T100000Z
END:VEVENT
BEGIN:VEVENT
UID:${draft().uid}
SUMMARY:Dentist
DTSTART:20260105T101530Z
DTEND:20260105T111530Z
END:VEVENT
END:VCALENDAR`;

	it("is written as X-LAM-ICON on the one event, and read back into its draft", () => {
		const body = setIconInIcs(source, draft().uid, "🎂");
		expect(body).not.toBeNull();
		expect(body).toContain("X-LAM-ICON:🎂");
		// The other event is untouched.
		expect(ownDraftFor(body!, "other@example.com")?.icon).toBeUndefined();
		expect(ownDraftFor(body!, draft().uid)?.icon).toBe("🎂");
		// Its revision moved, like any other edit.
		expect(parseOwnEvent(eventIcs(body!, draft().uid) ?? "")?.icon).toBe("🎂");
	});

	it("is removed by clearing it, and an event Lam cannot find writes nothing", () => {
		const written = setIconInIcs(source, draft().uid, "🎂")!;
		const cleared = setIconInIcs(written, draft().uid, "")!;
		expect(cleared).not.toContain("X-LAM-ICON");
		expect(setIconInIcs(source, "missing@example.com", "🎂")).toBeNull();
	});

	it("is part of the draft the form edits and the file it writes", () => {
		const ics = createEventIcs({ ...draft(), icon: "🎉" }, VAULT);
		expect(ics).toContain("X-LAM-ICON:🎉");
		expect(parseOwnEvent(ics)?.icon).toBe("🎉");
		// Saving the form without one takes the property away again.
		expect(updateEventInCalendar(ics, { ...draft(), icon: "" }, VAULT)).not.toContain("X-LAM-ICON");
	});
});
