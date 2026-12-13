/** Reading and migrating `data.json` into `LamData`, once per load. */

import { normalizeServerUrl } from "./caldav";
import { todayYmd } from "./dates";
import { pruneDoneEvents, readDoneEvents } from "./done";
import { paletteColor, readSources } from "./icsFiles";
import { clampUpcomingRange } from "./model";
import { newServerId, withTasksCalendar } from "./sources";
import { DEFAULT_REFRESH_MINUTES, DEFAULT_SETTINGS } from "./ui/settings";
import { clampHourHeight } from "./zoom";
import type { CalDavCacheEntry, CalDavServer, CalendarSettings } from "./types";
import type LamPlugin from "./main";

export async function loadLamData(plugin: LamPlugin): Promise<void> {

	const stored = ((await plugin.loadData()) ?? {}) as Record<string, unknown>;
	const calendars: Record<string, CalendarSettings> = {};
	// 0.2 stored `calendars` as an array of CalDAV collections; only a record
	// keyed by file path means anything now, so anything else starts empty.
	const saved = stored.calendars;
	if (saved && typeof saved === "object" && !Array.isArray(saved)) {
		for (const [path, value] of Object.entries(saved as Record<string, unknown>)) {
			if (!value || typeof value !== "object") continue;
			const entry = value as Partial<CalendarSettings>;
			calendars[path] = {
				color: typeof entry.color === "string" && entry.color !== "" ? entry.color : paletteColor(0),
				show: entry.show !== false,
				...(typeof entry.name === "string" && entry.name !== "" ? { name: entry.name } : {}),
				// Absent means "not known to be writable", which is read-only:
				// the next Discover or refresh reads the real privilege set.
				...(entry.writable === true ? { writable: true } : {}),
				// "Events are deadlines" (0.6.17) — off unless it was switched on.
				...(entry.deadline === true ? { deadline: true } : {}),
			};
		}
	}

	// 0.6.16: the calendar folder and the additional files became ONE list of
	// sources (folders and `.ics` files alike). `readSources` migrates a 0.6.15
	// data.json on the way in — the old folder first, the old additional files
	// after it — so nothing the user configured is lost and every stored colour
	// still applies to its file path.
	const sources = readSources(stored.sources, stored.calendarFolder, stored.extraFiles);

	// 0.6.12: the separate `showTasks` flag became the Tasks CALENDAR's own
	// show/hide flag, which since 0.6.16 is the filter menu's "Show → Tasks"
	// kind switch. `withTasksCalendar` migrates the old value in, once.
	const migrated = withTasksCalendar(calendars, stored.showTasks);

	plugin.settings = {
		sources,
		// 0.6.17: the own calendar became ONE file, so `ownCalendarFile` replaces
		// `ownCalendarFolder`. The old folder is kept — untouched — until the
		// migration has folded its per-event files into the file, so a migration
		// that cannot finish loses nothing and simply runs again next load.
		ownCalendarFile: typeof stored.ownCalendarFile === "string" ? stored.ownCalendarFile.trim() : "",
		ownCalendarFolder:
			typeof stored.ownCalendarFolder === "string" ? stored.ownCalendarFolder.trim() : "",
		ownMigrated: stored.ownMigrated === true,
		calendars: migrated.calendars,
		servers: readServers(stored.servers),
		cache: readCache(stored.cache),
		publishServer: typeof stored.publishServer === "string" ? stored.publishServer.trim() : "",
		publishPath: typeof stored.publishPath === "string" ? stored.publishPath.trim() : "",
		publishTasks: stored.publishTasks !== false,
		published: readPublished(stored.published),
		// The done marks are Lam's own data, so they are pruned here — once, on
		// load — rather than on every render: nothing older than 400 days is kept.
		doneEvents: pruneDoneEvents(readDoneEvents(stored.doneEvents), todayYmd()),
		weekStart: readWeekStart(stored.weekStart, stored.weekStartsMonday),
		markerStyle: stored.markerStyle === "squares" ? "squares" : "dots",
		hourHeight: clampHourHeight(stored.hourHeight),
		showWeekNumbers: stored.showWeekNumbers === true,
		showDayNumbers: stored.showDayNumbers === true,
		// The filter menu's saved ticks (0.6.16). `showDone` is the old "Show done
		// items" setting under the menu's "Status → Done".
		showEvents: stored.showEvents !== false,
		showOpen: stored.showOpen !== false,
		showDone: stored.showDone === true,
		overdueOnToday: stored.overdueOnToday !== false,
		deadlineWarningDays: readWarningDays(stored.deadlineWarningDays),
		upcomingRangeDays: clampUpcomingRange(stored.upcomingRangeDays),
		excludedFolders: Array.isArray(stored.excludedFolders)
			? stored.excludedFolders.filter((value): value is string => typeof value === "string")
			: [],
	};
/**
 * The week's first day as stored: 0 = Sunday … 6 = Saturday (0.6.14). The
 * `weekStartsMonday` boolean of 0.6.13 and earlier is migrated once — true →
 * Monday, false → Sunday — and anything unusable falls back to Monday.
 */
function readWeekStart(raw: unknown, legacyMondayStart: unknown): number {
	if (raw !== undefined && raw !== null) {
		const value = Number(raw);
		if (Number.isInteger(value) && value >= 0 && value <= 6) return value;
	}
	if (typeof legacyMondayStart === "boolean") return legacyMondayStart ? 1 : 0;
	return DEFAULT_SETTINGS.weekStart;
}

/**
 * The deadline-warning window as stored: whole days, never negative, and
 * `DEFAULT_SETTINGS` when the value is missing or not a number.
 */
function readWarningDays(raw: unknown): number {
	const value = Number(raw);
	if (raw === undefined || raw === null || !Number.isFinite(value)) {
		return DEFAULT_SETTINGS.deadlineWarningDays;
	}
	return Math.max(0, Math.round(value));
}

/**
 * The servers stored in data.json, cleaned field by field. Anything that is not
 * a plausible server record is skipped rather than trusted, and a missing id or
 * interval is filled in — a hand-edited file must not break the plugin.
 */
function readServers(raw: unknown): CalDavServer[] {
	if (!Array.isArray(raw)) return [];
	const out: CalDavServer[] = [];
	const seen = new Set<string>();
	for (const value of raw) {
		if (!value || typeof value !== "object") continue;
		const entry = value as Partial<CalDavServer>;
		// Normalised on the way in as well as on save: a stored `…/.web` address
		// (or one with trailing slashes) must not put every path one level deep.
		const url = typeof entry.url === "string" ? normalizeServerUrl(entry.url) : "";
		if (url === "") continue;
		let id = typeof entry.id === "string" ? entry.id.trim() : "";
		if (id === "" || seen.has(id)) id = newServerId(out);
		seen.add(id);
		const minutes = Number(entry.refreshMinutes);
		out.push({
			id,
			// No label: 0.6.16 removed the "Name" field and identifies a server by
			// its host, so an older data.json's name is simply not read again.
			url,
			username: typeof entry.username === "string" ? entry.username.trim() : "",
			owner: typeof entry.owner === "string" ? entry.owner.trim() : "",
			// Only a secret NAME is ever read back; the password itself lives in
			// Obsidian's secret storage and nowhere else.
			secretId: typeof entry.secretId === "string" ? entry.secretId.trim() : "",
			refreshMinutes: Number.isFinite(minutes) && minutes >= 1 ? Math.round(minutes) : DEFAULT_REFRESH_MINUTES,
		});
	}
	return out;
}

/** The cached occurrences stored in data.json, cleaned field by field. */
function readCache(raw: unknown): Record<string, CalDavCacheEntry> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: Record<string, CalDavCacheEntry> = {};
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		if (!value || typeof value !== "object") continue;
		const entry = value as Partial<CalDavCacheEntry>;
		if (typeof entry.from !== "string" || typeof entry.to !== "string") continue;
		if (!Array.isArray(entry.events)) continue;
		const events = entry.events.filter(
			(event): event is CalDavCacheEntry["events"][number] =>
				!!event && typeof event === "object" && typeof (event as { uid?: unknown }).uid === "string",
		);
		out[key] = {
			fetchedAt: typeof entry.fetchedAt === "number" ? entry.fetchedAt : 0,
			from: entry.from,
			to: entry.to,
			events,
		};
	}
	return out;
}

/**
 * The `uid → contents hash` map of what Lam has published, cleaned field by
 * field. It is the only record that lets Lam delete a resource on the server, so
 * anything that is not a non-empty string is dropped rather than trusted.
 */
function readPublished(raw: unknown): Record<string, string> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: Record<string, string> = {};
	for (const [uid, value] of Object.entries(raw as Record<string, unknown>)) {
		if (uid === "" || typeof value !== "string" || value === "") continue;
		out[uid] = value;
	}
	return out;
}
}
