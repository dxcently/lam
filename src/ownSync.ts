/** Lam's own calendar: the one `.ics` file Lam reads, writes, migrates and merges. */

import { Notice } from "obsidian";
import { formatLocalDateTime, parseLocalDateTime, todayYmd } from "./dates";
import { IcsCalendar } from "./ics";
import {
	conflictCopyKind,
	createEventIcs,
	folderOf,
	isLamCalendar,
	mergeOwnCalendars,
	newUid,
	ownFilePath,
	ownFolderFrom,
	parseOwnCalendar,
	removeOwnEvent,
	upsertOwnEvent,
	type OwnEventDraft,
} from "./own";
import * as vaultFiles from "./vaultFiles";
import type { CalendarEvent, EventSeed } from "./types";
import type { FormTarget } from "./ui/eventForm";
import type LamPlugin from "./main";

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** What the own calendar is written to before being renamed into place. */
const OWN_TEMP_SUFFIX = ".tmp";

const CONFLICT_COPY_FRESH_MS = 24 * 60 * 60 * 1000;

/** How often the own file's folder may be listed looking for a conflict copy. */
const CONFLICT_SCAN_MS = 30_000;

export interface OwnFile {
	path: string;
	mtime: number;
	source: string;
	calendar: IcsCalendar | null;
	drafts: Map<string, OwnEventDraft>;
}

/** The vault path of Lam's own calendar file — the one it writes. */
export function ownCalendarPath(plugin: LamPlugin): string {
	return ownFilePath(plugin.settings.ownCalendarFile);
}

/** The vault's name, for the `obsidian://open?vault=…` links in event files. */
export function vaultName(plugin: LamPlugin): string {
	return plugin.app.vault.getName();
}

export async function readOwnSource(plugin: LamPlugin): Promise<string> {
	try {
		return await plugin.app.vault.adapter.read(ownCalendarPath(plugin));
	} catch {
		return "";
	}
}

/** Read the own file with both parses: what to show, and what to edit. */
async function readOwnFile(plugin: LamPlugin, path: string, mtime: number): Promise<OwnFile> {
	let source = "";
	try {
		source = await plugin.app.vault.adapter.read(path);
	} catch (error) {
		console.error("Lam: could not read the own calendar", path, error);
	}
	const drafts = new Map<string, OwnEventDraft>();
	for (const entry of parseOwnCalendar(source).entries) {
		if (entry.draft !== null && entry.uid !== "") drafts.set(entry.uid, entry.draft);
	}
	return { path, mtime, source, calendar: IcsCalendar.parse(source), drafts };
}

export async function syncOwnFile(plugin: LamPlugin, path: string, force: boolean): Promise<boolean> {
	const mtime = await vaultFiles.mtimeOf(plugin, path);
	if (mtime === null) {
		const had = plugin.ownFile !== null;
		plugin.ownFile = null;
		return had;
	}
	const known = plugin.ownFile;
	if (!force && known && known.path === path && known.mtime === mtime) return false;
	plugin.ownFile = await readOwnFile(plugin, path, mtime);
	return true;
}

/** One own event as the file has it right now; `null` when it is gone. */
export async function readOwnDraft(plugin: LamPlugin, uid: string): Promise<OwnEventDraft | null> {
	const source = await readOwnSource(plugin);
	if (source === "") return null;
	const entry = parseOwnCalendar(source).entries.find((candidate) => candidate.uid === uid);
	return entry?.draft ?? null;
}

// Write to a non-`.ics` temp file and rename it into place, so a sync tool never
// sees half a calendar.
export async function writeOwnBody(plugin: LamPlugin, body: string): Promise<void> {
	const path = ownCalendarPath(plugin);
	await vaultFiles.ensureFolder(plugin, folderOf(path));
	const adapter = plugin.app.vault.adapter;
	const temp = `${path}${OWN_TEMP_SUFFIX}`;
	try {
		await adapter.write(temp, body);
		await adapter.rename(temp, path);
		return;
	} catch (error) {
		console.error("Lam: could not write the own calendar atomically", error);
		try {
			await adapter.remove(temp);
		} catch {
			// Nothing to clean up: the write below is what matters.
		}
	}
	await adapter.write(path, body);
}

export async function migrateOwnCalendar(plugin: LamPlugin, ownPath: string): Promise<void> {
	if (plugin.settings.ownMigrated === true) return;
	const folder = ownFolderFrom(plugin.settings.sources, plugin.settings.ownCalendarFolder);

	const paths = await vaultFiles.icsFilesIn(plugin, folder);
	const bodies: string[] = [];
	const merged: string[] = [];
	for (const path of paths) {
		// The own FILE may itself live in that folder (an old setting pointed at
		// it): merging it into itself is harmless, but it must not be trashed.
		if (path === ownPath) continue;
		let source = "";
		try {
			source = await plugin.app.vault.adapter.read(path);
		} catch {
			continue;
		}
		if (!isLamCalendar(source)) continue;
		bodies.push(source);
		merged.push(path);
	}

	// Nothing to migrate (a fresh install, or one that never used the folder):
	// record it and forget the old setting.
	if (bodies.length === 0) {
		await finishOwnMigration(plugin);
		return;
	}

	const base = await readOwnSource(plugin);
	const result = mergeOwnCalendars(base, bodies);
	try {
		if (result.body !== base) await writeOwnBody(plugin, result.body);
		for (const path of merged) await vaultFiles.trashPath(plugin, path);
		await vaultFiles.removeFolderIfEmpty(plugin, folder);
	} catch (error) {
		console.error("Lam: could not migrate the old own calendar folder", folder, error);
		return;
	}
	await finishOwnMigration(plugin);
}

async function finishOwnMigration(plugin: LamPlugin): Promise<void> {
	plugin.settings.ownMigrated = true;
	plugin.settings.ownCalendarFolder = "";
	await plugin.saveData(plugin.settings);
}

export async function mergeOwnConflicts(plugin: LamPlugin, ownPath: string): Promise<void> {
	const now = Date.now();
	if (!plugin.conflictScanWanted && now - plugin.lastConflictScan < CONFLICT_SCAN_MS) return;
	plugin.conflictScanWanted = false;
	plugin.lastConflictScan = now;

	const folder = folderOf(ownPath);
	const paths = (await vaultFiles.icsFilesIn(plugin, folder)).filter((path) => conflictCopyKind(path, ownPath) !== null);
	if (paths.length === 0) return;

	let base = await readOwnSource(plugin);
	const ownUids = new Set(parseOwnCalendar(base).entries.map((entry) => entry.uid));
	let total = 0;
	let changed = false;

	for (const path of paths) {
		let source = "";
		try {
			source = await plugin.app.vault.adapter.read(path);
		} catch {
			continue;
		}
		const copy = parseOwnCalendar(source);
		if (copy.root === null) continue;
		if (copy.entries.length === 0) continue;
		if (conflictCopyKind(path, ownPath) === "numbered") {
			const shared = copy.entries.some((entry) => ownUids.has(entry.uid));
			const mtime = await vaultFiles.mtimeOf(plugin, path);
			const fresh = mtime !== null && Date.now() - mtime < CONFLICT_COPY_FRESH_MS;
			if (!copy.lam || (!shared && !fresh)) continue;
		}

		const result = mergeOwnCalendars(base, [source]);
		if (result.body !== base) {
			try {
				await writeOwnBody(plugin, result.body);
			} catch (error) {
				console.error("Lam: could not merge a sync conflict into the own calendar", path, error);
				continue;
			}
			base = result.body;
			for (const entry of copy.entries) ownUids.add(entry.uid);
			changed = true;
		}
		try {
			await vaultFiles.trashPath(plugin, path);
		} catch (error) {
			// The events ARE merged; a copy that will not move is left for next time.
			console.error("Lam: could not move a merged conflict copy to the trash", path, error);
			continue;
		}
		total += result.merged;
	}

	if (changed) plugin.invalidateEvents();
	if (total > 0) {
		new Notice(`Lam merged a sync conflict (${total} event${total === 1 ? "" : "s"})`);
	}
}

/** A blank draft for a new event at `seed` — what the "+" starts from. */
export function newDraft(plugin: LamPlugin, seed: EventSeed): OwnEventDraft {
	const day = seed.day === "" ? todayYmd() : seed.day;
	const uid = newUid();
	const base = { uid, title: "", location: "", description: "", notes: [], recurring: false };
	if (seed.allDay) return { ...base, allDay: true, start: day, end: day };

	// A timed event starts at the hour it was asked for and lasts an hour.
	const start = parseLocalDateTime(`${day}T${seed.time ?? "09:00"}`) ?? new Date();
	const end = new Date(start.getTime() + 3600_000);
	return {
		...base,
		allDay: false,
		start: formatLocalDateTime(start),
		end: formatLocalDateTime(end),
	};
}

export async function deleteOwnEvent(plugin: LamPlugin, event: CalendarEvent): Promise<void> {
	const source = await readOwnSource(plugin);
	const body = source === "" ? null : removeOwnEvent(source, event.uid);
	if (body === null) {
		new Notice("Lam: that event is already gone.");
		await plugin.syncCalendars(true);
		return;
	}
	try {
		await writeOwnBody(plugin, body);
	} catch (error) {
		new Notice(`Lam: could not delete the event — ${message(error)}`);
		return;
	}
	await plugin.syncCalendars(true);
	plugin.schedulePublish();
}

export async function saveOwnEvent(
	plugin: LamPlugin,
	draft: OwnEventDraft,
	existing: FormTarget | null,
): Promise<void> {
	void existing;
	const source = await readOwnSource(plugin);
	const body =
		source.trim() === ""
			? createEventIcs(draft, vaultName(plugin))
			: upsertOwnEvent(source, draft, vaultName(plugin));
	await writeOwnBody(plugin, body);
	await plugin.syncCalendars(true);
	plugin.schedulePublish();
}
