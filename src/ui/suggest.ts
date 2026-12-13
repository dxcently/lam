/** The shared vault-path picker, for folders and for `.ics` files. */

import { AbstractInputSuggest, FuzzySuggestModal, prepareFuzzySearch, TFolder, type App } from "obsidian";
import { rankPaths } from "../paths";

/** What a picker offers: the vault's folders, or its `.ics` files and folders. */
export type PathKind = "folder" | "ics" | "icsFile";

/** Every folder in the vault, sorted by path; the root ("/") is left out. */
export function vaultFolders(app: App): string[] {
	return app.vault
		.getAllLoadedFiles()
		.filter((file): file is TFolder => file instanceof TFolder && file.path !== "/")
		.map((folder) => folder.path)
		.sort((a, b) => a.localeCompare(b));
}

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

export async function pathItems(app: App, kind: PathKind): Promise<string[]> {
	if (kind === "folder") return vaultFolders(app);
	const files = await vaultIcsFiles(app);
	const items = kind === "icsFile" ? files : [...files, ...vaultFolders(app)];
	return items.sort((a, b) => a.localeCompare(b));
}

/** What one `PathSuggest` offers and what it does with a pick. */
export interface PathSuggestOptions {
	items: () => readonly string[] | Promise<readonly string[]>;
	/** The pick: fill and save a setting, add a file to a list, … */
	onPick: (path: string) => void | Promise<void>;
}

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
