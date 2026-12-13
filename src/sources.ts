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
 *  - the own calendar is the single key `own`;
 *  - the vault's TASKS are the key `tasks` (0.6.12) — a calendar Lam only ever
 *    reads from the notes, listed under `Lam` beside the own one so it is
 *    shown, hidden, coloured and published like any other calendar.
 *
 * That is why the header's calendar filter (`filterSections`) can group all three
 * sources — the vault files, `Lam`, and one section per server — in settings
 * order, and why ticking a row there writes exactly the `show` flag a settings
 * toggle writes — one source of truth, so the menu and the settings page can
 * never disagree.
 *
 * Pure: no Obsidian, no network, nothing async — so the key format and the
 * cross-source de-duplication are directly testable.
 */

import { calendarEntries, extraEntries, paletteColor } from "./icsFiles";
import { OWN_CALENDAR_NAME } from "./own";
import type { CalendarEvent, CalendarSettings, CalendarSource, CalDavServer } from "./types";

/** Marks a `data.json` key as belonging to a CalDAV collection. */
export const CALDAV_PREFIX = "caldav:";
/** The `data.json` key of Lam's own calendar — the one it writes. */
export const OWN_KEY = "own";

/**
 * The `data.json` key of the **Tasks** calendar (0.6.12): the vault's tasks,
 * listed as a calendar of Lam's own so they are shown, hidden, coloured and
 * published like one. Nothing is written for it — the tasks stay in the notes —
 * so its entry holds only a colour and a show/hide flag.
 */
export const TASKS_KEY = "tasks";

/** What that calendar is called in the calendar list and on a row's source. */
export const TASKS_CALENDAR_NAME = "Tasks";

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

/** The `calendars` entry for the Tasks calendar, if it has one yet. */
export function tasksSettings(stored: Record<string, CalendarSettings>): Record<string, CalendarSettings> {
	const tasks = stored[TASKS_KEY];
	return tasks ? { [TASKS_KEY]: tasks } : {};
}

/**
 * True when vault tasks are shown. The Tasks calendar's own `show` flag is the
 * one switch — the header filter menu and Settings both write it, and it
 * defaults to shown, so a vault that never touched it still sees its tasks.
 */
export function tasksShown(stored: Record<string, CalendarSettings>): boolean {
	return stored[TASKS_KEY]?.show !== false;
}

/** The Tasks calendar's colour, or the palette's second when it has none yet. */
export function tasksColor(stored: Record<string, CalendarSettings>): string {
	return stored[TASKS_KEY]?.color || paletteColor(1);
}

/**
 * `calendars` with the Tasks calendar's entry, migrating the pre-0.6.12
 * `showTasks` flag into it: that flag WAS the switch over every vault task, so
 * `false` starts the new calendar hidden and anything else starts it shown. Once
 * the entry exists the old flag is never read again — the calendar's own `show`
 * is the one switch, and the entry's `color` is left empty for the plugin's own
 * sync to fill from the palette (it is the only place that knows how many vault
 * calendars there are).
 *
 * Returns a new record and whether it differs from the one passed in, so a vault
 * that is already migrated costs no write.
 */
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
}

/** The heading over the `.ics` files: the calendar folder plus the additional files. */
export const VAULT_SECTION_TITLE = "Vault files";

/** The heading over Lam's own calendar. */
export const OWN_SECTION_TITLE = "Lam";

/**
 * One section of the filter list: a heading and the calendars under it. A
 * section with no calendars is not built at all, so every section drawn is one
 * that has something to show.
 */
export interface FilterSection {
	/** What the heading says: `Vault files`, `Lam`, or a server's name. */
	title: string;
	/** The calendars under it, in the settings page's order. */
	entries: FilterEntry[];
}

/**
 * The heading one CalDAV server's section carries: its name, or — when the name
 * is empty — the host it points at (`radicale.example.com`), which is the only
 * thing left that identifies it. A URL that will not parse falls back to the URL
 * as typed, then to the server id, so the heading is never blank.
 */
export function serverSectionTitle(server: CalDavServer): string {
	const name = server.name.trim();
	if (name) return name;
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

/**
 * The calendars the filter menu lists, grouped by where they come from and in
 * the SAME order the settings page draws them: one `Vault files` section (the
 * `.ics` files in the calendar folder in file order, then the additional
 * calendar files in the order they were chosen), then `Lam` with the own
 * calendar, then one section per CalDAV server (servers in the order they were
 * added, each server's calendars by name — `calendarRows` sorts them that way),
 * headed by the server's name or its host.
 *
 * Only the server calendars Lam already has a `calendars` entry for are listed:
 * a collection becomes one by being ticked in settings, and the filter menu is
 * about the calendars Lam is already reading. Nothing here writes anything — it
 * is a projection of the same `stored` record the settings toggles edit, which
 * is what keeps the two agreeing.
 */
export function filterSections(input: {
	/** The calendar folder, holding the vault's own `.ics` files. */
	calendarFolder: string;
	/** Additional `.ics` files, in the order they were chosen. */
	extraFiles: readonly string[];
	/** Every path in the vault, to find the folder's `.ics` files. */
	vaultPaths: readonly string[];
	/** The `calendars` record: the one source of truth for colours and show/hide. */
	stored: Record<string, CalendarSettings>;
	/** The configured servers, in the order they were added. */
	servers: readonly CalDavServer[];
}): FilterSection[] {
	const folderEntries = calendarEntries(input.vaultPaths, input.calendarFolder, input.stored);
	const extraEntriesList = extraEntries(input.extraFiles, input.stored, folderEntries.length);

	// The vault files are one section: the folder's files first, then the
	// additional ones, exactly as the Sources card draws them.
	const vaultEntries: FilterEntry[] = [];
	for (const entry of folderEntries) {
		vaultEntries.push({ key: entry.path, name: entry.name, color: entry.color, show: entry.show });
	}
	for (const entry of extraEntriesList) {
		vaultEntries.push({ key: entry.path, name: entry.name, color: entry.color, show: entry.show });
	}

	const sections: FilterSection[] = [];
	if (vaultEntries.length > 0) {
		sections.push({ title: VAULT_SECTION_TITLE, entries: vaultEntries });
	}

	// The own calendar is always listed: it is the one Lam writes, and settings
	// offers it before it has a single event in it. Since 0.6.12 the vault's
	// TASKS are a calendar under it — same colour, same show/hide flag, and no
	// file of their own: it is a view of the notes, not a calendar Lam writes.
	const own = input.stored[OWN_KEY];
	const tasks = input.stored[TASKS_KEY];
	sections.push({
		title: OWN_SECTION_TITLE,
		entries: [
			{
				key: OWN_KEY,
				name: OWN_CALENDAR_NAME,
				color: own?.color || paletteColor(vaultEntries.length),
				show: own?.show !== false,
			},
			{
				key: TASKS_KEY,
				name: TASKS_CALENDAR_NAME,
				color: tasks?.color || paletteColor(vaultEntries.length + 1),
				show: tasks?.show !== false,
			},
		],
	});

	for (const server of input.servers) {
		const rows: FilterEntry[] = [];
		for (const [key, value] of Object.entries(input.stored)) {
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
		// A server with no calendar ticked yet has nothing to draw, and an empty
		// heading is worse than no heading at all.
		if (rows.length === 0) continue;
		sections.push({ title: serverSectionTitle(server), entries: rows });
	}

	return sections;
}

/**
 * True when at least one calendar is saved as hidden — what puts the header's
 * filter button into its accent "a filter is on" state. Read from the `show`
 * flags alone, so it agrees with the settings toggles by construction.
 */
export function anyCalendarHidden(stored: Record<string, CalendarSettings>): boolean {
	return Object.values(stored).some((calendar) => calendar.show === false);
}

/**
 * `stored` with ONE calendar's show flag set, creating its entry when it had
 * none (a calendar shown for the first time). Returns a new record; the caller
 * saves it, which is the same write a settings toggle does.
 */
export function setCalendarShown(
	stored: Record<string, CalendarSettings>,
	entry: Pick<FilterEntry, "key" | "color">,
	show: boolean,
): Record<string, CalendarSettings> {
	const existing = stored[entry.key];
	return {
		...stored,
		[entry.key]: { ...(existing ?? { color: entry.color, show }), show },
	};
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
