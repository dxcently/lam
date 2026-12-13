/**
 * The calendar sources — the whole read-only half of what Lam shows.
 *
 * A SOURCE is one vault path, and there are two kinds (0.6.16 merged the old
 * "Calendar folder" + "Additional calendar files" pair into this one list):
 *
 *  - a FOLDER: every `.ics` file directly inside it is one calendar; a subfolder
 *    is ignored, so two calendars in different subfolders never share a name;
 *  - a single `.ics` FILE anywhere in the vault: one more read-only calendar.
 *
 * Several folders may be listed, in any order, mixed with files. An `.ics` file
 * reached twice — in a listed folder and also listed on its own — is ONE
 * calendar: `calendarPaths` de-duplicates by path and keeps the first position,
 * which is also the order the palette hands its colours out in.
 *
 * Pure: which files count, what a calendar is called, whether a path is already
 * covered, and the migration from 0.6.15's two settings — so all of it is
 * testable without a vault. Reading, stat-polling and watching live in `main.ts`,
 * because they need `app.vault.adapter`.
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

/** True when a SOURCE names a single `.ics` file rather than a folder. */
export function isSourceFile(source: string): boolean {
	return source.toLowerCase().endsWith(ICS_EXTENSION);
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

/* ------------------------------------------------------------------ */
/* The source list                                                     */
/* ------------------------------------------------------------------ */

/** One source as stored: a folder path, or an `.ics` file path. `null` for nothing usable. */
function cleanSource(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim().replace(/\\/g, "/");
	if (trimmed === "") return null;
	return isSourceFile(trimmed) ? trimmed : normalizeFolder(trimmed);
}

/**
 * The stored source list, migrating a 0.6.15 vault on the way in: that version
 * kept the calendar folder in `calendarFolder` and the hand-picked `.ics` files
 * in `extraFiles`. The folder becomes the FIRST entry (an empty one becomes the
 * default folder, exactly as 0.6.15 read it) and the additional files follow, in
 * the order they were chosen — so nothing the user configured is lost, and the
 * colours stored per file path still apply. A vault with no source at all gets
 * the default folder, which is what an install has always started from.
 */
export function readSources(rawSources: unknown, calendarFolder: unknown, extraFiles: unknown): string[] {
	const listed: unknown[] = Array.isArray(rawSources)
		? rawSources
		: [
				typeof calendarFolder === "string" && calendarFolder.trim() !== ""
					? calendarFolder
					: DEFAULT_CALENDAR_FOLDER,
				...(Array.isArray(extraFiles) ? extraFiles : []),
			];

	const out: string[] = [];
	for (const value of listed) {
		const source = cleanSource(value);
		if (source === null || out.includes(source)) continue;
		out.push(source);
	}
	return out.length > 0 ? out : [DEFAULT_CALENDAR_FOLDER];
}

/**
 * Every `.ics` file the sources cover right now, in source order: a file source
 * contributes itself (while it still exists), a folder source its own `.ics`
 * files by path. A path covered twice appears once, at its first position.
 *
 * `exclude` is what is never one of them. Since 0.6.17 that is Lam's OWN calendar
 * file: the user may put it inside a source folder, and it must still be Lam's to
 * write rather than a read-only calendar — one that would otherwise be read twice
 * and offered as somebody else's file.
 */
export function calendarPaths(
	sources: readonly string[],
	vaultPaths: readonly string[],
	exclude: readonly string[] = [],
): string[] {
	const present = new Set(vaultPaths);
	const skip = new Set(exclude);
	const seen = new Set<string>();
	const out: string[] = [];
	for (const source of sources) {
		const files = isSourceFile(source)
			? present.has(source)
				? [source]
				: []
			: listIcsFiles(vaultPaths, source);
		for (const path of files) {
			if (seen.has(path) || skip.has(path)) continue;
			seen.add(path);
			out.push(path);
		}
	}
	return out;
}

/**
 * The calendars on disk right now, each with the settings already stored for it,
 * in source order. A file seen for the first time gets the next palette colour
 * and starts shown; the key order of `stored` never decides anything. `exclude`
 * is passed straight to `calendarPaths` — Lam's own calendar file, when it lives
 * inside a source folder.
 */
export function calendarEntries(
	vaultPaths: readonly string[],
	sources: readonly string[],
	stored: Record<string, CalendarSettings>,
	exclude: readonly string[] = [],
): CalendarEntry[] {
	return calendarPaths(sources, vaultPaths, exclude).map((path, index) => {
		const known = stored[path];
		return {
			path,
			name: calendarName(path),
			color: known?.color || paletteColor(index),
			show: known?.show !== false,
		};
	});
}

/** True when Lam already reads `path`: a file source, or one directly inside a folder source. */
export function isCoveredCalendar(path: string, sources: readonly string[]): boolean {
	return sources.some((source) => (isSourceFile(source) ? source === path : isCalendarFile(path, source)));
}

/**
 * What adding `path` to the source list adds: the `.ics` file itself, or the
 * folder (NOT its files one by one). `null` when the vault has no such thing, or
 * when the list already covers it — a typo must not become a "(missing)" row and
 * a folder added twice must not double its calendars.
 */
export function sourceToAdd(
	path: string,
	vaultPaths: readonly string[],
	folders: readonly string[],
): string | null {
	const source = cleanSource(path);
	if (source === null) return null;
	if (isSourceFile(source)) return vaultPaths.includes(source) ? source : null;
	return folders.includes(source) ? source : null;
}

/**
 * The settings record to persist for `entries` — new files added, files that
 * are gone dropped. `alsoKeep` holds the entries this function knows nothing
 * about (the CalDAV collections, keyed `caldav:…`, and Lam's own two) and is
 * carried over untouched, so a vault poll can never delete a server calendar.
 * Returns `null` when `stored` already matches, so a poll that changed nothing
 * does not rewrite data.json.
 */
export function reconcileCalendarSettings(
	entries: readonly CalendarEntry[],
	stored: Record<string, CalendarSettings>,
	alsoKeep: Record<string, CalendarSettings> = {},
): Record<string, CalendarSettings> | null {
	const next: Record<string, CalendarSettings> = { ...alsoKeep };
	for (const entry of entries) {
		// Colour and show are this function's to decide; every OTHER flag a row
		// carries is the user's, and is carried over rather than flattened away —
		// "Events are deadlines" (0.6.17) is one of those, and a poll that rebuilt
		// the entry without it would switch it off behind the user's back.
		const known = stored[entry.path];
		next[entry.path] = {
			color: entry.color,
			show: entry.show,
			...(known?.deadline === true ? { deadline: true } : {}),
		};
	}

	const before = Object.keys(stored);
	if (before.length === Object.keys(next).length) {
		let same = true;
		for (const path of before) {
			const a = stored[path];
			const b = next[path];
			if (
				!a ||
				!b ||
				a.color !== b.color ||
				a.show !== b.show ||
				a.name !== b.name ||
				(a.deadline === true) !== (b.deadline === true)
			) {
				same = false;
				break;
			}
		}
		if (same) return null;
	}
	return next;
}
