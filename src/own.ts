/** Lam's own calendar file: parse, upsert, remove, rename and fingerprint events. */

import ICAL from "ical.js";
import { addDays, formatLocalDateTime, isValidYmd, pad2, parseLocalDateTime } from "./dates";
import { readIcon } from "./icon";

/** The name the own calendar shows up under in the calendar list. */
export const OWN_CALENDAR_NAME = "Lam";

/** The `PRODID` Lam writes. */
export const OWN_PRODID = "-//lam//EN";

/** The default own calendar file: `Lam.ics`, in the vault root. */
export const OWN_FILE_NAME = "Lam.ics";

const OWN_FOLDER_NAME = "lam";

/** The property carrying a linked note's vault path — what Lam reads back. */
const NOTE_PROPERTY = "x-lam-note";

/** The property carrying an event's emoji: on the master, so every occurrence has it. */
const ICON_PROPERTY = "x-lam-icon";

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
	recurring: boolean;
	/** A single emoji, written as `X-LAM-ICON`; empty or absent means none. */
	icon?: string;
}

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
function fileNameOf(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

export function ownFolder(calendarFolder: string): string {
	return folderOr(calendarFolder, OWN_FOLDER_NAME);
}

const DEFAULT_OWN_PARENT = "Calendar";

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

/** True when a value holds a control character — a line break, a NUL, an ESC.
 *  Such a value would end a property's line and start another one. */
export function hasControlCharacters(value: string): boolean {
	return /[\u0000-\u001f\u007f]/.test(value);
}

/** True when an `ATTACH` value is one of Lam's own note links. */
function isNoteUri(value: string): boolean {
	return value.startsWith("obsidian://open?");
}

/** The note paths an event links to, in file order. */
function notesOf(component: ICAL.Component): string[] {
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

function draftOf(component: ICAL.Component): OwnEventDraft | null {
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
			icon: readIcon(textOf(component, ICON_PROPERTY)),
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
		icon: readIcon(textOf(component, ICON_PROPERTY)),
	};
}

export function parseOwnEvent(source: string): OwnEventDraft | null {
	let component: ICAL.Component | null;
	try {
		component = masterComponent(new ICAL.Component(ICAL.parse(source)));
	} catch {
		return null;
	}
	return component ? draftOf(component) : null;
}

/** A `DTSTART`/`DTEND` value for one end of a draft, as a date or a UTC time. */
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

/** A `TZID` parameter's value on a property; "" when it carries none. */
function tzidOf(component: ICAL.Component, name: string): string {
	const value = component.getFirstProperty(name)?.getParameter("tzid");
	return value == null ? "" : String(value);
}

/** The `VTIMEZONE` a TZID names, from the file's own definition; `null` if absent. */
function zoneOf(component: ICAL.Component, tzid: string): ICAL.Timezone | null {
	try {
		return component.getTimeZoneByID(tzid) ?? null;
	} catch {
		return null;
	}
}

/** A time as a zone's own wall clock, still floating (no `Z`), plus the TZID to write.
 *  An unresolvable TZID falls back to UTC with no TZID: the two never mix. */
function zonedValue(
	component: ICAL.Component,
	value: string,
	tzid: string,
): { time: ICAL.Time; tzid: string } | null {
	const utc = timeValue(value, false);
	if (!utc) return null;
	if (tzid === "") return { time: utc, tzid: "" };
	const zone = zoneOf(component, tzid);
	return zone ? { time: utc.convertToZone(zone), tzid } : { time: utc, tzid: "" };
}

/** Write one date-time property, keeping its other parameters and its TZID policy. */
function writeTimeProperty(component: ICAL.Component, name: string, time: ICAL.Time, tzid: string): void {
	const property = component.getFirstProperty(name) ?? component.addPropertyWithValue(name, time);
	property.setValue(time);
	if (time.isDate || tzid === "") property.removeParameter("tzid");
	else property.setParameter("tzid", tzid);
}

/** The times a draft holds, as they compare: unchanged means untouched. */
function timeKey(allDay: boolean, start: string, end: string): string {
	if (!allDay) return `T:${start.slice(0, 16)}:${end.slice(0, 16)}`;
	const from = start.slice(0, 10);
	const to = end.slice(0, 10) < from ? from : end.slice(0, 10);
	return `D:${from}:${to}`;
}

/** `DTSTART`/`DTEND`: left exactly as loaded when the form did not move them. */
function applyTimes(component: ICAL.Component, draft: OwnEventDraft): void {
	const loaded = draftOf(component);
	// A title-only edit must not touch the times: rewriting them is what turned a
	// TZID value into an invalid `Z` one and shifted a series across a DST change.
	if (
		loaded !== null &&
		loaded.allDay === draft.allDay &&
		timeKey(loaded.allDay, loaded.start, loaded.end) === timeKey(draft.allDay, draft.start, draft.end)
	) {
		return;
	}

	if (draft.allDay) {
		const from = draft.start.slice(0, 10);
		const to = draft.end.slice(0, 10) < from ? from : draft.end.slice(0, 10);
		// A file's all-day `DTEND` is EXCLUSIVE; Lam's draft end is inclusive.
		const start = timeValue(from, true);
		const end = timeValue(addDays(to, 1), true);
		if (start) writeTimeProperty(component, "dtstart", start, "");
		if (start && end) {
			component.removeAllProperties("duration");
			writeTimeProperty(component, "dtend", end, "");
		} else if (start) component.removeAllProperties("dtend");
		return;
	}

	// A new `DTEND` has no TZID of its own: it follows `DTSTART`'s, so start and
	// end stay in one zone rather than half of the event being UTC.
	const endTzid = component.getFirstProperty("dtend") ? tzidOf(component, "dtend") : tzidOf(component, "dtstart");
	const start = zonedValue(component, draft.start, tzidOf(component, "dtstart"));
	if (!start) return;
	writeTimeProperty(component, "dtstart", start.time, start.tzid);

	const end = zonedValue(component, draft.end, endTzid);
	if (!end) {
		component.removeAllProperties("dtend");
		return;
	}
	// `DTEND` and `DURATION` are mutually exclusive: a resource written by another
	// app may carry only a `DURATION`, and setting both is invalid.
	component.removeAllProperties("duration");
	writeTimeProperty(component, "dtend", end.time, end.tzid);
}

function setOrRemove(component: ICAL.Component, name: string, value: string): void {
	if (value.trim() === "") component.removeAllProperties(name);
	else component.updatePropertyWithValue(name, value);
}

function applyDraft(component: ICAL.Component, draft: OwnEventDraft, vaultName: string, sequence: number): void {
	component.updatePropertyWithValue("uid", draft.uid);
	component.updatePropertyWithValue("summary", draft.title.trim() === "" ? "(no title)" : draft.title);

	applyTimes(component, draft);

	setOrRemove(component, "location", draft.location);
	setOrRemove(component, "description", draft.description);
	setOrRemove(component, ICON_PROPERTY, readIcon(draft.icon ?? "") ?? "");

	// Note links are Lam's own: drop the X- properties and only the ATTACHes that
	// are obsidian:// links, so another app's attachment survives an edit.
	component.removeAllProperties(NOTE_PROPERTY);
	for (const property of component.getAllProperties("attach")) {
		if (isNoteUri(String(property.getFirstValue() ?? ""))) component.removeProperty(property);
	}
	for (const note of draft.notes) {
		// A note path is written as a property VALUE: a line break in it would inject
		// properties of its own, so a value Lam cannot keep on one line is dropped.
		if (note.trim() === "" || hasControlCharacters(note)) continue;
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

/** One event's emoji, set or cleared on the master `VEVENT` of a calendar body —
 *  the property every occurrence of the UID reads. `null` when the UID is not there. */
export function setIconInIcs(source: string, uid: string, icon: string): string | null {
	let root: ICAL.Component;
	try {
		root = new ICAL.Component(ICAL.parse(source));
	} catch {
		return null;
	}
	const events = root.getAllSubcomponents("vevent") ?? [];
	const master = events.find(
		(component) =>
			textOf(component, "uid") === uid && component.getFirstPropertyValue("recurrence-id") == null,
	);
	if (!master) return null;
	setOrRemove(master, ICON_PROPERTY, readIcon(icon) ?? "");
	// The body changed, so it is a new revision of the event like any other edit.
	const previous = Number(master.getFirstPropertyValue("sequence") ?? 0);
	master.updatePropertyWithValue("sequence", (Number.isFinite(previous) && previous >= 0 ? previous : 0) + 1);
	master.updatePropertyWithValue("dtstamp", ICAL.Time.fromJSDate(new Date(), true));
	return root.toString();
}

/** `from` under `oldPath` becomes the matching path under `newPath`; else `null`. */
function movedNote(note: string, oldPath: string, newPath: string): string | null {
	if (note === oldPath) return newPath;
	if (note.startsWith(`${oldPath}/`)) return `${newPath}${note.slice(oldPath.length)}`;
	return null;
}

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
interface OwnEventEntry {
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
interface OwnCalendar {
	/** The parsed root; `null` when the body is not iCalendar at all. */
	root: ICAL.Component | null;
	entries: OwnEventEntry[];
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

/** The own file exists but cannot be read as a calendar: Lam must not write over it. */
export class OwnFileUnreadable extends Error {
	constructor(reason: string) {
		super(reason);
		this.name = "OwnFileUnreadable";
	}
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

/** The root an own-file body is edited in: an empty body is a new calendar. */
function rootToEdit(source: string): ICAL.Component {
	if (source.trim() === "") return newCalendar();
	const root = parseRoot(source);
	if (root === null) throw new OwnFileUnreadable("it is not an iCalendar file");
	return root;
}

/** The chain every own-file read-modify-write joins, so two writes cannot interleave. */
let ownWriteChain: Promise<unknown> = Promise.resolve();

export function queueOwnWrite<T>(work: () => Promise<T>): Promise<T> {
	const next = ownWriteChain.then(work, work);
	ownWriteChain = next.then(
		() => undefined,
		() => undefined,
	);
	return next;
}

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

/** One own event's draft, found by UID in the one own file (never by a path). */
export function ownDraftFor(source: string, uid: string): OwnEventDraft | null {
	if (source.trim() === "") return null;
	const entry = parseOwnCalendar(source).entries.find((candidate) => candidate.uid === uid);
	return entry?.draft ?? null;
}

/** True when a body is a calendar Lam wrote (`PRODID:-//lam//EN`). */
export function isLamCalendar(source: string): boolean {
	return parseOwnCalendar(source).lam;
}

// RFC 5545 lines end CRLF, and a body another app rewrote may have lost them.
function toCrlf(source: string): string {
	return source.replace(/\r\n/g, "\n").replace(/\n/g, "\r\n");
}

// UID order and CRLF on every write, so two devices produce identical bytes.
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

export function upsertOwnEvent(source: string, draft: OwnEventDraft, vaultName: string): string {
	const root = rootToEdit(source);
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

export function removeOwnEvent(source: string, uid: string): string | null {
	const root = rootToEdit(source);
	const events = eventsWithUid(root, uid);
	if (events.length === 0) return null;
	for (const component of events) root.removeSubcomponent(component);
	return serializeOwnCalendar(root);
}

export function renameNoteInOwnCalendar(
	source: string,
	oldPath: string,
	newPath: string,
	vaultName: string,
): string | null {
	const root = rootToEdit(source);
	let changed = false;
	for (const component of root.getAllSubcomponents("vevent") ?? []) {
		if (renameNotesInComponent(component, oldPath, newPath, vaultName)) changed = true;
	}
	return changed ? serializeOwnCalendar(root) : null;
}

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
interface OwnMerge {
	/** The merged body: serialized (UID order, CRLF). */
	body: string;
	/** `VEVENT`s only the merged side had. */
	added: number;
	/** `VEVENT`s replaced by a newer copy from the merged side. */
	updated: number;
	/** Every `VEVENT` the merged side carried — what a notice counts. */
	merged: number;
}

export function mergeOwnCalendars(base: string, incoming: readonly string[]): OwnMerge {
	const root = rootToEdit(base);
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
type ConflictCopyKind = "syncthing" | "obsidian" | "numbered";

/** A literal string as a regular expression. */
function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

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
