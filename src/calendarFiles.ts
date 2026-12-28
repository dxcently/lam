/** The vault's `.ics` sources: what is loaded, what changed, what a window holds. */

import type { TAbstractFile } from "obsidian";
import { IcsCalendar } from "./ics";
import {
	calendarEntries,
	calendarName,
	calendarPaths,
	isCoveredCalendar,
	paletteColor,
	unusedColor,
	usedColors,
	reconcileCalendarSettings,
} from "./icsFiles";
import { eventIconAt } from "./icon";
import { OWN_CALENDAR_NAME, conflictCopyKind, isOwnFile } from "./own";
import { isPublishedTask } from "./publishTasks";
import { applyTitleRules } from "./titleRules";
import {
	caldavKeyParts,
	dedupeEvents,
	nonVaultSettings,
	occursWithin,
	OWN_KEY,
	TASKS_KEY,
} from "./sources";
import * as caldavEditing from "./caldavEditing";
import * as ownSync from "./ownSync";
import * as vaultFiles from "./vaultFiles";
import type { CalendarEvent } from "./types";
import type LamPlugin from "./main";

/** Debounce for a burst of vault events (an exporter writing a file at once). */
const CALENDAR_SYNC_DELAY = 200;

/** One `.ics` file as read from disk, with the mtime that produced it. */
export interface CalendarFile {
	mtime: number;
	calendar: IcsCalendar | null;
}

export async function syncCalendars(plugin: LamPlugin, force: boolean): Promise<void> {
	const ownPath = ownSync.ownCalendarPath(plugin);
	await ownSync.migrateOwnCalendar(plugin, ownPath);
	await ownSync.mergeOwnConflicts(plugin, ownPath);

	const vaultPaths = plugin.vaultPaths();
	const paths = calendarPaths(plugin.settings.sources, vaultPaths, [ownPath]);

	let changed = await ownSync.syncOwnFile(plugin, ownPath, force);
	const present = new Set(paths);
	for (const path of Array.from(plugin.calendars.keys())) {
		if (present.has(path)) continue;
		plugin.calendars.delete(path);
		changed = true;
	}

	for (const path of paths) {
		const mtime = await vaultFiles.mtimeOf(plugin, path);
		if (mtime === null) continue;
		const known = plugin.calendars.get(path);
		if (!force && known && known.mtime === mtime) continue;
		plugin.calendars.set(path, { mtime, calendar: await readCalendar(plugin, path) });
		changed = true;
	}

	let dirty = false;
	// The own calendar is a row in the calendar list like any other, so it gets
	// a palette colour the first time it is seen.
	if (!plugin.settings.calendars[OWN_KEY]) {
		plugin.settings.calendars = {
			...plugin.settings.calendars,
			[OWN_KEY]: { color: unusedColor(usedColors(plugin.settings.calendars), paths.length), show: true },
		};
		dirty = true;
	}

	const tasks = plugin.settings.calendars[TASKS_KEY];
	if (!tasks) {
		plugin.settings.calendars = {
			...plugin.settings.calendars,
			[TASKS_KEY]: { color: unusedColor(usedColors(plugin.settings.calendars), paths.length + 1), show: true },
		};
		dirty = true;
	} else if (!tasks.color) {
		plugin.settings.calendars = {
			...plugin.settings.calendars,
			[TASKS_KEY]: { ...tasks, color: unusedColor(usedColors(plugin.settings.calendars), paths.length + 1) },
		};
		dirty = true;
	}

	// Every `.ics` file the sources cover is a calendar like any other: same
	// entries, same colour bookkeeping, in source order.
	const entries = calendarEntries(paths, plugin.settings.sources, plugin.settings.calendars);
	const nextSettings = reconcileCalendarSettings(
		entries,
		plugin.settings.calendars,
		// Server calendars are keyed `caldav:…` and the own one `own`: neither is
		// this function's business, so both are carried over untouched.
		nonVaultSettings(plugin.settings.calendars),
	);
	if (nextSettings) {
		plugin.settings.calendars = nextSettings;
		dirty = true;
	}

	if (!changed && !dirty) return;
	if (dirty) await plugin.saveData(plugin.settings);
	plugin.invalidateEvents();
	plugin.renderViews();
}

async function readCalendar(plugin: LamPlugin, path: string): Promise<IcsCalendar | null> {
	let source: string;
	try {
		source = await plugin.app.vault.adapter.read(path);
	} catch (error) {
		console.error("Lam: could not read calendar file", path, error);
		return null;
	}
	const calendar = IcsCalendar.parse(source);
	if (!calendar) console.error("Lam: not a usable iCalendar file", path);
	return calendar;
}

export function buildEvents(plugin: LamPlugin, from: string, to: string): CalendarEvent[] {
	const out: CalendarEvent[] = [];
	if (!plugin.settings.showEvents) return out;
	// The title every view draws, and the one the calendar wrote — computed once,
	// here, so a rule costs one pass per event rather than one per view.
	const shown = (title: string, key: string): { title: string; rawTitle: string } => ({
		title: applyTitleRules(title, key, plugin.settings.titleRules),
		rawTitle: title,
	});
	for (const [path, file] of plugin.calendars) {
		const settings = plugin.settings.calendars[path];
		if (!file.calendar || settings?.show === false) continue;
		const name = calendarName(path);
		const color = settings?.color ?? paletteColor(0);
		for (const occurrence of file.calendar.occurrences(from, to)) {
			if (isPublishedTask(occurrence)) continue;
			out.push({
				uid: occurrence.uid,
				...shown(occurrence.title, path),
				allDay: occurrence.allDay,
				start: occurrence.start,
				end: occurrence.end,
				location: occurrence.location,
				description: occurrence.description,
				categories: occurrence.categories ?? [],
				status: occurrence.status ?? "confirmed",
				calendarPath: path,
				calendarName: name,
				color,
				source: "vault",
				// A read-only file's emoji is Lam's own data; the event's own property wins.
				icon: occurrence.icon ?? eventIconAt(plugin.settings.eventIcons, path, occurrence.uid),
			});
		}
	}

	// Lam's own calendar: the one it writes, out of its one file. Its events
	// carry their linked notes, which is what the details modal lists.
	const own = plugin.settings.calendars[OWN_KEY];
	const ownFile = plugin.ownFile;
	if (own?.show !== false && ownFile?.calendar) {
		for (const occurrence of ownFile.calendar.occurrences(from, to)) {
			if (isPublishedTask(occurrence)) continue;
			out.push({
				uid: occurrence.uid,
				// The own calendar's rules are scoped by its settings key, not its path.
				...shown(occurrence.title, OWN_KEY),
				allDay: occurrence.allDay,
				start: occurrence.start,
				end: occurrence.end,
				location: occurrence.location,
				description: occurrence.description,
				categories: occurrence.categories ?? [],
				status: occurrence.status ?? "confirmed",
				calendarPath: ownFile.path,
				calendarName: OWN_CALENDAR_NAME,
				color: own?.color ?? paletteColor(0),
				source: "own",
				icon:
					occurrence.icon ??
					eventIconAt(plugin.settings.eventIcons, OWN_KEY, occurrence.uid),
				notes: ownFile.drafts.get(occurrence.uid)?.notes ?? [],
				recurring: occurrence.recurring,
				recurrenceOverride: occurrence.override,
			});
		}
	}

	for (const [key, entry] of Object.entries(plugin.settings.cache)) {
		const parts = caldavKeyParts(key);
		if (!parts) continue;
		const settings = plugin.settings.calendars[key];
		if (!settings || settings.show === false) continue;
		const name = settings.name || parts.path.replace(/\/+$/, "").split("/").pop() || parts.path;
		const resources = plugin.serverResources.get(key);
		for (const occurrence of entry.events) {
			if (!occursWithin(occurrence, from, to)) continue;
			if (isPublishedTask(occurrence)) continue;
			out.push({
				uid: occurrence.uid,
				...shown(occurrence.title, key),
				allDay: occurrence.allDay,
				start: occurrence.start,
				end: occurrence.end,
				location: occurrence.location,
				description: occurrence.description,
				categories: occurrence.categories ?? [],
				status: occurrence.status ?? "confirmed",
				calendarPath: key,
				calendarName: name,
				color: settings.color,
				source: "caldav",
				icon: occurrence.icon ?? eventIconAt(plugin.settings.eventIcons, key, occurrence.uid),
				// Note links live in the resource's own text, which is in memory
				// for this calendar; a calendar Lam may not write gets none.
				...(settings.writable === true ? { notes: resources?.get(occurrence.uid)?.notes ?? [] } : {}),
				recurring: occurrence.recurring,
				recurrenceOverride: occurrence.override,
			});
		}
	}

	const merged = dedupeEvents(out);
	merged.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
	return merged;
}

export function handleVaultChange(plugin: LamPlugin, file: TAbstractFile): void {
	const ownPath = ownSync.ownCalendarPath(plugin);
	const own = isOwnFile(file.path, ownPath);
	const calendar = isCoveredCalendar(file.path, plugin.settings.sources);
	// A sync-conflict copy of the own file, landing beside it, is merged rather
	// than read: the pass that does it runs at the head of a calendar sync.
	const conflict = conflictCopyKind(file.path, ownPath) !== null;
	if (!calendar && !own && !conflict) return;
	if (conflict) plugin.conflictScanWanted = true;
	scheduleCalendarSync(plugin);
	// The own file changing — here or on another device — is republished.
	if (own) plugin.schedulePublish();
}

export function handleRename(plugin: LamPlugin, file: TAbstractFile, oldPath: string): void {
	const ownPath = ownSync.ownCalendarPath(plugin);
	const calendar =
		isCoveredCalendar(oldPath, plugin.settings.sources) ||
		isCoveredCalendar(file.path, plugin.settings.sources);
	// A sync tool that copies a conflict file in and then renames it is still a
	// conflict file appearing next to the own one.
	const own = isOwnFile(oldPath, ownPath) || isOwnFile(file.path, ownPath);
	const conflict =
		conflictCopyKind(oldPath, ownPath) !== null || conflictCopyKind(file.path, ownPath) !== null;
	if (conflict) plugin.conflictScanWanted = true;
	if (calendar || own || conflict) {
		scheduleCalendarSync(plugin);
		if (own) plugin.schedulePublish();
	}
	void caldavEditing.updateLinkedNotes(plugin, oldPath, file.path);
}

function scheduleCalendarSync(plugin: LamPlugin): void {
	if (plugin.syncTimer !== null) window.clearTimeout(plugin.syncTimer);
	plugin.syncTimer = window.setTimeout(() => {
		plugin.syncTimer = null;
		void plugin.syncCalendars(false);
	}, CALENDAR_SYNC_DELAY);
}
