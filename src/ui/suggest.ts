/**
 * How Lam asks for a path: one shared picker, for folders and for `.ics` files.
 *
 * Every place Lam needs a vault path — the calendar folder, the own calendar
 * folder, the additional calendar files and the excluded folders — offers the
 * SAME two ways to give it, and `pathPicker` in `settings.ts` builds both on one
 * Setting row:
 *
 *  - **type** — a text field with Obsidian's own `AbstractInputSuggest`: the
 *    dropdown fuzzy-matches the WHOLE path through `prepareFuzzySearch`, best
 *    score first, showing full vault paths, so `clap` finds
 *    `02 ◇ BALTHASAR/Calendar/Personal.ics`;
 *  - **browse** — a small "Browse" button that opens Obsidian's own
 *    `FuzzySuggestModal` over the same items, for when typing a long path is
 *    worse than picking it.
 *
 * The two lists this module offers are `vaultFolders` and `vaultIcsFiles`; the
 * `.ics` picker offers both, because picking a folder there means "every `.ics`
 * file directly inside it". Nothing here paints anything: the field is
 * Obsidian's `Setting.addText`, and the popover and modal are Obsidian's own.
 */

import { AbstractInputSuggest, FuzzySuggestModal, prepareFuzzySearch, TFolder, type App } from "obsidian";
import { rankPaths } from "../paths";

/** What a picker offers: the vault's folders, or its `.ics` files and folders. */
/**
 * What a path picker offers: the vault's FOLDERS (`folder`), its `.ics` files AND
 * folders (`ics` — a calendar SOURCE may be either), or only its `.ics` FILES
 * (`icsFile`, 0.6.17 — Lam's own calendar is one file, never a folder).
 */
export type PathKind = "folder" | "ics" | "icsFile";

/** Every folder in the vault, sorted by path; the root ("/") is left out. */
export function vaultFolders(app: App): string[] {
	return app.vault
		.getAllLoadedFiles()
		.filter((file): file is TFolder => file instanceof TFolder && file.path !== "/")
		.map((folder) => folder.path)
		.sort((a, b) => a.localeCompare(b));
}

/**
 * Every `.ics` file in the vault, anywhere in it, sorted by path.
 *
 * The vault's own file index is the normal answer. A non-Markdown file may never
 * be indexed, though (the same reason the `.ics` watcher polls mtimes), so when
 * the index knows of no `.ics` file at all the folders are walked on disk with
 * `adapter.list` instead.
 */
export async function vaultIcsFiles(app: App): Promise<string[]> {
	const indexed = app.vault
		.getFiles()
		.map((file) => file.path)
		.filter(isIcsPath)
		.sort((a, b) => a.localeCompare(b));
	if (indexed.length > 0) return indexed;
	return (await walkForIcs(app)).sort((a, b) => a.localeCompare(b));
}

/** True for a path naming an `.ics` file. */
export function isIcsPath(path: string): boolean {
	return path.toLowerCase().endsWith(".ics");
}

/** Walk the vault on disk, collecting `.ics` files — the file index's fallback. */
async function walkForIcs(app: App, folder = "/"): Promise<string[]> {
	let listing: { files: string[]; folders: string[] };
	try {
		listing = await app.vault.adapter.list(folder);
	} catch {
		return [];
	}
	const out: string[] = [];
	for (const file of listing.files) if (isIcsPath(file)) out.push(file.replace(/^\/+/, ""));
	for (const sub of listing.folders) out.push(...(await walkForIcs(app, sub)));
	return out;
}

/**
 * Everything a picker of `kind` offers, sorted by path: the vault's folders
 * (`folder`), its `.ics` files AND folders (`ics` — picking a folder there means
 * every `.ics` file directly inside it), or its `.ics` files alone (`icsFile`).
 */
export async function pathItems(app: App, kind: PathKind): Promise<string[]> {
	if (kind === "folder") return vaultFolders(app);
	const files = await vaultIcsFiles(app);
	const items = kind === "icsFile" ? files : [...files, ...vaultFolders(app)];
	return items.sort((a, b) => a.localeCompare(b));
}

/** What one `PathSuggest` offers and what it does with a pick. */
export interface PathSuggestOptions {
	/**
	 * The paths to offer. Read again for every keystroke, so the list may follow
	 * the vault (and may be async, for the `.ics` walk).
	 */
	items: () => readonly string[] | Promise<readonly string[]>;
	/** The pick: fill and save a setting, add a file to a list, … */
	onPick: (path: string) => void | Promise<void>;
}

/**
 * Obsidian's fuzzy suggest over a list of vault paths, attached to a text input.
 * The whole path is matched, so a query can be the tail of it (`balt/pers`) as
 * easily as the head, and the full path is what the dropdown shows and fills in.
 */
export class PathSuggest extends AbstractInputSuggest<string> {
	private readonly options: PathSuggestOptions;

	constructor(app: App, inputEl: HTMLInputElement, options: PathSuggestOptions) {
		super(app, inputEl);
		this.options = options;
	}

	protected async getSuggestions(query: string): Promise<string[]> {
		return rankPaths(await this.options.items(), query, prepareFuzzySearch(query));
	}

	renderSuggestion(path: string, el: HTMLElement): void {
		el.setText(path);
	}

	selectSuggestion(path: string, _evt: MouseEvent | KeyboardEvent): void {
		this.setValue(path);
		void this.options.onPick(path);
		this.close();
	}
}

/** Obsidian's fuzzy picker over the same items, for the "Browse" button. */
export class PathPickerModal extends FuzzySuggestModal<string> {
	private readonly items: readonly string[];
	private readonly onPick: (path: string) => void;

	constructor(app: App, items: readonly string[], placeholder: string, onPick: (path: string) => void) {
		super(app);
		this.items = items;
		this.onPick = onPick;
		this.setPlaceholder(placeholder);
		this.emptyStateText = "Nothing in the vault matches.";
	}

	getItems(): string[] {
		return [...this.items];
	}

	getItemText(item: string): string {
		return item;
	}

	onChooseItem(item: string): void {
		this.onPick(item);
	}
}
