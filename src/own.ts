/**
 * Lam's OWN calendar: the events Lam writes itself.
 *
 * Lam can change exactly two things: this calendar, and — since 0.6.0 — a CalDAV
 * collection whose server grants `write` (see `caldavWrite.ts`, which reuses the
 * editor below for the fetched resources). This one is deliberately small and
 * boring: **one `.ics` file per event**, named `<uid>.ics`, in a folder of its own
 * (`<Calendar folder>/lam` by default). One file per event means two devices
 * editing two different events never collide in a sync, and the main
 * calendar-folder scan never mistakes the folder for a read-only calendar — only
 * `.ics` files *directly* in the calendar folder count as those.
 *
 * The vault is the authority. Publishing to a CalDAV collection is a one-way
 * mirror of these files (`publish.ts`), never a second copy Lam reads from.
 *
 * What a file holds is a complete `VCALENDAR` with exactly one `VEVENT`. Editing
 * MODIFIES that VEVENT in place — every property Lam does not manage (`URL`,
 * `CATEGORIES`, `VALARM`, another app's `X-` fields) is kept — and always bumps
 * `SEQUENCE`, stamps `LAST-MODIFIED` and `DTSTAMP`. Timed events are written in
 * UTC (`…Z`); all-day events as `VALUE=DATE` with an EXCLUSIVE `DTEND`.
 *
 * Linked notes ("tracking notes within events") are two properties per note: an
 * `ATTACH` holding an `obsidian://open?vault=…&file=…` URI, which other calendar
 * apps show as a clickable link, and an `X-LAM-NOTE:<vault path>`, which is what
 * Lam reads back.
 *
 * Pure: no Obsidian, no vault, no I/O — so every rule below is unit-testable.
 */

import ICAL from "ical.js";
import { addDays, formatLocalDateTime, isValidYmd, pad2, parseLocalDateTime } from "./dates";

/** The name the own calendar shows up under in the calendar list. */
export const OWN_CALENDAR_NAME = "Lam";

/** The `PRODID` Lam writes. */
export const OWN_PRODID = "-//lam//EN";

/** Subfolder of the calendar folder that holds the own events. */
export const OWN_FOLDER_NAME = "lam";

/** The property carrying a linked note's vault path — what Lam reads back. */
export const NOTE_PROPERTY = "x-lam-note";

/** One own event, in the shape the form edits and the file is written from. */
export interface OwnEventDraft {
	uid: string;
	title: string;
	/** All-day: `YYYY-MM-DD` (INCLUSIVE end, like everywhere else in Lam). */
	start: string;
	/** All-day: `YYYY-MM-DD` inclusive. Timed: local `YYYY-MM-DDTHH:mm`. */
	end: string;
	allDay: boolean;
	location: string;
	/** What the form calls "Notes"; written as `DESCRIPTION`. */
	description: string;
	/** Vault-relative paths of the notes this event links to. */
	notes: string[];
	/**
	 * True when the file carries an `RRULE` (or `RDATE`). This version cannot
	 * edit a series, so the form refuses rather than silently flattening it.
	 */
	recurring: boolean;
}

/** `<calendar folder>/lam`, normalised; `""` (vault root) stays `"lam"`. */
export function ownFolder(calendarFolder: string): string {
	return folderOr(calendarFolder, OWN_FOLDER_NAME);
}

/**
 * The parent folder the own calendar falls back to when no calendar source is a
 * FOLDER — a source list of `.ics` files alone has no "beside it" to use.
 */
export const DEFAULT_OWN_PARENT = "Calendar";

/**
 * The own folder as configured: `ownCalendarFolder` when it is set, else
 * `<first source folder>/lam` (0.6.16 — the first FOLDER among the calendar
 * sources, since that list may also hold single `.ics` files), else
 * `Calendar/lam`.
 */
export function ownFolderFrom(sources: readonly string[], ownCalendarFolder: string): string {
	const own = normalizePath(ownCalendarFolder);
	if (own !== "") return own;
	const folder = sources.map((source) => normalizePath(source)).find((source) => !source.toLowerCase().endsWith(".ics"));
	return ownFolder(folder ?? DEFAULT_OWN_PARENT);
}

/** A path with no leading/trailing slashes and no doubled ones. */
export function normalizePath(path: string): string {
	return path.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").replace(/\/{2,}/g, "/");
}

function folderOr(parent: string, name: string): string {
	const base = normalizePath(parent);
	return base === "" ? name : `${base}/${name}`;
}

/** True when `path` is an `.ics` file directly inside `folder`. */
export function isOwnEventFile(path: string, folder: string): boolean {
	if (!path.toLowerCase().endsWith(".ics")) return false;
	const dir = normalizePath(folder);
	if (dir === "") return !path.includes("/");
	const prefix = `${dir}/`;
	if (!path.startsWith(prefix)) return false;
	return !path.slice(prefix.length).includes("/");
}

/**
 * The file name for one UID. The vault and the published collection use the
 * same name, so a UID always maps to the same resource on both sides. Characters
 * a file name cannot hold are folded to `-`; a UID Lam minted needs none of that.
 */
export function ownFileName(uid: string): string {
	const safe = uid.trim().replace(/[^A-Za-z0-9@._-]+/g, "-").replace(/^-+|-+$/g, "");
	return `${safe === "" ? "event" : safe}.ics`;
}

/** The vault path of one own event. */
export function ownEventPath(folder: string, uid: string): string {
	return folderOr(folder, ownFileName(uid));
}

/** A fresh, file-name-safe UID: `lam-20260105T101530Z-abc123`. */
export function newUid(now: Date = new Date()): string {
	const stamp =
		`${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}` +
		`T${pad2(now.getUTCHours())}${pad2(now.getUTCMinutes())}${pad2(now.getUTCSeconds())}Z`;
	const random = Math.random().toString(36).slice(2, 8).padEnd(6, "0");
	return `lam-${stamp}-${random}`;
}

/** The `obsidian://` URI that opens one vault note by path. */
export function noteUri(vaultName: string, path: string): string {
	return `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(path)}`;
}

/** True when an `ATTACH` value is one of Lam's own note links. */
function isNoteUri(value: string): boolean {
	return value.startsWith("obsidian://open?");
}

/** The note paths an event links to, in file order. */
export function notesOf(component: ICAL.Component): string[] {
	const out: string[] = [];
	for (const property of component.getAllProperties(NOTE_PROPERTY)) {
		const value = String(property.getFirstValue() ?? "").trim();
		if (value !== "") out.push(value);
	}
	return out;
}

function textOf(component: ICAL.Component, name: string): string {
	const value = component.getFirstPropertyValue(name);
	return value == null ? "" : String(value);
}

function dateOf(time: ICAL.Time): string {
	return `${time.year}-${pad2(time.month)}-${pad2(time.day)}`;
}

/** Local `YYYY-MM-DDTHH:mm`, or one hour after `start` when there is no `DTEND`. */
function localEndOf(start: ICAL.Time, end: ICAL.Time | null): string {
	const from = start.toJSDate();
	const to = end ? end.toJSDate() : new Date(from.getTime() + 3600_000);
	return formatLocalDateTime(to);
}

/**
 * Read one own event file back into a draft. `null` when the body is not
 * iCalendar or holds no `VEVENT` with a start. Nothing is validated beyond that:
 * a hand-edited file must still open in the form.
 */
export function parseOwnEvent(source: string): OwnEventDraft | null {
	let component: ICAL.Component | null;
	try {
		component = masterComponent(new ICAL.Component(ICAL.parse(source)));
	} catch {
		return null;
	}
	if (!component) return null;

	const start = component.getFirstPropertyValue("dtstart") as ICAL.Time | null;
	if (!(start instanceof ICAL.Time)) return null;
	const end = component.getFirstPropertyValue("dtend") as ICAL.Time | null;

	const recurring =
		component.getFirstPropertyValue("rrule") != null || component.getFirstPropertyValue("rdate") != null;

	if (start.isDate) {
		const from = dateOf(start);
		// Files store an EXCLUSIVE all-day DTEND; Lam's drafts are inclusive.
		const to = end instanceof ICAL.Time ? addDays(dateOf(end), -1) : from;
		return {
			uid: textOf(component, "uid"),
			title: textOf(component, "summary"),
			allDay: true,
			start: from,
			end: to < from ? from : to,
			location: textOf(component, "location"),
			description: textOf(component, "description"),
			notes: notesOf(component),
			recurring,
		};
	}

	let startLocal: string;
	try {
		startLocal = formatLocalDateTime(start.toJSDate());
	} catch {
		return null;
	}
	let endLocal: string;
	try {
		endLocal = localEndOf(start, end instanceof ICAL.Time ? end : null);
	} catch {
		return null;
	}
	return {
		uid: textOf(component, "uid"),
		title: textOf(component, "summary"),
		allDay: false,
		start: startLocal,
		end: endLocal,
		location: textOf(component, "location"),
		description: textOf(component, "description"),
		notes: notesOf(component),
		recurring,
	};
}

/** A `DTSTART`/`DTEND` value for one end of a draft. */
function timeValue(value: string, allDay: boolean): ICAL.Time | null {
	if (allDay) {
		const day = value.slice(0, 10);
		return isValidYmd(day) ? ICAL.Time.fromDateString(day) : null;
	}
	const local = parseLocalDateTime(value);
	// `true` asks ical.js for a UTC value, so a timed event is written with a `Z`
	// and never depends on the reader's zone.
	return local ? ICAL.Time.fromJSDate(local, true) : null;
}

function setOrRemove(component: ICAL.Component, name: string, value: string): void {
	if (value.trim() === "") component.removeAllProperties(name);
	else component.updatePropertyWithValue(name, value);
}

/**
 * Write every property Lam manages from `draft`. Everything else on the
 * component (unknown properties, alarms, attachments that are not note links) is
 * left exactly as it was.
 */
function applyDraft(component: ICAL.Component, draft: OwnEventDraft, vaultName: string, sequence: number): void {
	component.updatePropertyWithValue("uid", draft.uid);
	component.updatePropertyWithValue("summary", draft.title.trim() === "" ? "(no title)" : draft.title);

	const start = timeValue(draft.start, draft.allDay);
	// A file's all-day `DTEND` is EXCLUSIVE; Lam's draft end is inclusive, like
	// every other all-day end in the plugin.
	const allDayEnd = draft.end.slice(0, 10) < draft.start.slice(0, 10) ? draft.start : draft.end;
	const end = timeValue(draft.allDay ? addDays(allDayEnd.slice(0, 10), 1) : draft.end, draft.allDay);
	if (start) component.updatePropertyWithValue("dtstart", start);
	if (start && end) {
		// `DTEND` and `DURATION` are mutually exclusive: a resource written by
		// another app may carry only a `DURATION`, and setting both is invalid.
		component.removeAllProperties("duration");
		component.updatePropertyWithValue("dtend", end);
	} else if (start) component.removeAllProperties("dtend");

	setOrRemove(component, "location", draft.location);
	setOrRemove(component, "description", draft.description);

	// Note links are Lam's own: drop the X- properties and only the ATTACHes that
	// are obsidian:// links, so another app's attachment survives an edit.
	component.removeAllProperties(NOTE_PROPERTY);
	for (const property of component.getAllProperties("attach")) {
		if (isNoteUri(String(property.getFirstValue() ?? ""))) component.removeProperty(property);
	}
	for (const note of draft.notes) {
		if (note.trim() === "") continue;
		component.addPropertyWithValue(NOTE_PROPERTY, note);
		component.addPropertyWithValue("attach", noteUri(vaultName, note));
	}

	const now = ICAL.Time.fromJSDate(new Date(), true);
	component.updatePropertyWithValue("dtstamp", now);
	component.updatePropertyWithValue("last-modified", now);
	component.updatePropertyWithValue("sequence", sequence);
}

function newCalendar(): ICAL.Component {
	const root = new ICAL.Component(["vcalendar", [], []]);
	root.updatePropertyWithValue("prodid", OWN_PRODID);
	root.updatePropertyWithValue("version", "2.0");
	return root;
}

/** A complete `VCALENDAR` holding one new `VEVENT`. */
export function createEventIcs(draft: OwnEventDraft, vaultName: string): string {
	const root = newCalendar();
	const vevent = new ICAL.Component("vevent");
	applyDraft(vevent, draft, vaultName, 0);
	root.addSubcomponent(vevent);
	return root.toString();
}

/**
 * The VEVENT the managed fields live on: a series' master (the one VEVENT with no
 * `RECURRENCE-ID`), else the first one. A server resource that holds a whole
 * series must have its master edited, never one of its overrides.
 */
function masterComponent(root: ICAL.Component): ICAL.Component | null {
	let components: ICAL.Component[] = [];
	try {
		components = root.getAllSubcomponents("vevent") ?? [];
	} catch {
		return null;
	}
	if (components.length === 0) return null;
	return components.find((component) => component.getFirstPropertyValue("recurrence-id") == null) ?? components[0];
}

/**
 * The edited body of an existing calendar: the master `VEVENT` is modified in
 * place, so every property and subcomponent Lam does not manage survives —
 * `VTIMEZONE`, `VALARM`, `RRULE`, another app's `X-` fields — and `SEQUENCE` is
 * bumped. `null` when the body is not iCalendar or holds no `VEVENT`.
 *
 * This is what both an own event file and a fetched CalDAV resource are edited
 * through: the only difference between them is where the bytes come from.
 */
export function updateEventInCalendar(
	existing: string,
	draft: OwnEventDraft,
	vaultName: string,
): string | null {
	let root: ICAL.Component;
	try {
		root = new ICAL.Component(ICAL.parse(existing));
	} catch {
		return null;
	}
	const vevent = masterComponent(root);
	if (!vevent) return null;

	if (!root.getFirstPropertyValue("prodid")) root.updatePropertyWithValue("prodid", OWN_PRODID);
	if (!root.getFirstPropertyValue("version")) root.updatePropertyWithValue("version", "2.0");

	const previous = Number(vevent.getFirstPropertyValue("sequence") ?? 0);
	const sequence = (Number.isFinite(previous) && previous >= 0 ? previous : 0) + 1;
	applyDraft(vevent, draft, vaultName, sequence);
	return root.toString();
}

/**
 * The edited body of an existing own event file. A body with no usable `VEVENT`
 * is replaced by a fresh calendar rather than half-edited.
 */
export function updateEventIcs(existing: string, draft: OwnEventDraft, vaultName: string): string {
	return updateEventInCalendar(existing, draft, vaultName) ?? createEventIcs(draft, vaultName);
}

/** `from` under `oldPath` becomes the matching path under `newPath`; else `null`. */
function movedNote(note: string, oldPath: string, newPath: string): string | null {
	if (note === oldPath) return newPath;
	if (note.startsWith(`${oldPath}/`)) return `${newPath}${note.slice(oldPath.length)}`;
	return null;
}

/**
 * Rewrite a note link after the note (or a folder holding it) was renamed or
 * moved, so the event keeps pointing at it. Returns the new body, or `null` when
 * this event links to nothing that moved.
 */
export function renameNoteInIcs(
	source: string,
	oldPath: string,
	newPath: string,
	vaultName: string,
): string | null {
	let root: ICAL.Component;
	let vevent: ICAL.Component | null;
	try {
		root = new ICAL.Component(ICAL.parse(source));
		vevent = root.getFirstSubcomponent("vevent");
	} catch {
		return null;
	}
	if (!vevent) return null;

	let changed = false;
	for (const property of vevent.getAllProperties(NOTE_PROPERTY)) {
		const note = String(property.getFirstValue() ?? "");
		const next = movedNote(note, oldPath, newPath);
		if (next === null) continue;
		property.setValue(next);
		changed = true;
	}
	if (!changed) return null;

	// The ATTACH URIs carry the same path, so they move with it.
	for (const property of vevent.getAllProperties("attach")) {
		const value = String(property.getFirstValue() ?? "");
		if (!isNoteUri(value)) continue;
		const path = decodeNotePath(value);
		if (path === null) continue;
		const next = movedNote(path, oldPath, newPath);
		if (next !== null) property.setValue(noteUri(vaultName, next));
	}

	// The body changed, so bump the revision like any other edit: another app
	// reading the file sees a new SEQUENCE and a fresh timestamp.
	const previous = Number(vevent.getFirstPropertyValue("sequence") ?? 0);
	vevent.updatePropertyWithValue("sequence", (Number.isFinite(previous) && previous >= 0 ? previous : 0) + 1);
	vevent.updatePropertyWithValue("dtstamp", ICAL.Time.fromJSDate(new Date(), true));
	return root.toString();
}

/** The `file=` parameter of an `obsidian://open` URI, decoded; `null` otherwise. */
function decodeNotePath(uri: string): string | null {
	const match = /[?&]file=([^&]*)/.exec(uri);
	if (!match) return null;
	try {
		return decodeURIComponent(match[1].replace(/\+/g, " "));
	} catch {
		return match[1];
	}
}

/**
 * A short, stable fingerprint of one event file, used to decide whether a
 * publish has anything to send. Not a security hash — just cheap change
 * detection over a body that is ours.
 */
export function contentHash(source: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < source.length; i++) {
		hash ^= source.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return `${hash.toString(16).padStart(8, "0")}-${source.length.toString(16)}`;
}
