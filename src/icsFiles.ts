/** The calendar sources: paths, entries, colours and settings reconciliation. */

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
