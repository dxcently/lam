/**
 * The one calendar list, and the rules that keep it honest across sources.
 *
 * Lam reads events from two places it must not write to: `.ics` files in a vault
 * folder (the default source, and the only one until the user adds a server) and
 * — optionally — CalDAV collections. It also owns ONE calendar of its own, the
 * only events it can create, edit and delete. All three are keyed the same way in
 * `data.json`, so the settings list, the colours and the show/hide toggles never
 * care which source a calendar came from:
 *
 *  - a vault `.ics` file is keyed by its vault path, unchanged from earlier
 *    versions;
 *  - a server calendar is keyed `caldav:<server id>:<collection path>`;
 *  - the own calendar is the single key `own`.
 *
 * Pure: no Obsidian, no network, nothing async — so the key format and the
 * cross-source de-duplication are directly testable.
 */

import type { CalendarEvent, CalendarSettings, CalendarSource, CalDavServer } from "./types";

/** Marks a `data.json` key as belonging to a CalDAV collection. */
export const CALDAV_PREFIX = "caldav:";

/** The `data.json` key of Lam's own calendar — the one it writes. */
export const OWN_KEY = "own";

/** The `data.json` key of one collection on one server. */
export function caldavKey(serverId: string, path: string): string {
	return `${CALDAV_PREFIX}${serverId}:${path.startsWith("/") ? path : `/${path}`}`;
}

/** True when a `calendars`/`cache` key belongs to a CalDAV collection. */
export function isCalDavKey(key: string): boolean {
	return key.startsWith(CALDAV_PREFIX);
}

/** The server id and collection path a key was built from; `null` for a vault path. */
export function caldavKeyParts(key: string): { serverId: string; path: string } | null {
	if (!isCalDavKey(key)) return null;
	const rest = key.slice(CALDAV_PREFIX.length);
	const split = rest.indexOf(":");
	if (split <= 0) return null;
	return { serverId: rest.slice(0, split), path: rest.slice(split + 1) };
}

/** A short id no existing server uses, e.g. `server-2`. */
export function newServerId(servers: readonly CalDavServer[]): string {
	const taken = new Set(servers.map((server) => server.id));
	for (let n = servers.length + 1; ; n++) {
		const id = `server-${n}`;
		if (!taken.has(id)) return id;
	}
}

/** Which source produced an event, defaulting to the vault for older callers. */
export function sourceOf(event: CalendarEvent): CalendarSource {
	if (event.source === "own") return "own";
	return event.source === "caldav" ? "caldav" : "vault";
}

/**
 * True when an expanded occurrence touches the `from`..`to` day window. A cache
 * entry covers a wider window (the view's range padded), and a view may ask for
 * any slice of it, so the slice is taken from the parsed occurrences.
 */
export function occursWithin(
	occurrence: { start: string; end: string },
	from: string,
	to: string,
): boolean {
	const startDay = occurrence.start.slice(0, 10);
	const endDay = occurrence.end.slice(0, 10);
	return startDay <= to && endDay >= from;
}

/**
 * Identity of one occurrence: its UID plus where it starts. Two calendars that
 * carry the same series — a mirrored subscription, or the same event exported
 * twice — agree on both, including on the start a `RECURRENCE-ID` override was
 * moved to, so a moved instance matches its twin rather than its master.
 */
function occurrenceKey(event: CalendarEvent): string {
	return `${event.uid}\u0000${event.allDay ? "D" : "T"}\u0000${event.start}`;
}

/** The `calendars` entries that belong to server collections (not vault files). */
export function caldavSettings(
	stored: Record<string, CalendarSettings>,
): Record<string, CalendarSettings> {
	const out: Record<string, CalendarSettings> = {};
	for (const [key, value] of Object.entries(stored)) {
		if (isCalDavKey(key)) out[key] = value;
	}
	return out;
}

/** The `calendars` entry for Lam's own calendar, if it has one yet. */
export function ownSettings(stored: Record<string, CalendarSettings>): Record<string, CalendarSettings> {
	const own = stored[OWN_KEY];
	return own ? { [OWN_KEY]: own } : {};
}

/** Every `calendars` entry that is NOT a `.ics` file: server calendars and the own one. */
export function nonVaultSettings(stored: Record<string, CalendarSettings>): Record<string, CalendarSettings> {
	return { ...caldavSettings(stored), ...ownSettings(stored) };
}

/** The fields of an expanded occurrence that decide whether two are the same. */
type OccurrenceFields = {
	uid: string;
	allDay: boolean;
	start: string;
	end: string;
	title: string;
	location: string;
	description: string;
};

/** True when two expanded occurrences are the same instance of the same event. */
export function sameOccurrence(a: OccurrenceFields, b: OccurrenceFields | undefined): boolean {
	if (!b) return false;
	return (
		a.uid === b.uid &&
		a.allDay === b.allDay &&
		a.start === b.start &&
		a.end === b.end &&
		a.title === b.title &&
		a.location === b.location &&
		a.description === b.description
	);
}

/** Which source's copy of a duplicated occurrence is kept, best first. */
const PREFERENCE: CalendarSource[] = ["own", "caldav", "vault"];

/**
 * One row per occurrence, even when several calendars yield it.
 *
 * The OWN copy wins, then CalDAV, then a vault `.ics` file: the own calendar is
 * the copy Lam itself writes (and the one that can be edited), a server calendar
 * is the live copy of a mirror, and an `.ics` file is a snapshot an exporter wrote
 * at some earlier time. Order is otherwise preserved, and the first copy of a
 * duplicated occurrence inside one source is kept.
 */
export function dedupeEvents(events: readonly CalendarEvent[]): CalendarEvent[] {
	const seen = new Set<string>();
	const out: CalendarEvent[] = [];

	for (const preferred of PREFERENCE) {
		for (const event of events) {
			if (sourceOf(event) !== preferred) continue;
			const key = occurrenceKey(event);
			if (seen.has(key)) continue;
			seen.add(key);
			out.push(event);
		}
	}

	return out;
}
