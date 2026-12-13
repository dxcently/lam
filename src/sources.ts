/** The sources list, the calendar keys, and the settings that shape them. */

import { calendarEntries, paletteColor } from "./icsFiles";
import { OWN_CALENDAR_NAME } from "./own";
import type {
	CalendarEvent,
	CalendarSettings,
	CalendarSource,
	CalDavCacheEntry,
	CalDavServer,
} from "./types";

/** Marks a `data.json` key as belonging to a CalDAV collection. */
const CALDAV_PREFIX = "caldav:";
/** The `data.json` key of Lam's own calendar — the one it writes. */
export const OWN_KEY = "own";

export const TASKS_KEY = "tasks";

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
function sourceOf(event: CalendarEvent): CalendarSource {
	if (event.source === "own") return "own";
	return event.source === "caldav" ? "caldav" : "vault";
}

export function occursWithin(
	occurrence: { start: string; end: string },
	from: string,
	to: string,
): boolean {
	const startDay = occurrence.start.slice(0, 10);
	const endDay = occurrence.end.slice(0, 10);
	return startDay <= to && endDay >= from;
}

function occurrenceKey(event: CalendarEvent): string {
	return `${event.uid}\u0000${event.allDay ? "D" : "T"}\u0000${event.start}`;
}

/** The `calendars` entries that belong to server collections (not vault files). */
function caldavSettings(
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

/** The `calendars` entry for the Tasks calendar, if it has one yet. */
export function tasksSettings(stored: Record<string, CalendarSettings>): Record<string, CalendarSettings> {
	const tasks = stored[TASKS_KEY];
	return tasks ? { [TASKS_KEY]: tasks } : {};
}

export function tasksShown(stored: Record<string, CalendarSettings>): boolean {
	return stored[TASKS_KEY]?.show !== false;
}

/** The Tasks calendar's colour, or the palette's second when it has none yet. */
export function tasksColor(stored: Record<string, CalendarSettings>): string {
	return stored[TASKS_KEY]?.color || paletteColor(1);
}

export function withTasksCalendar(
	calendars: Record<string, CalendarSettings>,
	showTasks: unknown,
): { calendars: Record<string, CalendarSettings>; changed: boolean } {
	if (calendars[TASKS_KEY]) return { calendars, changed: false };
	return {
		calendars: { ...calendars, [TASKS_KEY]: { color: "", show: showTasks !== false } },
		changed: true,
	};
}

/** Every `calendars` entry that is NOT a `.ics` file: server, own and Tasks. */
export function nonVaultSettings(stored: Record<string, CalendarSettings>): Record<string, CalendarSettings> {
	return { ...caldavSettings(stored), ...ownSettings(stored), ...tasksSettings(stored) };
}

/* ------------------------------------------------------------------ */
/* What Lam may write to                                               */
/* ------------------------------------------------------------------ */

/** The `caldav:` keys a note rename may be followed on: a collection that granted
 *  write, and never Lam's one-way publish target — that mirror is not edited. */
export function renameableCalendars(
	stored: Record<string, CalendarSettings>,
	publishKey: string,
): string[] {
	const out: string[] = [];
	for (const [key, settings] of Object.entries(stored)) {
		if (!isCalDavKey(key) || settings.writable !== true || key === publishKey) continue;
		out.push(key);
	}
	return out;
}

/** Why a server collection may not be written here, in words; "" when it may. */
export function serverWriteRefusal(
	stored: Record<string, CalendarSettings>,
	key: string,
	publishKey: string,
): string {
	if (!isCalDavKey(key)) return "that is not a server calendar.";
	if (key === publishKey) return "that collection is Lam's own mirror — edit the event in the vault calendar instead.";
	if (stored[key]?.writable !== true) return "that calendar is read-only — the server did not grant write access.";
	return "";
}

/* ------------------------------------------------------------------ */
/* The header's filter list                                            */
/* ------------------------------------------------------------------ */

/** One row of the header's calendar filter: a calendar, its colour, its saved flag. */
export interface FilterEntry {
	/** The `data.json` key — exactly what the settings row writes. */
	key: string;
	/** What the row says: the file name, the own calendar's name, the collection's. */
	name: string;
	/** CSS colour of the dot beside the name. */
	color: string;
	/** The saved show/hide flag: `false` hides the calendar's events. */
	show: boolean;
	/** The vault file this row also stands for — one calendar living in two places. */
	twinKey?: string;
	/** The muted second line: where else this calendar is read from. */
	note?: string;
}

/** The heading over the `.ics` files: the calendar folder plus the additional files. */
const VAULT_SECTION_TITLE = "Vault files";

/** The heading over Lam's own calendar. */
const OWN_SECTION_TITLE = "Lam";

export interface FilterSection {
	/** What the heading says: `Vault files`, `Lam`, or a server's name. */
	title: string;
	/** The calendars under it, in the settings page's order. */
	entries: FilterEntry[];
}

/** A server's heading in the filter menu: the host it lives on, then the account. */
export function filterServerTitle(server: CalDavServer): string {
	const account = server.owner.trim() || server.username.trim();
	const name = serverSectionTitle(server);
	return account === "" ? name : `${name} · ${account}`;
}

export function serverSectionTitle(server: CalDavServer): string {
	const url = server.url.trim();
	if (url) {
		try {
			const host = new URL(url).host;
			if (host) return host;
		} catch {
			// Not a URL yet (still being typed): the raw text is the best heading.
		}
		return url;
	}
	return server.id;
}

export function accountLabel(server: CalDavServer): string {
	const owner = server.owner.trim();
	const login = server.username.trim();
	if (owner === "") return login;
	if (login === "" || login === owner) return owner;
	return `${owner} (login ${login})`;
}

/** A vault file and a server calendar are the same calendar when at least HALF of
    the file's own UIDs (at least one) are among the server calendar's events. */
export function isSameCalendar(vaultUids: readonly string[], serverUids: Iterable<string>): boolean {
	const file = new Set(vaultUids);
	if (file.size === 0) return false;
	const server = new Set(serverUids);
	let shared = 0;
	for (const uid of file) if (server.has(uid)) shared++;
	return shared * 2 >= file.size;
}

/** How many of a vault file's UIDs a server calendar's events hold. */
function sharedUids(fileUids: ReadonlySet<string>, serverUids: Iterable<string>): number {
	const server = new Set(serverUids);
	let shared = 0;
	for (const uid of fileUids) if (server.has(uid)) shared++;
	return shared;
}

/** The rows one server's calendars make, in name order. */
function serverEntries(stored: Record<string, CalendarSettings>, server: CalDavServer): FilterEntry[] {
	const rows: FilterEntry[] = [];
	for (const [key, value] of Object.entries(stored)) {
		const parts = caldavKeyParts(key);
		if (!parts || parts.serverId !== server.id) continue;
		rows.push({
			key,
			name: value.name || parts.path.replace(/\/+$/, "").split("/").pop() || parts.path,
			color: value.color,
			show: value.show !== false,
		});
	}
	rows.sort((a, b) => a.name.localeCompare(b.name));
	return rows;
}

export function filterSections(input: {
	/** The calendar sources: folders and single `.ics` files, in order. */
	sources: readonly string[];
	/** Every path in the vault, to find each folder's `.ics` files. */
	vaultPaths: readonly string[];
	/** The `calendars` record: the one source of truth for colours and show/hide. */
	stored: Record<string, CalendarSettings>;
	/** The configured servers, in the order they were added. */
	servers: readonly CalDavServer[];
	ownFile?: string;
	/** The event UIDs one vault `.ics` file holds — what spots a live twin. */
	vaultUids?: (path: string) => readonly string[];
	/** The last fetched events of each server calendar, keyed like `calendars`. */
	cache?: Record<string, CalDavCacheEntry>;
}): FilterSection[] {
	const vaultEntries: FilterEntry[] = calendarEntries(
		input.vaultPaths,
		input.sources,
		input.stored,
		input.ownFile ? [input.ownFile] : [],
	).map((entry) => ({ key: entry.path, name: entry.name, color: entry.color, show: entry.show }));

	// Each server's calendars, as the rows the menu draws under that server.
	const serverSections = input.servers.map((server) => ({
		server,
		entries: serverEntries(input.stored, server),
	}));

	// A calendar read from both a server and a vault export is ONE row: it stays
	// under its server, and its vault twin is not listed a second time.
	const uidsOf = (key: string): string[] => (input.cache?.[key]?.events ?? []).map((event) => event.uid);
	const taken = new Set<string>();
	const twinned = new Set<string>();
	for (const entry of vaultEntries) {
		const fileUids = new Set(input.vaultUids?.(entry.key) ?? []);
		if (fileUids.size === 0) continue;
		let best: { row: FilterEntry; shared: number } | null = null;
		for (const section of serverSections) {
			for (const row of section.entries) {
				if (taken.has(row.key)) continue;
				const shared = sharedUids(fileUids, uidsOf(row.key));
				if (shared === 0) continue;
				if (best === null || shared > best.shared) best = { row, shared };
			}
		}
		if (best === null || !isSameCalendar([...fileUids], uidsOf(best.row.key))) continue;
		best.row.twinKey = entry.key;
		best.row.note = `also in ${entry.key}`;
		taken.add(best.row.key);
		twinned.add(entry.key);
	}

	// Origins in order: each server, then the vault files with no live twin, then Lam.
	const sections: FilterSection[] = [];
	for (const section of serverSections) {
		// A server with no calendar ticked yet has nothing to draw, and an empty
		// heading is worse than no heading at all.
		if (section.entries.length === 0) continue;
		sections.push({ title: filterServerTitle(section.server), entries: section.entries });
	}

	const alone = vaultEntries.filter((entry) => !twinned.has(entry.key));
	if (alone.length > 0) sections.push({ title: VAULT_SECTION_TITLE, entries: alone });

	// The own calendar is always listed: it is the one Lam writes, and settings
	// offers it before it has a single event in it.
	const own = input.stored[OWN_KEY];
	sections.push({
		title: OWN_SECTION_TITLE,
		entries: [
			{
				key: OWN_KEY,
				name: OWN_CALENDAR_NAME,
				color: own?.color || paletteColor(vaultEntries.length),
				show: own?.show !== false,
			},
		],
	});

	return sections;
}

function setOneShown(
	stored: Record<string, CalendarSettings>,
	key: string,
	color: string,
	show: boolean,
): Record<string, CalendarSettings> {
	const existing = stored[key];
	return { ...stored, [key]: { ...(existing ?? { color, show }), show } };
}

/** Flip one row's saved flag — and its vault twin's, when the row stands for both. */
export function setCalendarShown(
	stored: Record<string, CalendarSettings>,
	entry: Pick<FilterEntry, "key" | "color"> & { twinKey?: string },
	show: boolean,
): Record<string, CalendarSettings> {
	const next = setOneShown(stored, entry.key, entry.color, show);
	return entry.twinKey ? setOneShown(next, entry.twinKey, entry.color, show) : next;
}

/** `stored` with EVERY listed calendar shown, or every one hidden — "Show all" / "Hide all". */
export function setAllCalendarsShown(
	stored: Record<string, CalendarSettings>,
	entries: readonly FilterEntry[],
	show: boolean,
): Record<string, CalendarSettings> {
	let next: Record<string, CalendarSettings> = { ...stored };
	for (const entry of entries) next = setCalendarShown(next, entry, show);
	return next;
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
