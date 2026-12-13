/** The vault's `.ics` sources: what is loaded, what changed, what a window holds. */

import type { TAbstractFile } from "obsidian";
import { IcsCalendar } from "./ics";
import {
	calendarEntries,
	calendarName,
	calendarPaths,
	isCoveredCalendar,
	paletteColor,
	reconcileCalendarSettings,
} from "./icsFiles";
import { OWN_CALENDAR_NAME, conflictCopyKind, isOwnFile } from "./own";
import { isPublishedTask } from "./publishTasks";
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

/**
 * Bring the in-memory calendars in step with the folder AND the additional
 * `.ics` files chosen by hand: files that are gone are dropped, files whose
 * mtime moved are re-read and re-parsed, and new files are picked up. With
 * `force`, every file is re-read even when its mtime looks unchanged.
 *
 * The own calendar comes first, and comes through three gates of its own
 * (0.6.17): the one-time migration from the old per-event folder, the merge of
 * any sync-conflict copy that landed beside the file, and then the read — so
 * what the views see is always the file AFTER those two have run.
 */
export async function syncCalendars(plugin: LamPlugin, force: boolean): Promise<void> {
	const ownPath = ownSync.ownCalendarPath(plugin);
	await ownSync.migrateOwnCalendar(plugin, ownPath);
	await ownSync.mergeOwnConflicts(plugin, ownPath);

	const vaultPaths = plugin.vaultPaths();
	// Every `.ics` file the calendar sources cover right now. A source whose
	// path is gone is left out — its settings row says "(missing)" and its
	// events stop being served, rather than lingering in memory. The own file is
	// never one of them, even when the user put it inside a source folder: it is
	// Lam's to WRITE, not a read-only calendar.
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
			[OWN_KEY]: { color: paletteColor(paths.length), show: true },
		};
		dirty = true;
	}

	// The Tasks calendar (0.6.12) is a row like the others: it gets the palette's
	// next colour the first time the vault is scanned, and keeps it after that.
	// `loadSettings` has already migrated the old `showTasks` flag into it.
	const tasks = plugin.settings.calendars[TASKS_KEY];
	if (!tasks) {
		plugin.settings.calendars = {
			...plugin.settings.calendars,
			[TASKS_KEY]: { color: paletteColor(paths.length + 1), show: true },
		};
		dirty = true;
	} else if (!tasks.color) {
		plugin.settings.calendars = {
			...plugin.settings.calendars,
			[TASKS_KEY]: { ...tasks, color: paletteColor(paths.length + 1) },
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

/**
 * Read and parse one file. `adapter.read` rather than `vault.read`: these are
 * not Markdown, and the adapter works for any file, on mobile too.
 */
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

/**
 * Expand every shown calendar into occurrences for one window: the `.ics`
 * files just parsed, and each server calendar's cache sliced to the window.
 * Occurrences that both sources know about are collapsed to one — see
 * `dedupeEvents`.
 *
 * The filter menu's "Show → Events" tick (0.6.16) is answered here, with no
 * events at all: it is a KIND switch, so it hides events in the grids as well
 * as in the lists, exactly as the Tasks kind hides tasks.
 */
export function buildEvents(plugin: LamPlugin, from: string, to: string): CalendarEvent[] {
	const out: CalendarEvent[] = [];
	if (!plugin.settings.showEvents) return out;
	// A source may be the collection Lam publishes its own calendar to. Anything
	// carrying a published TASK (`X-LAM-TASK`, or a `lam-task-` UID) is Lam's
	// own mirror of a note line, never an event, so it is dropped on the way in
	// — a task must never be shown twice (0.6.12).
	for (const [path, file] of plugin.calendars) {
		const settings = plugin.settings.calendars[path];
		if (!file.calendar || settings?.show === false) continue;
		const name = calendarName(path);
		const color = settings?.color ?? paletteColor(0);
		for (const occurrence of file.calendar.occurrences(from, to)) {
			if (isPublishedTask(occurrence)) continue;
			out.push({
				uid: occurrence.uid,
				title: occurrence.title,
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
				title: occurrence.title,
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
				title: occurrence.title,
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

/**
 * A rename reaches both jobs. An `.ics` file Lam watches needs a re-scan (and
 * an own one a republish); a Markdown note that an own event links to needs the
 * event's `X-LAM-NOTE`/`ATTACH` rewritten so the link does not break — and a
 * folder rename moves everything under it, which `renameNoteInIcs` handles by
 * prefix.
 */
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
