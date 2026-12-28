/** The calendar sources: paths, entries, colours and settings reconciliation. */

import type { CalendarSettings } from "./types";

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

/** The first palette colour not in `used`; with none left, the nth one again. */
export function unusedColor(used: ReadonlySet<string>, index: number): string {
	return PALETTE.find((color) => !used.has(color)) ?? paletteColor(index);
}

/** Every colour the stored calendars wear. */
export function usedColors(stored: Record<string, CalendarSettings>): Set<string> {
	return new Set(Object.values(stored).map((calendar) => calendar.color).filter((color) => color !== ""));
}

/** Palette colours two calendars share, taken apart: the first keeps it, a later one
 *  gets an unused colour. A colour from outside the palette was picked by hand, so
 *  it is left alone. */
export function separateColors(stored: Record<string, CalendarSettings>): Record<string, CalendarSettings> {
	const used = usedColors(stored);
	const seen = new Set<string>();
	const next: Record<string, CalendarSettings> = {};
	for (const [key, calendar] of Object.entries(stored)) {
		const free = PALETTE.find((color) => !used.has(color));
		if (seen.has(calendar.color) && PALETTE.includes(calendar.color) && free !== undefined) {
			next[key] = { ...calendar, color: free };
			used.add(free);
		} else {
			next[key] = calendar;
		}
		seen.add(next[key].color);
	}
	return next;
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

/** The sources to read: what is stored, or the legacy folder plus files. Empty by default. */
export function readSources(rawSources: unknown, calendarFolder: unknown, extraFiles: unknown): string[] {
	const legacyFolder =
		typeof calendarFolder === "string" && calendarFolder.trim() !== "" ? [calendarFolder] : [];
	const listed: unknown[] = Array.isArray(rawSources)
		? rawSources
		: [...legacyFolder, ...(Array.isArray(extraFiles) ? extraFiles : [])];

	const out: string[] = [];
	for (const value of listed) {
		const source = cleanSource(value);
		if (source === null || out.includes(source)) continue;
		out.push(source);
	}
	return out;
}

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

export function calendarEntries(
	vaultPaths: readonly string[],
	sources: readonly string[],
	stored: Record<string, CalendarSettings>,
	exclude: readonly string[] = [],
): CalendarEntry[] {
	const used = usedColors(stored);
	return calendarPaths(sources, vaultPaths, exclude).map((path, index) => {
		const known = stored[path];
		const color = known?.color || unusedColor(used, index);
		used.add(color);
		return {
			path,
			name: calendarName(path),
			color,
			show: known?.show !== false,
		};
	});
}

/** True when Lam already reads `path`: a file source, or one directly inside a folder source. */
export function isCoveredCalendar(path: string, sources: readonly string[]): boolean {
	return sources.some((source) => (isSourceFile(source) ? source === path : isCalendarFile(path, source)));
}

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

export function reconcileCalendarSettings(
	entries: readonly CalendarEntry[],
	stored: Record<string, CalendarSettings>,
	alsoKeep: Record<string, CalendarSettings> = {},
): Record<string, CalendarSettings> | null {
	const next: Record<string, CalendarSettings> = { ...alsoKeep };
	for (const entry of entries) {
		const known = stored[entry.path];
		next[entry.path] = {
			color: entry.color,
			show: entry.show,
			// A new entry stores no flag at all: off unless a stored `true`, never inferred.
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
