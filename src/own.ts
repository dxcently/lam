/**
 * Lam's OWN calendar: the events Lam writes itself.
 *
 * Lam can change exactly two things: this calendar, and — since 0.6.0 — a CalDAV
 * collection whose server grants `write` (see `caldavWrite.ts`, which reuses the
 * editor below for the fetched resources). Since **0.6.17** this one is ONE
 * ordinary calendar file — `Lam.ics` in the vault root by default, anywhere the
 * user points it — holding every event Lam wrote as a normal `VCALENDAR` of
 * `VEVENT`s (and the `VTIMEZONE`s they need). It reads like any other calendar
 * file, opens like one, and can be handed to another app or a sync folder as it
 * is. Until 0.6.16 it was a FOLDER of one `.ics` file per event; `mergeOwnCalendars`
 * and the plugin's migration turn that layout into this one, losslessly.
 *
 * The vault is the authority. Publishing to a CalDAV collection is a one-way
 * mirror of these events (`publish.ts`) — one resource per UID, split out of the
 * one file by `eventIcs` — never a second copy Lam reads from.
 *
 * Editing MODIFIES the event's own `VEVENT` in place — every property Lam does not
 * manage (`URL`, `CATEGORIES`, `VALARM`, another app's `X-` fields) is kept — and
 * always bumps `SEQUENCE`, stamps `LAST-MODIFIED` and `DTSTAMP`. Timed events are
 * written in UTC (`…Z`); all-day events as `VALUE=DATE` with an EXCLUSIVE `DTEND`.
 * The file is written one way and one way only — `serializeOwnCalendar` sorts the
 * `VEVENT`s by UID and uses CRLF — so two devices' copies differ only where their
 * events do, which is what makes a diff (and a merge) readable.
 *
 * Linked notes ("tracking notes within events") are two properties per note: an
 * `ATTACH` holding an `obsidian://open?vault=…&file=…` URI, which other calendar
 * apps show as a clickable link, and an `X-LAM-NOTE:<vault path>`, which is what
 * Lam reads back.
 *
 * ONE FILE is the price of this: two devices that edit the same calendar offline
 * produce two files, and a sync tool keeps both (Syncthing, Obsidian Sync). So
 * `conflictCopyKind` recognises such a copy and `mergeOwnCalendars` folds it back
 * in, by UID, keeping the newer copy of an event that both sides changed. A
 * deletion cannot be inferred from a file, so an event only one side has is KEPT:
 * a deleted event may come back once, and is deleted again.
 *
 * Pure: no Obsidian, no vault, no I/O — so every rule below is unit-testable.
 */

import ICAL from "ical.js";
import { addDays, formatLocalDateTime, isValidYmd, pad2, parseLocalDateTime } from "./dates";

/** The name the own calendar shows up under in the calendar list. */
export const OWN_CALENDAR_NAME = "Lam";

/** The `PRODID` Lam writes. */
export const OWN_PRODID = "-//lam//EN";

/** The default own calendar file: `Lam.ics`, in the vault root. */
export const OWN_FILE_NAME = "Lam.ics";

/**
 * The subfolder of the calendar folder the PRE-0.6.17 layout used, one file per
 * event. Kept for `ownFolderFrom`, which the migration reads to find them.
 */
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

/**
 * The own calendar FILE as configured: `ownCalendarFile` when it is set, else
 * `Lam.ics` in the vault root. Normalised, so a leading `/` or a doubled one
 * cannot make two spellings of one file.
 */
export function ownFilePath(ownCalendarFile: string): string {
	const path = normalizePath(ownCalendarFile);
	return path === "" ? OWN_FILE_NAME : path;
}

/** True when `path` IS the own calendar's one file. */
export function isOwnFile(path: string, ownCalendarFile: string): boolean {
	return normalizePath(path) === ownFilePath(ownCalendarFile);
}

/** The folder a vault path lives in; `""` for the vault root. */
export function folderOf(path: string): string {
	const at = path.lastIndexOf("/");
	return at < 0 ? "" : path.slice(0, at);
}

/** The file name of a vault path, without its folders. */
export function fileNameOf(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

/**
 * `<calendar folder>/lam` — the PRE-0.6.17 own-calendar folder, normalised;
 * `""` (vault root) stays `"lam"`. Nothing writes here any more: this is what
 * `ownFolderFrom` hands the 0.6.17 migration.
 */
export function ownFolder(calendarFolder: string): string {
	return folderOr(calendarFolder, OWN_FOLDER_NAME);
}

/**
 * The parent folder the own calendar falls back to when no calendar source is a
 * FOLDER — a source list of `.ics` files alone has no "beside it" to use.
 */
export const DEFAULT_OWN_PARENT = "Calendar";

/**
 * The OLD (pre-0.6.17) own folder: the stored `ownCalendarFolder` when it is set,
 * else `<first source folder>/lam` (0.6.16 — the first FOLDER among the calendar
 * sources, since that list may also hold single `.ics` files), else
 * `Calendar/lam`. Only the migration reads it now, to find the per-event files
 * and merge them into the one own file.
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

/**
 * The file name for one UID. The vault and the published collection use the
 * same name, so a UID always maps to the same resource on both sides. Characters
 * a file name cannot hold are folded to `-`; a UID Lam minted needs none of that.
 */
export function ownFileName(uid: string): string {
	const safe = uid.trim().replace(/[^A-Za-z0-9@._-]+/g, "-").replace(/^-+|-+$/g, "");
	return `${safe === "" ? "event" : safe}.ics`;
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
 * Read one `VEVENT` back into a draft. `null` when it has no usable `DTSTART`.
 * Nothing is validated beyond that: a hand-edited file must still open in the
 * form.
 */
export function draftOf(component: ICAL.Component): OwnEventDraft | null {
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

/**
 * Read ONE event out of an iCalendar body — its master `VEVENT` — into a draft.
 * `null` when the body is not iCalendar or holds no `VEVENT` with a start. This is
 * what a server resource (one event per resource) is read with; a whole own
 * calendar file is read with `parseOwnCalendar`.
 */
export function parseOwnEvent(source: string): OwnEventDraft | null {
	let component: ICAL.Component | null;
	try {
		component = masterComponent(new ICAL.Component(ICAL.parse(source)));
	} catch {
		return null;
	}
	return component ? draftOf(component) : null;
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
 * This is what a fetched CalDAV resource is edited through — and what
 * `upsertOwnEvent` uses for the one own file: the only difference between the two
 * is where the bytes come from.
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

/** `from` under `oldPath` becomes the matching path under `newPath`; else `null`. */
function movedNote(note: string, oldPath: string, newPath: string): string | null {
	if (note === oldPath) return newPath;
	if (note.startsWith(`${oldPath}/`)) return `${newPath}${note.slice(oldPath.length)}`;
	return null;
}

/**
 * Rewrite one `VEVENT`'s note links after the note (or a folder holding it) was
 * renamed or moved, and bump its revision. `true` when something moved — the one
 * part both a single-resource body and a whole own calendar file share.
 */
function renameNotesInComponent(
	vevent: ICAL.Component,
	oldPath: string,
	newPath: string,
	vaultName: string,
): boolean {
	let changed = false;
	for (const property of vevent.getAllProperties(NOTE_PROPERTY)) {
		const note = String(property.getFirstValue() ?? "");
		const next = movedNote(note, oldPath, newPath);
		if (next === null) continue;
		property.setValue(next);
		changed = true;
	}
	if (!changed) return false;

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
	return true;
}

/**
 * Rewrite ONE event's note links in a body that holds it — a fetched CalDAV
 * resource. Returns the new body, or `null` when this event links to nothing that
 * moved. A whole own calendar file goes through `renameNoteInOwnCalendar`, which
 * does the same for every `VEVENT` in it.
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
	if (!renameNotesInComponent(vevent, oldPath, newPath, vaultName)) return null;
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

/* ------------------------------------------------------------------ */
/* The own calendar as ONE file                                        */
/* ------------------------------------------------------------------ */

/** One `VEVENT` of the own calendar file, with what a merge ranks it by. */
export interface OwnEventEntry {
	/** The `VEVENT`'s `UID` — the event's identity, and its key in the file. */
	uid: string;
	/** What the form edits; `null` when the `VEVENT` has no usable `DTSTART`. */
	draft: OwnEventDraft | null;
	/** Its `SEQUENCE` (0 when it carries none) — the first thing a merge ranks. */
	sequence: number;
	/** Its `LAST-MODIFIED` in ms since the epoch (0 when it carries none). */
	modified: number;
}

/** A whole own calendar file, parsed: every `VEVENT` in it, in file order. */
export interface OwnCalendar {
	/** The parsed root; `null` when the body is not iCalendar at all. */
	root: ICAL.Component | null;
	entries: OwnEventEntry[];
	/**
	 * True when the body says `PRODID:-//lam//EN`. A migration only ever takes
	 * events out of a file Lam wrote, and a `<name> 1.ics` copy has to prove it is
	 * one before it is merged.
	 */
	lam: boolean;
}

/** The number on a `SEQUENCE` property; 0 when it is missing or unusable. */
function sequenceOf(component: ICAL.Component): number {
	const value = Number(component.getFirstPropertyValue("sequence") ?? 0);
	return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

/** `LAST-MODIFIED` in ms since the epoch; 0 when it is missing or unusable. */
function modifiedOf(component: ICAL.Component): number {
	const value = component.getFirstPropertyValue("last-modified");
	if (!(value instanceof ICAL.Time)) return 0;
	try {
		return value.toJSDate().getTime();
	} catch {
		return 0;
	}
}

/** True when a parsed root says it is Lam's. */
function isLamRoot(root: ICAL.Component): boolean {
	const prodid = String(root.getFirstPropertyValue("prodid") ?? "").trim();
	return prodid.toUpperCase() === OWN_PRODID.toUpperCase();
}

/** Parse a body once; `null` when it is not iCalendar. */
function parseRoot(source: string): ICAL.Component | null {
	if (source.trim() === "") return null;
	try {
		return new ICAL.Component(ICAL.parse(source));
	} catch {
		return null;
	}
}

/**
 * Read a whole own calendar file. Never throws: a body that will not parse comes
 * back as an empty calendar with `root: null`, which every caller treats as "not
 * mine to touch" rather than as an error to report.
 */
export function parseOwnCalendar(source: string): OwnCalendar {
	const root = parseRoot(source);
	if (root === null) return { root: null, entries: [], lam: false };
	const events = root.getAllSubcomponents("vevent") ?? [];
	const entries = events.map((component): OwnEventEntry => ({
		uid: textOf(component, "uid"),
		draft: draftOf(component),
		sequence: sequenceOf(component),
		modified: modifiedOf(component),
	}));
	return { root, entries, lam: isLamRoot(root) };
}

/** True when a body is a calendar Lam wrote (`PRODID:-//lam//EN`). */
export function isLamCalendar(source: string): boolean {
	return parseOwnCalendar(source).lam;
}

/**
 * `\n` → `\r\n` with no doubled `\r`. ical.js writes CRLF already, but a body
 * another app rewrote may not, and Lam's own file is only ever written one way.
 */
export function toCrlf(source: string): string {
	return source.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
}

/**
 * The own file as it is written: `PRODID`/`VERSION` present, every `VEVENT` in
 * `UID` order, and CRLF line endings. Stable ordering is the point — two devices
 * that add different events produce files that differ only by those events, so a
 * diff reads and a merge (even a text one) behaves.
 */
export function serializeOwnCalendar(root: ICAL.Component): string {
	if (!root.getFirstPropertyValue("prodid")) root.updatePropertyWithValue("prodid", OWN_PRODID);
	if (!root.getFirstPropertyValue("version")) root.updatePropertyWithValue("version", "2.0");
	const events = [...(root.getAllSubcomponents("vevent") ?? [])];
	events.sort((a, b) => {
		const left = textOf(a, "uid");
		const right = textOf(b, "uid");
		if (left === right) return 0;
		return left < right ? -1 : 1;
	});
	// `addSubcomponent` detaches a component from its parent first, so re-adding
	// them in this order is the reorder — and the VTIMEZONEs stay where they were.
	for (const component of events) root.addSubcomponent(component);
	return toCrlf(root.toString());
}

/** The `VEVENT`s in a root whose `UID` is `uid`. */
function eventsWithUid(root: ICAL.Component, uid: string): ICAL.Component[] {
	return (root.getAllSubcomponents("vevent") ?? []).filter((component) => textOf(component, "uid") === uid);
}

/**
 * The own file with one draft written into it: the `VEVENT` carrying the draft's
 * `UID` is MODIFIED in place (every property and subcomponent Lam does not manage
 * survives, `SEQUENCE` is bumped), or — when the file has no such event — a new
 * `VEVENT` is added and the file created. A body that will not parse is replaced
 * by a fresh calendar rather than half-edited, exactly as `updateEventInCalendar`
 * does for a fetched resource.
 */
export function upsertOwnEvent(source: string, draft: OwnEventDraft, vaultName: string): string {
	const root = parseRoot(source) ?? newCalendar();
	if (!root.getFirstPropertyValue("prodid")) root.updatePropertyWithValue("prodid", OWN_PRODID);
	if (!root.getFirstPropertyValue("version")) root.updatePropertyWithValue("version", "2.0");

	const existing = eventsWithUid(root, draft.uid)[0];
	if (existing) {
		applyDraft(existing, draft, vaultName, sequenceOf(existing) + 1);
	} else {
		const vevent = new ICAL.Component("vevent");
		applyDraft(vevent, draft, vaultName, 0);
		root.addSubcomponent(vevent);
	}
	return serializeOwnCalendar(root);
}

/**
 * The own file without the event carrying `uid` — every `VEVENT` with that UID
 * goes, so a series cannot leave half of itself behind. `null` when the file is
 * unreadable or holds no such event, which the caller reports rather than
 * rewriting the file for nothing.
 *
 * The file itself is kept: it is a calendar, and an empty one is still a calendar.
 */
export function removeOwnEvent(source: string, uid: string): string | null {
	const root = parseRoot(source);
	if (!root) return null;
	const events = eventsWithUid(root, uid);
	if (events.length === 0) return null;
	for (const component of events) root.removeSubcomponent(component);
	return serializeOwnCalendar(root);
}

/**
 * The own file rewritten after a note (or a folder holding notes) moved, so every
 * event that links to it keeps pointing at it — the whole-file half of
 * `renameNoteInIcs`. `null` when nothing in it linked to the old path.
 */
export function renameNoteInOwnCalendar(
	source: string,
	oldPath: string,
	newPath: string,
	vaultName: string,
): string | null {
	const root = parseRoot(source);
	if (!root) return null;
	let changed = false;
	for (const component of root.getAllSubcomponents("vevent") ?? []) {
		if (renameNotesInComponent(component, oldPath, newPath, vaultName)) changed = true;
	}
	return changed ? serializeOwnCalendar(root) : null;
}

/**
 * One event of the own file as a calendar of its OWN: what is published, one
 * resource per UID. Everything Lam does not manage comes with it (unknown
 * properties, `VALARM`, `RRULE`), and so do the `VTIMEZONE`s its dates refer to —
 * a resource another app reads has to stand on its own.
 *
 * `null` when the file has no such event. Re-parses the body, so a caller that
 * splits many events out of one file parses it once per event: publishing is a
 * debounced, one-at-a-time job over a personal calendar, not a hot path.
 */
export function eventIcs(source: string, uid: string): string | null {
	const root = parseRoot(source);
	if (!root) return null;
	const events = eventsWithUid(root, uid);
	if (events.length === 0) return null;

	const out = newCalendar();
	for (const zone of timezonesFor(root, events)) out.addSubcomponent(zone);
	for (const event of events) out.addSubcomponent(event);
	return out.toString();
}

/**
 * The `VTIMEZONE` components `components` refer to, by `TZID` — and, when one of
 * their properties carries a `TZID` no zone in `root` defines, nothing: a missing
 * definition is not Lam's to invent.
 */
function timezonesFor(root: ICAL.Component, components: readonly ICAL.Component[]): ICAL.Component[] {
	const wanted = new Set<string>();
	for (const component of components) {
		for (const property of component.getAllProperties()) {
			const tzid = property.getParameter("tzid");
			if (tzid) wanted.add(String(tzid));
		}
	}
	if (wanted.size === 0) return [];
	const out: ICAL.Component[] = [];
	for (const zone of root.getAllSubcomponents("vtimezone") ?? []) {
		const tzid = textOf(zone, "tzid");
		if (tzid !== "" && wanted.has(tzid)) out.push(zone);
	}
	return out;
}

/* ------------------------------------------------------------------ */
/* Merging: the old per-event folder, and a sync conflict              */
/* ------------------------------------------------------------------ */

/** What a merge produced. */
export interface OwnMerge {
	/** The merged body: serialized (UID order, CRLF). */
	body: string;
	/** `VEVENT`s only the merged side had. */
	added: number;
	/** `VEVENT`s replaced by a newer copy from the merged side. */
	updated: number;
	/** Every `VEVENT` the merged side carried — what a notice counts. */
	merged: number;
}

/**
 * Fold one or more other calendars into `base` BY UID — the one rule behind both
 * the 0.6.17 migration (the old per-event folder) and the sync-conflict merge
 * (a `Lam.sync-conflict-….ics` or `Lam (conflicted copy …).ics` beside the file):
 *
 *  - the union of events, and of the `VTIMEZONE`s they need;
 *  - for a UID both sides hold, the one with the higher `SEQUENCE`, then the newer
 *    `LAST-MODIFIED`, then `base`'s — a tie is not a change;
 *  - a body that will not parse is IGNORED (`merged: 0`), never written back;
 *  - a deletion cannot be inferred from a file, so an event only one side has is
 *    KEPT: a deleted event may come back once, and is deleted again.
 *
 * The result is always serialized through `serializeOwnCalendar`, so merging twice
 * is merging once.
 */
export function mergeOwnCalendars(base: string, incoming: readonly string[]): OwnMerge {
	const root = parseRoot(base) ?? newCalendar();
	let added = 0;
	let updated = 0;
	let merged = 0;

	for (const source of incoming) {
		const other = parseRoot(source);
		if (!other) continue;

		for (const zone of other.getAllSubcomponents("vtimezone") ?? []) {
			const tzid = textOf(zone, "tzid");
			const known = (root.getAllSubcomponents("vtimezone") ?? []).some(
				(candidate) => textOf(candidate, "tzid") === tzid,
			);
			if (!known) root.addSubcomponent(zone);
		}

		for (const event of other.getAllSubcomponents("vevent") ?? []) {
			merged++;
			const uid = textOf(event, "uid");
			const mine = eventsWithUid(root, uid)[0];
			if (!mine) {
				root.addSubcomponent(event);
				added++;
				continue;
			}
			if (newerEvent(event, mine)) {
				root.removeSubcomponent(mine);
				root.addSubcomponent(event);
				updated++;
			}
		}
	}

	return { body: serializeOwnCalendar(root), added, updated, merged };
}

/** True when `candidate` is a later revision of `current` — SEQUENCE, then date. */
function newerEvent(candidate: ICAL.Component, current: ICAL.Component): boolean {
	const a = sequenceOf(candidate);
	const b = sequenceOf(current);
	if (a !== b) return a > b;
	return modifiedOf(candidate) > modifiedOf(current);
}

/** How a file next to the own one can look like a sync-conflict copy of it. */
export type ConflictCopyKind = "syncthing" | "obsidian" | "numbered";

/** A literal string as a regular expression. */
function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * What kind of sync-conflict copy of `ownPath` is `path` — `null` when it is not
 * one. The three shapes a sync tool leaves beside the file:
 *
 *  - `syncthing` — `Lam.sync-conflict-20260105-101530-ABCDEFG.ics`;
 *  - `obsidian`  — `Lam (conflicted copy 2026-01-05 101530).ics`, and the other
 *                  "conflicted copy" spellings Obsidian Sync and friends write;
 *  - `numbered`  — `Lam 1.ics`, which is ONLY a guess: a file-copy sync tool and a
 *                  user duplicating a file both write it, so the caller has to
 *                  check its `PRODID` and its UIDs before merging it.
 *
 * Only a file in the OWN file's folder counts: a same-named file elsewhere in the
 * vault is another calendar.
 */
export function conflictCopyKind(path: string, ownPath: string): ConflictCopyKind | null {
	const own = normalizePath(ownPath);
	const candidate = normalizePath(path);
	if (candidate === own) return null;
	if (folderOf(candidate) !== folderOf(own)) return null;
	const name = fileNameOf(candidate);
	if (!name.toLowerCase().endsWith(".ics")) return null;
	const stem = escapeRegExp(fileNameOf(own).replace(/\.ics$/i, ""));
	if (new RegExp(`^${stem}\\.sync-conflict-\\d{8}-\\d{6}-.+\\.ics$`, "i").test(name)) return "syncthing";
	if (new RegExp(`^${stem} \\(conflicted copy.*\\.ics$`, "i").test(name)) return "obsidian";
	if (new RegExp(`^${stem} \\d+\\.ics$`, "i").test(name)) return "numbered";
	return null;
}
