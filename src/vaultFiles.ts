/** The vault-file plumbing the own calendar and the `.ics` sources both need. */

import { TAbstractFile, TFile, type Vault } from "obsidian";
import type LamPlugin from "./main";

/**
 * The file's mtime, via `adapter.stat` — the one signal that a `.ics` file
 * changed. `null` when the file is unreadable, which reads as "leave it be".
 */
export async function mtimeOf(plugin: LamPlugin, path: string): Promise<number | null> {
	try {
		const stat = await plugin.app.vault.adapter.stat(path);
		return stat ? stat.mtime : null;
	} catch {
		return null;
	}
}

/**
 * Move one file to the vault's TRASH — never a hard delete. `fileManager`'s
 * `trashFile` honours the user's own trash setting and `vault.trash` is the
 * documented older call; either can be missing, and then nothing is removed at
 * all, so the caller can leave the file where it is and try again next load.
 */
export async function trashPath(plugin: LamPlugin, path: string): Promise<void> {
	const file = plugin.app.vault.getAbstractFileByPath(path);
	if (!(file instanceof TFile)) throw new Error(`no such file: ${path}`);
	const manager = plugin.app.fileManager;
	if (manager && typeof manager.trashFile === "function") {
		await manager.trashFile(file);
		return;
	}
	const vault = plugin.app.vault as Vault & {
		trash?: (target: TAbstractFile, system?: boolean) => Promise<void>;
	};
	if (typeof vault.trash === "function") {
		await vault.trash(file, false);
		return;
	}
	throw new Error("this vault cannot move a file to the trash");
}

/** Remove a folder, but only once nothing at all is left in it. */
export async function removeFolderIfEmpty(plugin: LamPlugin, folder: string): Promise<void> {
	if (folder === "") return;
	const adapter = plugin.app.vault.adapter;
	try {
		const listing = await adapter.list(folder);
		if ((listing.files ?? []).length > 0 || (listing.folders ?? []).length > 0) return;
		await adapter.rmdir(folder, false);
	} catch (error) {
		// A folder that will not go is cosmetic; the events are already merged.
		console.error("Lam: could not remove the old own calendar folder", folder, error);
	}
}

/** Every `.ics` file directly inside `folder`, sorted; none when it is gone. */
export async function icsFilesIn(plugin: LamPlugin, folder: string): Promise<string[]> {
	try {
		const listing = await plugin.app.vault.adapter.list(folder);
		return [...(listing.files ?? [])].filter((path) => path.toLowerCase().endsWith(".ics")).sort();
	} catch {
		return [];
	}
}

/** Create the folder the own file lives in, when it is missing. */
export async function ensureFolder(plugin: LamPlugin, folder: string): Promise<void> {
	if (folder === "") return;
	const adapter = plugin.app.vault.adapter;
	if (await adapter.exists(folder)) return;
	try {
		await plugin.app.vault.createFolder(folder);
	} catch (error) {
		// A parent may still be missing on a fresh vault; the write below then
		// reports the real problem.
		console.error("Lam: could not create the own calendar folder", folder, error);
	}
}
