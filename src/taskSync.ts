/** The vault's Obsidian Tasks lines: parsing them, ticking them, indexing them. */

import { Notice, TFile, type OpenViewState } from "obsidian";
import { addMonths, firstOfMonth, lastOfMonth, monthKey, todayYmd } from "./dates";
import { buildTaskIndex } from "./model";
import { isDoneType, nextSymbol, normaliseStatuses, statusOf } from "./statuses";
import { tasksShown } from "./sources";
import { makeTask, setStatusChar, statusChar, toggleTaskLine } from "./tasks";
import type { TaskInstance, TaskStatus, VaultTask } from "./types";
import type LamPlugin from "./main";

/** How far either side of today's month the one task index reaches. */
const TASK_INDEX_MONTHS = 24;

/** What the task index answers while the Tasks calendar is hidden. */
const NO_TASKS: Map<string, TaskInstance[]> = new Map();

/** Where the user's status table is read from when the plugin is not reachable. */
const TASKS_DATA_PATH = (configDir: string): string => `${configDir}/plugins/obsidian-tasks-plugin/data.json`;

/** The slice of the Tasks plugin's API this plugin uses. */
interface TasksApi {
	executeToggleTaskDoneCommand(line: string, path: string): string;
}

export interface FileTasks {
	mtime: number;
	tasks: VaultTask[];
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Rebuild the task list now (settings changes, file events). */
export async function rebuildTasksNow(plugin: LamPlugin): Promise<void> {
	await rebuildTasks(plugin);
}

export async function rebuildTasks(plugin: LamPlugin): Promise<void> {
	const excluded = plugin.settings.excludedFolders;
	const seen = new Set<string>();
	const tasks: VaultTask[] = [];

	for (const file of plugin.app.vault.getMarkdownFiles()) {
		if (isExcluded(file.path, excluded)) continue;
		const cache = plugin.app.metadataCache.getFileCache(file);
		const listItems = cache?.listItems;
		if (!listItems || !listItems.some((item) => item.task)) {
			plugin.fileTasks.delete(file.path);
			continue;
		}
		seen.add(file.path);

		const known = plugin.fileTasks.get(file.path);
		if (known && known.mtime === file.stat.mtime) {
			tasks.push(...known.tasks);
			continue;
		}

		let content: string;
		try {
			content = await plugin.app.vault.cachedRead(file);
		} catch {
			continue;
		}
		const parsed: VaultTask[] = [];
		const lines = content.split("\n");
		for (const item of listItems) {
			if (!item.task) continue;
			const lineNo = item.position.start.line;
			const task = makeTask(file.path, lineNo, lines[lineNo] ?? "", plugin.statuses);
			if (task) parsed.push(task);
		}
		plugin.fileTasks.set(file.path, { mtime: file.stat.mtime, tasks: parsed });
		tasks.push(...parsed);
	}

	for (const path of Array.from(plugin.fileTasks.keys())) {
		if (!seen.has(path)) plugin.fileTasks.delete(path);
	}

	plugin.tasks = tasks;
	// The task list changed, so the shared index must be rebuilt on demand...
	plugin.taskIndexCache = null;
	// ...and so does the published set: a task ticked, re-dated or deleted is a
	// `PUT` or a `DELETE` on the next round (debounced like any other change).
	plugin.schedulePublish();
}

export function scheduleTaskRebuild(plugin: LamPlugin): void {
	if (plugin.rebuildTimer !== null) window.clearTimeout(plugin.rebuildTimer);
	plugin.rebuildTimer = window.setTimeout(() => {
		plugin.rebuildTimer = null;
		void rebuildTasks(plugin).then(() => plugin.renderViews());
	}, 300);
}

/** The Tasks plugin's API, when it is installed and enabled. */
function tasksApi(plugin: LamPlugin): TasksApi | null {
	const plugins = (plugin.app as unknown as { plugins?: { plugins: Record<string, unknown> } }).plugins;
	const tasksPlugin = plugins?.plugins?.["obsidian-tasks-plugin"] as { apiV1?: TasksApi } | undefined;
	const api = tasksPlugin?.apiV1;
	return api && typeof api.executeToggleTaskDoneCommand === "function" ? api : null;
}

/**
 * The status table in force — the user's Tasks statuses, or Tasks' own
 * defaults when nothing could be read. The row renderer draws its
 * right-click menu from this, in this order.
 */
export function taskStatuses(plugin: LamPlugin): TaskStatus[] {
	return plugin.statuses;
}


/** The one task index: built for today's window, reused by every view. */
export function taskIndex(plugin: LamPlugin): Map<string, TaskInstance[]> {
	if (!tasksShown(plugin.settings.calendars)) return NO_TASKS;
	const today = todayYmd();
	if (!plugin.taskIndexCache || plugin.taskIndexDay !== today) {
		const month = monthKey(today);
		plugin.taskIndexCache = buildTaskIndex(plugin.tasks, {
			showDone: plugin.settings.showDone,
			overdueOnToday: plugin.settings.overdueOnToday,
			warningDays: plugin.settings.deadlineWarningDays,
			today,
			horizonFrom: firstOfMonth(addMonths(month, -TASK_INDEX_MONTHS)),
			horizonTo: lastOfMonth(addMonths(month, TASK_INDEX_MONTHS)),
		});
		plugin.taskIndexDay = today;
	}
	return plugin.taskIndexCache;
}


/** The running Tasks plugin's `statusSettings`, when it is reachable. */
function tasksPluginStatusSettings(plugin: LamPlugin): unknown {
	const plugins = (plugin.app as unknown as { plugins?: { plugins: Record<string, unknown> } }).plugins;
	const tasksPlugin = plugins?.plugins?.["obsidian-tasks-plugin"] as
		| { settings?: { statusSettings?: unknown } }
		| undefined;
	return tasksPlugin?.settings?.statusSettings;
}

/** `statusSettings` as the Tasks plugin has it on disk. */
async function statusSettingsFromDisk(plugin: LamPlugin): Promise<unknown> {
	try {
		const text = await plugin.app.vault.adapter.read(TASKS_DATA_PATH(plugin.app.vault.configDir));
		const data = JSON.parse(text) as { statusSettings?: unknown } | null;
		return data?.statusSettings;
	} catch {
		// No Tasks, an unreadable file or invalid JSON: the defaults stand.
		return undefined;
	}
}

/**
 * Read the status table again — from the running Tasks plugin when it is
 * enabled, otherwise from its `data.json`, otherwise Tasks' defaults.
 *
 * Called on load and on the 30 s tick (a cheap `stat` unless the file moved),
 * so a status added, renamed or deleted in Tasks is picked up without a
 * reload. When the table actually changes the cached task lines are dropped
 * and re-parsed, because every status character in them was read through the
 * OLD table.
 *
 * `rebuild` is false on load: the caller is about to parse every note anyway.
 * Answers `true` when the table changed.
 */
export async function refreshStatuses(plugin: LamPlugin, rebuild: boolean): Promise<boolean> {
	let raw = tasksPluginStatusSettings(plugin);
	if (raw === undefined) {
		const path = TASKS_DATA_PATH(plugin.app.vault.configDir);
		let mtime = -1;
		try {
			mtime = (await plugin.app.vault.adapter.stat(path))?.mtime ?? -1;
		} catch {
			mtime = -1;
		}
		// The file has not moved since the last read: nothing to do.
		if (mtime !== -1 && mtime === plugin.statusesMtime) return false;
		plugin.statusesMtime = mtime;
		raw = mtime === -1 ? undefined : await statusSettingsFromDisk(plugin);
	}

	const next = normaliseStatuses(raw);
	if (sameStatuses(next, plugin.statuses)) return false;

	plugin.statuses = next;
	// Every cached line was parsed against the old table.
	plugin.fileTasks.clear();
	plugin.taskIndexCache = null;
	if (rebuild) {
		await rebuildTasks(plugin);
		plugin.renderViews();
	}
	return true;
}

/**
 * Put one status on a task's line — what the row's menu does.
 *
 * Choosing a DONE-type status goes through the Tasks toggle when that toggle
 * is what lands there (so recurrence and the ✅ date happen, exactly as a tap
 * does), and otherwise writes the character directly: the toggle command
 * steps the user's cycle and cannot be aimed at an arbitrary status. Every
 * other status replaces only the checkbox character.
 */
export async function setTaskStatus(plugin: LamPlugin, task: VaultTask, symbol: string): Promise<void> {
	const file = plugin.app.vault.getAbstractFileByPath(task.file);
	if (!(file instanceof TFile)) {
		new Notice("Lam: the note holding this task no longer exists.");
		return;
	}

	const api = tasksApi(plugin);
	const current = statusChar(task.raw) ?? " ";
	const targetsDone = isDoneType(statusOf(plugin.statuses, symbol).type);
	// The toggle steps one place along the user's cycle; it is the right tool
	// only when that step is the status asked for.
	const viaToggle = api !== null && targetsDone && sameSymbol(nextSymbol(plugin.statuses, current), symbol);

	let failure: string | null = null;
	await plugin.app.vault.process(file, (data) => {
		const lines = data.split("\n");
		const index = findTaskLine(lines, task);
		if (index < 0) {
			failure = "Lam: that task line has changed — re-open the task from the note.";
			return data;
		}
		if (viaToggle && api) {
			try {
				// Recurrence: completing a repeating task returns the line plus
				// the next one, so the command's answer is written verbatim.
				lines[index] = api.executeToggleTaskDoneCommand(lines[index], task.file);
			} catch (error) {
				failure = `Lam: the Tasks plugin refused the toggle — ${message(error)}`;
				return data;
			}
		} else {
			const written = setStatusChar(lines[index], symbol);
			if (written === null) {
				failure = "Lam: that line is no longer a task.";
				return data;
			}
			lines[index] = written;
		}
		return lines.join("\n");
	});

	if (failure) {
		new Notice(failure);
		return;
	}
	plugin.fileTasks.delete(file.path);
	await rebuildTasks(plugin);
	plugin.renderViews();
}

/**
 * Tick or untick a task in its own note. The line is re-verified before the
 * write: if the file changed underneath us the task is re-found by its exact
 * text, and failing that the write is abandoned with a notice.
 */
export async function toggleTask(plugin: LamPlugin, task: VaultTask): Promise<void> {
	const file = plugin.app.vault.getAbstractFileByPath(task.file);
	if (!(file instanceof TFile)) {
		new Notice("Lam: the note holding this task no longer exists.");
		return;
	}

	const api = tasksApi(plugin);
	let failure: string | null = null;

	await plugin.app.vault.process(file, (data) => {
		const lines = data.split("\n");
		const index = findTaskLine(lines, task);
		if (index < 0) {
			failure = "Lam: that task line has changed — re-open the task from the note.";
			return data;
		}
		if (api) {
			try {
				// The Tasks command owns recurrence handling: completing a
				// repeating task returns the current line plus the next one.
				lines[index] = api.executeToggleTaskDoneCommand(lines[index], task.file);
			} catch (error) {
				failure = `Lam: the Tasks plugin refused the toggle — ${message(error)}`;
				return data;
			}
		} else {
			const toggled = toggleTaskLine(lines[index], plugin.statuses);
			if (toggled === null) {
				failure = "Lam: that line is no longer a task.";
				return data;
			}
			lines[index] = toggled;
		}
		return lines.join("\n");
	});

	if (failure) {
		new Notice(failure);
		return;
	}
	plugin.fileTasks.delete(file.path);
	await rebuildTasks(plugin);
	plugin.renderViews();
}

export async function openTask(plugin: LamPlugin, task: VaultTask): Promise<void> {
	const file = plugin.app.vault.getAbstractFileByPath(task.file);
	if (!(file instanceof TFile)) {
		new Notice("Lam: the note holding this task no longer exists.");
		return;
	}
	const leaf = plugin.app.workspace.getLeaf("tab");
	const state = { eState: { line: task.line } } as OpenViewState;
	await leaf.openFile(file, state);
}
/**
 * The line to write, in the file as it is now: the original index when the text
 * still matches, else the nearest exact match, else -1.
 */
function findTaskLine(lines: string[], task: VaultTask): number {
	if (lines[task.line] === task.raw) return task.line;
	let best = -1;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (let i = 0; i < lines.length; i++) {
		if (lines[i] !== task.raw) continue;
		const distance = Math.abs(i - task.line);
		if (distance < bestDistance) {
			best = i;
			bestDistance = distance;
		}
	}
	return best;
}

/**
 * Two status tables are the same table — same symbols, same names, same cycle,
 * same types, in the same order. Used to tell "the Tasks settings were edited"
 * from "they were read again".
 */
function sameStatuses(a: readonly TaskStatus[], b: readonly TaskStatus[]): boolean {
	if (a.length !== b.length) return false;
	return a.every((status, index) => {
		const other = b[index];
		return (
			status.symbol === other.symbol &&
			status.name === other.name &&
			status.nextStatusSymbol === other.nextStatusSymbol &&
			status.type === other.type
		);
	});
}

/** Two checkbox characters naming the same status — `[X]` is `[x]`. */
function sameSymbol(a: string, b: string): boolean {
	return a === b || a.toLowerCase() === b.toLowerCase();
}

function isExcluded(path: string, folders: string[]): boolean {
	for (const folder of folders) {
		if (folder === "") continue;
		if (path === folder || path.startsWith(`${folder}/`)) return true;
	}
	return false;
}
