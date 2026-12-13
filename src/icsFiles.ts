/**
 * The calendar folder: every `.ics` file in it is one calendar.
 *
 * Pure helpers only — which files count, what a calendar is called, and the
 * default colour palette — so the folder rules are testable without a vault.
 * Reading, stat-polling and watching live in `main.ts`, because they need
 * `app.vault.adapter`.
 *
 * Only files sitting DIRECTLY in the folder count; a subfolder is ignored, so
 * two calendars can never end up with the same name.
 */

import type { CalendarSettings } from "./types";

/** Where the exporter's files are looked for until the user says otherwise. */
export const DEFAULT_CALENDAR_FOLDER = "02 ◇ BALTHASAR/Calendar";

/** How often the mtimes are polled, in milliseconds. */
export const CALENDAR_POLL_MS = 60_000;

/** Default colours, handed out in order to files found without a colour yet. */
export const PALETTE = ["#4f7cff", "#e0533d", "#2f9e6f", "#b46bff", "#e0a93d", "#27a8b5", "#d95fa0"];

const ICS_EXTENSION = ".ics";

/** One calendar as it currently exists on disk, with its settings applied. */
export interface CalendarEntry {
	/** Vault path of the `.ics` file — the key its settings are stored under. */
	path: string;
	/** The file name without `.ics`. */
	name: string;
	color: string;
	show: boolean;
}

/** `folder` with no leading or trailing slashes; `""` is the vault root. */
export function normalizeFolder(folder: string): string {
	return folder.trim().replace(/^\/+|\/+$/g, "");
}

/** True when `path` is a `.ics` file directly inside `folder`. */
export function isCalendarFile(path: string, folder: string): boolean {
	if (!path.toLowerCase().endsWith(ICS_EXTENSION)) return false;
	const dir = normalizeFolder(folder);
	if (dir === "") return !path.includes("/");
	const prefix = `${dir}/`;
	if (!path.startsWith(prefix)) return false;
	return !path.slice(prefix.length).includes("/");
}

/** Every `.ics` file directly in `folder`, sorted by path, as vault paths. */
export function listIcsFiles(paths: readonly string[], folder: string): string[] {
	return paths.filter((path) => isCalendarFile(path, folder)).sort((a, b) => a.localeCompare(b));
}

/** A calendar's name: the file name without `.ics`. */
export function calendarName(path: string): string {
	const base = path.split("/").pop() ?? path;
	return base.replace(/\.ics$/i, "");
}

/** The palette colour for the nth calendar, cycling back to the first. */
export function paletteColor(index: number): string {
	const size = PALETTE.length;
	return PALETTE[((index % size) + size) % size];
}

/**
 * The calendars on disk right now, each with the settings already stored for
 * it. A file seen for the first time gets the next palette colour and starts
 * shown; the key order of `stored` never decides anything.
 */
export function calendarEntries(
	paths: readonly string[],
	folder: string,
	stored: Record<string, CalendarSettings>,
): CalendarEntry[] {
	const files = listIcsFiles(paths, folder);
	return files.map((path, index) => {
		const known = stored[path];
		return {
			path,
			name: calendarName(path),
			color: known?.color || paletteColor(index),
			show: known?.show !== false,
		};
	});
}

/**
 * The settings record to persist for `entries` — new files added, files that
 * are gone dropped. `alsoKeep` holds the entries this function knows nothing
 * about (the CalDAV collections, keyed `caldav:…`) and is carried over
 * untouched, so a vault poll can never delete a server calendar. Returns `null`
 * when `stored` already matches, so a poll that changed nothing does not rewrite
 * data.json.
 */
export function reconcileCalendarSettings(
	entries: readonly CalendarEntry[],
	stored: Record<string, CalendarSettings>,
	alsoKeep: Record<string, CalendarSettings> = {},
): Record<string, CalendarSettings> | null {
	const next: Record<string, CalendarSettings> = { ...alsoKeep };
	for (const entry of entries) next[entry.path] = { color: entry.color, show: entry.show };

	const before = Object.keys(stored);
	if (before.length === Object.keys(next).length) {
		let same = true;
		for (const path of before) {
			const a = stored[path];
			const b = next[path];
			if (!a || !b || a.color !== b.color || a.show !== b.show || a.name !== b.name) {
				same = false;
				break;
			}
		}
		if (same) return null;
	}
	return next;
}
