/** Vault path rules: fuzzy ranking, and the excluded folders-and-notes helpers. */

import { normalizeFolder } from "./icsFiles";

export function hasFolder(folders: readonly string[], path: string): boolean {
	const next = normalizeFolder(path);
	if (next === "") return true;
	return folders.includes(next);
}

/** A matcher: Obsidian's `prepareFuzzySearch(query)`, or anything shaped like it. */
type PathMatcher = (text: string) => { score: number } | null;

export function rankPaths(paths: readonly string[], query: string, match: PathMatcher): string[] {
	if (query.trim() === "") return [...paths];
	const hits: { path: string; score: number }[] = [];
	for (const path of paths) {
		const hit = match(path);
		if (hit) hits.push({ path, score: hit.score });
	}
	hits.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
	return hits.map((hit) => hit.path);
}

/** True when a stored entry excludes `path` — the note itself, or anything
 *  inside the folder it names. A note merely sharing a folder's prefix is not
 *  excluded, and the slashes around a stored entry are ignored. */
export function isExcludedPath(path: string, entries: readonly string[]): boolean {
	const target = path.replace(/^\/+/, "");
	for (const entry of entries) {
		const excluded = normalizeFolder(entry);
		if (excluded === "") continue;
		if (target === excluded || target.startsWith(`${excluded}/`)) return true;
	}
	return false;
}

export function addExcludedFolder(list: readonly string[], folder: string): string[] {
	const next = normalizeFolder(folder);
	if (next === "") return [...list];
	if (list.some((item) => normalizeFolder(item) === next)) return [...list];
	return [...list, next];
}

/** `list` without `folder`; every stored spelling of that path matches. */
export function removeExcludedFolder(list: readonly string[], folder: string): string[] {
	const next = normalizeFolder(folder);
	return list.filter((item) => normalizeFolder(item) !== next);
}
