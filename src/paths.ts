/** Vault path rules: fuzzy ranking, and the excluded-folder helpers. */

import { normalizeFolder } from "./icsFiles";

export function hasFolder(folders: readonly string[], path: string): boolean {
	const next = normalizeFolder(path);
	if (next === "") return true;
	return folders.includes(next);
}

/** A matcher: Obsidian's `prepareFuzzySearch(query)`, or anything shaped like it. */
export type PathMatcher = (text: string) => { score: number } | null;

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
