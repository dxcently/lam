/** Reading and migrating `data.json` into `LamData`, once per load. */

import { normalizeServerUrl } from "./caldav";
import { todayYmd } from "./dates";
import { pruneDoneEvents, readDoneEvents } from "./done";
import { separateColors, paletteColor, readSources } from "./icsFiles";
import { readEventIcons, readRecentIcons } from "./icon";
import { clampMarkersPerDay, readMarkerStyle } from "./marks";
import { clampUpcomingRange } from "./model";
import { COLORS_SEPARATED, migrateTasksPublishOff, readMigrations } from "./migrations";
import { newServerId, withTasksCalendar } from "./sources";
import { readTitleRules } from "./titleRules";
import { DEFAULT_REFRESH_MINUTES, DEFAULT_SETTINGS } from "./ui/settings";
import { clampVisibleDays } from "./pan";
import { clampHourHeight, HOUR_HEIGHT_FLOOR } from "./zoom";
import type { CalDavCacheEntry, CalDavServer, CalendarSettings } from "./types";
import type LamPlugin from "./main";

/** What a load changes besides the settings themselves. */
export interface LoadOutcome {
	/** True when a migration ran, so the data has to be written back. */
	changed: boolean;
	/** True when this load switched task publishing off, which is said once. */
	turnedOff: boolean;
}

/** Read `data.json` into the plugin's settings, and run the one-time migrations. */
export async function loadLamData(plugin: LamPlugin): Promise<LoadOutcome> {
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
				// Absent is off: only a stored `true` treats this calendar's events as deadlines.
				...(entry.deadline === true ? { deadline: true } : {}),
			};
		}
	}

	const sources = readSources(stored.sources, stored.calendarFolder, stored.extraFiles);

	const migrated = withTasksCalendar(calendars, stored.showTasks);

	plugin.settings = {
		sources,
		ownCalendarFile: typeof stored.ownCalendarFile === "string" ? stored.ownCalendarFile.trim() : "",
		ownCalendarFolder:
			typeof stored.ownCalendarFolder === "string" ? stored.ownCalendarFolder.trim() : "",
		ownMigrated: stored.ownMigrated === true,
		calendars: migrated.calendars,
		servers: readServers(stored.servers),
		cache: readCache(stored.cache),
		publishServer: typeof stored.publishServer === "string" ? stored.publishServer.trim() : "",
		publishPath: typeof stored.publishPath === "string" ? stored.publishPath.trim() : "",
		// Off unless it was turned on: a fresh install publishes no tasks.
		publishTasks: stored.publishTasks === true,
		published: readPublished(stored.published),
		// The done marks are Lam's own data, so they are pruned here — once, on
		// load — rather than on every render: nothing older than 400 days is kept.
		doneEvents: pruneDoneEvents(readDoneEvents(stored.doneEvents), todayYmd()),
		weekStart: readWeekStart(stored.weekStart, stored.weekStartsMonday),
		markerStyle: readMarkerStyle(stored.markerStyle),
		markersPerDay: clampMarkersPerDay(stored.markersPerDay),
		// A phone may zoom a grid out below 24px an hour, and keeps that height.
		hourHeight: clampHourHeight(stored.hourHeight, HOUR_HEIGHT_FLOOR),
		narrowDays: clampVisibleDays(stored.narrowDays),
		showWeekNumbers: stored.showWeekNumbers === true,
		showDayNumbers: stored.showDayNumbers === true,
		showEvents: stored.showEvents !== false,
		showOpen: stored.showOpen !== false,
		showDone: stored.showDone === true,
		overdueOnToday: stored.overdueOnToday !== false,
		deadlineWarningDays: readWarningDays(stored.deadlineWarningDays),
		upcomingRangeDays: clampUpcomingRange(stored.upcomingRangeDays),
		excludedFolders: Array.isArray(stored.excludedFolders)
			? stored.excludedFolders.filter((value): value is string => typeof value === "string")
			: [],
		migrations: readMigrations(stored.migrations),
		// Only single emoji are kept; the recent list is deduped and capped here.
		eventIcons: readEventIcons(stored.eventIcons),
		recentIcons: readRecentIcons(stored.recentIcons),
		// Display only: a missing or malformed list is no rules at all.
		titleRules: readTitleRules(stored.titleRules),
	};

	const migration = migrateTasksPublishOff({
		publishTasks: plugin.settings.publishTasks,
		migrations: plugin.settings.migrations,
	});
	plugin.settings.publishTasks = migration.publishTasks;
	plugin.settings.migrations = migration.migrations;
	const separate = !migration.migrations.includes(COLORS_SEPARATED);
	if (separate) {
		plugin.settings.calendars = separateColors(plugin.settings.calendars);
		plugin.settings.migrations = [...migration.migrations, COLORS_SEPARATED];
	}
	return { changed: migration.applied || separate, turnedOff: migration.turnedOff };
function readWeekStart(raw: unknown, legacyMondayStart: unknown): number {
	if (raw !== undefined && raw !== null) {
		const value = Number(raw);
		if (Number.isInteger(value) && value >= 0 && value <= 6) return value;
	}
	if (typeof legacyMondayStart === "boolean") return legacyMondayStart ? 1 : 0;
	return DEFAULT_SETTINGS.weekStart;
}

function readWarningDays(raw: unknown): number {
	const value = Number(raw);
	if (raw === undefined || raw === null || !Number.isFinite(value)) {
		return DEFAULT_SETTINGS.deadlineWarningDays;
	}
	return Math.max(0, Math.round(value));
}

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
