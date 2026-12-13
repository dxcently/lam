/**
 * Vault paths: the small rules Lam's folder and file settings share.
 *
 * Two things live here, and both are pure (no Obsidian, no vault, no DOM) so
 * they are directly testable:
 *
 *  - **fuzzy ranking** — what a suggest-as-you-type dropdown shows, best match
 *    first, over whole vault paths. The matcher itself is Obsidian's own
 *    `prepareFuzzySearch`, passed in, so this file stays framework-free;
 *  - **the excluded-folders list** — add, remove, and "is this path a folder the
 *    vault still has", which is what the settings rows are built from.
 *
 * A path is normalised by `normalizeFolder` (shared with the calendar folder
 * rules in `icsFiles.ts`): trimmed, no leading or trailing slashes, so
 * `templates`, `/templates` and `templates/` are ONE entry and not three.
 */

import { normalizeFolder } from "./icsFiles";

/**
 * True when `path` is a folder of the vault. The vault ROOT always is — Lam
 * stores it as `""` — so a calendar folder pointed at the root is a folder that
 * exists, not one that went missing.
 */
export function hasFolder(folders: readonly string[], path: string): boolean {
	const next = normalizeFolder(path);
	if (next === "") return true;
	return folders.includes(next);
}

/** A matcher: Obsidian's `prepareFuzzySearch(query)`, or anything shaped like it. */
export type PathMatcher = (text: string) => { score: number } | null;

/**
 * The paths a query matches — whole-path fuzzy, so `clap` finds
 * `02 ◇ BALTHASAR/Calendar/Personal.ics` and `bl/cal` finds it too — best match
 * first, ties in path order. An empty (or blank) query matches everything, which
 * is what a dropdown shows when the field is first focused.
 *
 * The matcher is passed in rather than imported: `prepareFuzzySearch` comes from
 * Obsidian, and this file is where the ranking rule is tested without it.
 */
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

/**
 * `list` with `folder` added, normalised and added once. An empty path adds
 * nothing (the vault root is not something to exclude), and a folder already
 * excluded — under any spelling of its path — is left as the entry it is.
 */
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
