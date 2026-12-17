/** The vault's Obsidian Tasks lines: parsing them, ticking them, indexing them. */

import { Notice, TFile, type ListItemCache, type OpenViewState } from "obsidian";
import { addMonths, firstOfMonth, lastOfMonth, monthKey, todayYmd } from "./dates";
import { buildTaskIndex } from "./model";
import { isExcludedPath } from "./paths";
import { tasksShown } from "./sources";
import {
	DEFAULT_STATUSES,
	doneSymbol,
	isDoneType,
	isOpenType,
	nextSymbol,
	normaliseStatuses,
	statusOf,
} from "./statuses";
import { readTasksSettings } from "./taskSettings";
import {
	completeRepeatingTask,
	findFinishedCopy,
	finishedCopyLine,
	isProjectedDay,
	locateTaskLine,
	referenceDate,
	removeTappedLine,
	repeatingParent,
	rewrittenCopyLine,
	undoCompletedRepeat,
} from "./taskCopies";
import { makeTask, isDone, setStatusChar, statusChar, toggleTaskLine, withTaskIcon } from "./tasks";
import type { TaskFormat, TaskInstance, TaskStatus, VaultTask } from "./types";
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

/** One note's tasks read straight from its text — the list the metadata cache
 *  would show, without waiting for that cache: task lines only, so fenced code
 *  and frontmatter contribute nothing, and line numbers are the text's own. */
export function tasksFromText(
	file: string,
	text: string,
	statuses: readonly TaskStatus[] = DEFAULT_STATUSES,
): VaultTask[] {
	const tasks: VaultTask[] = [];
	const lines = text.split("\n");
	let fence: string | null = null;
	// YAML frontmatter is only the very first line of the file that starts `---`.
	let frontmatter = (lines[0] ?? "").replace(/\r$/, "") === "---";

	for (let line = 0; line < lines.length; line++) {
		const bare = lines[line].replace(/\r$/, "");
		const fenceLine = /^\s*(`{3,}|~{3,})/.exec(bare);
		if (fence !== null) {
			if (fenceLine && fenceLine[1][0] === fence[0] && fenceLine[1].length >= fence.length) fence = null;
			continue;
		}
		if (frontmatter) {
			if (line > 0 && (bare === "---" || bare === "...")) frontmatter = false;
			continue;
		}
		if (fenceLine) {
			fence = fenceLine[1];
			continue;
		}
		const task = makeTask(file, line, lines[line], statuses);
		if (task) tasks.push(task);
	}
	return tasks;
}

/** A note's tasks by the metadata cache's own list-item positions. */
function tasksFromItems(
	file: string,
	lines: readonly string[],
	listItems: readonly ListItemCache[],
	statuses: readonly TaskStatus[],
): VaultTask[] {
	const tasks: VaultTask[] = [];
	for (const item of listItems) {
		if (!item.task) continue;
		const lineNo = item.position.start.line;
		const task = makeTask(file, lineNo, lines[lineNo] ?? "", statuses);
		if (task) tasks.push(task);
	}
	return tasks;
}

/** True when two lists would draw exactly the same marks. */
export function sameTasks(a: readonly VaultTask[], b: readonly VaultTask[]): boolean {
	if (a.length !== b.length) return false;
	return a.every((task, index) => {
		const other = b[index];
		return task.line === other.line && task.raw === other.raw;
	});
}

/** Put one note's rebuilt list in place in a single step: a list that differs in
 *  nothing keeps its entry object, so a redraw can tell it has nothing to draw. */
export function replaceFileTasks(
	fileTasks: Map<string, FileTasks>,
	path: string,
	mtime: number,
	tasks: readonly VaultTask[],
): boolean {
	const known = fileTasks.get(path);
	if (known && sameTasks(known.tasks, tasks)) {
		known.mtime = mtime;
		return false;
	}
	fileTasks.set(path, { mtime, tasks: [...tasks] });
	return true;
}

/** A note's tasks as Lam just wrote them, so no cache read is needed for it. */
export interface FreshWrite {
	path: string;
	mtime: number;
	tasks: VaultTask[];
}

/** Rebuild every note's list into a map built beside the live one and swapped in
 *  whole — no view ever sees a note's tasks missing — answering whether anything
 *  actually differed. */
export async function rebuildTasks(plugin: LamPlugin, fresh?: FreshWrite): Promise<boolean> {
	const excluded = plugin.settings.excludedFolders;
	const previous = plugin.fileTasks;
	const next = new Map(previous);
	const seen = new Set<string>();
	const tasks: VaultTask[] = [];
	let changed = false;

	for (const file of plugin.app.vault.getMarkdownFiles()) {
		if (isExcludedPath(file.path, excluded)) continue;
		seen.add(file.path);
		const known = previous.get(file.path);

		if (fresh && fresh.path === file.path) {
			if (replaceFileTasks(next, file.path, fresh.mtime, fresh.tasks)) changed = true;
			tasks.push(...fresh.tasks);
			continue;
		}
		if (known && known.mtime === file.stat.mtime) {
			tasks.push(...known.tasks);
			continue;
		}

		const listItems = plugin.app.metadataCache.getFileCache(file)?.listItems;
		const listed = listItems?.some((item) => item.task) === true;
		// Nothing cached and nothing stored is not worth a read; a note that has a
		// list stored is checked against its text, because the cache can lag a write.
		if (!listed && !known) continue;

		let content: string;
		try {
			content = await plugin.app.vault.cachedRead(file);
		} catch {
			if (known) tasks.push(...known.tasks);
			continue;
		}
		const parsed =
			listItems && listed
				? tasksFromItems(file.path, content.split("\n"), listItems, plugin.statuses)
				: tasksFromText(file.path, content, plugin.statuses);
		// No task line left in the note: its entry goes on the swap, as it is gone.
		if (!listed && parsed.length === 0) {
			if (known) {
				next.delete(file.path);
				changed = true;
			}
			continue;
		}

		if (replaceFileTasks(next, file.path, file.stat.mtime, parsed)) changed = true;
		tasks.push(...parsed);
	}

	// A note deleted, renamed away or newly excluded leaves the map; nothing else does.
	for (const path of next.keys()) {
		if (seen.has(path)) continue;
		next.delete(path);
		changed = true;
	}

	// One assignment, after every note has its list: the map is never half-built.
	plugin.fileTasks = next;
	if (!changed) return false;

	plugin.tasks = tasks;
	// The task list changed, so the shared index must be rebuilt on demand...
	plugin.taskIndexCache = null;
	// ...and so does the published set: a task ticked, re-dated or deleted is a
	// `PUT` or a `DELETE` on the next round (debounced like any other change).
	plugin.schedulePublish();
	return true;
}

/** One debounced rebuild answers every file event, and an unchanged file redraws
 *  nothing — so the echo of Lam's own write is a quiet no-op. */
export function scheduleTaskRebuild(plugin: LamPlugin): void {
	if (plugin.rebuildTimer !== null) window.clearTimeout(plugin.rebuildTimer);
	plugin.rebuildTimer = window.setTimeout(() => {
		plugin.rebuildTimer = null;
		void rebuildTasks(plugin).then((changed) => {
			if (changed) plugin.renderViews();
		});
	}, 300);
}

/** The Tasks plugin's API, when it is installed and enabled. */
function tasksApi(plugin: LamPlugin): TasksApi | null {
	const plugins = (plugin.app as unknown as { plugins?: { plugins: Record<string, unknown> } }).plugins;
	const tasksPlugin = plugins?.plugins?.["obsidian-tasks-plugin"] as { apiV1?: TasksApi } | undefined;
	const api = tasksPlugin?.apiV1;
	return api && typeof api.executeToggleTaskDoneCommand === "function" ? api : null;
}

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
			today,
			horizonFrom: firstOfMonth(addMonths(month, -TASK_INDEX_MONTHS)),
			horizonTo: lastOfMonth(addMonths(month, TASK_INDEX_MONTHS)),
		});
		plugin.taskIndexDay = today;
	}
	return plugin.taskIndexCache;
}

/** The running Tasks plugin's settings, when it is reachable. */
function tasksPluginSettings(plugin: LamPlugin): unknown {
	const plugins = (plugin.app as unknown as { plugins?: { plugins: Record<string, unknown> } }).plugins;
	const tasksPlugin = plugins?.plugins?.["obsidian-tasks-plugin"] as { settings?: unknown } | undefined;
	return tasksPlugin?.settings;
}

/** A Tasks settings object's `statusSettings`. */
function statusSettingsOf(data: unknown): unknown {
	return data && typeof data === "object" ? (data as { statusSettings?: unknown }).statusSettings : undefined;
}

/** The Tasks plugin's `data.json` as it is on disk. */
async function tasksDataFromDisk(plugin: LamPlugin): Promise<unknown> {
	try {
		const text = await plugin.app.vault.adapter.read(TASKS_DATA_PATH(plugin.app.vault.configDir));
		return JSON.parse(text) as unknown;
	} catch {
		// No Tasks, an unreadable file or invalid JSON: the defaults stand.
		return undefined;
	}
}

/** Take the notation and the next-line setting from a Tasks settings object. */
function applyTasksSettings(plugin: LamPlugin, data: unknown): void {
	const next = readTasksSettings(data);
	plugin.taskFormat = next.format;
	plugin.recurrenceOnNextLine = next.recurrenceOnNextLine;
}

/** The notation to write a line that carries no fields of its own. */
export function defaultTaskFormat(plugin: LamPlugin): TaskFormat {
	return plugin.taskFormat ?? "emoji";
}

export async function refreshStatuses(plugin: LamPlugin, rebuild: boolean): Promise<boolean> {
	const live = tasksPluginSettings(plugin);
	let raw: unknown;
	if (live !== undefined) {
		applyTasksSettings(plugin, live);
		raw = statusSettingsOf(live);
	} else {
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
		const data = mtime === -1 ? undefined : await tasksDataFromDisk(plugin);
		applyTasksSettings(plugin, data);
		raw = statusSettingsOf(data);
	}

	const next = normaliseStatuses(raw);
	if (sameStatuses(next, plugin.statuses)) return false;

	plugin.statuses = next;
	// Every stored list was parsed against the old table: stale, not gone — the
	// rebuild re-reads each one, and no view loses a mark before it lands.
	plugin.fileTasks.clear();
	plugin.taskIndexCache = null;
	if (rebuild) {
		await rebuildTasks(plugin);
		plugin.renderViews();
	}
	return true;
}

/** The note a task's line lives in, or `null` (with a Notice) when it is gone. */
function taskFile(plugin: LamPlugin, task: VaultTask): TFile | null {
	const file = plugin.app.vault.getAbstractFileByPath(task.file);
	if (file instanceof TFile) return file;
	new Notice("Lam: the note holding this task no longer exists.");
	return null;
}

/** Put the note's tasks in place from the text Lam just wrote — the metadata
 *  cache is still stale here, so reading it would blank the note — and redraw once. */
async function afterTaskWrite(plugin: LamPlugin, file: TFile, text: string): Promise<void> {
	const tasks = tasksFromText(file.path, text, plugin.statuses);
	await rebuildTasks(plugin, { path: file.path, mtime: file.stat.mtime, tasks });
	plugin.renderViews();
}

/** Write what a ticked occurrence left: the toggle's own answer, and the next
 *  occurrence when Tasks did not write one — a repeat always gets its next line. */
function writeCompletion(plugin: LamPlugin, lines: string[], index: number, source: string, result: string): void {
	const completed = completeRepeatingTask({
		result,
		source,
		day: todayYmd(),
		nextLineBelow: plugin.recurrenceOnNextLine === true,
		statuses: plugin.statuses,
		format: defaultTaskFormat(plugin),
	});
	if (completed.unparsed) {
		new Notice("Lam: this task's repeat rule could not be read, so no next occurrence was written.");
	}
	lines.splice(index, 1, ...(completed.lines.length === 0 ? result.split("\n") : completed.lines));
}

/** Write this day's own finished line directly above the repeating line. */
async function writeDayCopy(
	plugin: LamPlugin,
	parent: VaultTask,
	day: string,
	symbol: string,
): Promise<void> {
	const file = taskFile(plugin, parent);
	if (!file) return;
	let failure: string | null = null;

	const text = await plugin.app.vault.process(file, (data) => {
		const lines = data.split("\n");
		const index = locateTaskLine(lines, parent.line, parent.raw);
		if (index < 0) {
			failure = "Lam: that repeating task has changed — re-open it from the note.";
			return data;
		}
		// The day already has a finished line: it is rewritten, never doubled.
		const existing = findFinishedCopy(lines, index, day, plugin.statuses);
		if (existing >= 0) {
			const written = rewrittenCopyLine(
				lines[existing],
				symbol,
				todayYmd(),
				plugin.statuses,
				defaultTaskFormat(plugin),
			);
			if (written === null) {
				failure = "Lam: this line is no longer a finished task.";
				return data;
			}
			lines[existing] = written;
			return lines.join("\n");
		}
		const copy = finishedCopyLine({
			line: lines[index],
			day,
			today: todayYmd(),
			symbol,
			statuses: plugin.statuses,
			format: defaultTaskFormat(plugin),
		});
		if (copy === null) {
			failure = "Lam: this line is no longer a repeating task.";
			return data;
		}
		lines.splice(index, 0, copy);
		return lines.join("\n");
	});

	if (failure) {
		new Notice(failure);
		return;
	}
	await afterTaskWrite(plugin, file, text);
}

/** Remove the finished line holding a day: the tapped line itself when it is a real
 *  finished line of the note, else the copy nearest the repeating one, either side. */
async function removeFinishedDay(
	plugin: LamPlugin,
	task: VaultTask,
	day: string,
	parent?: VaultTask,
): Promise<void> {
	const file = taskFile(plugin, task);
	if (!file) return;
	let failure: string | null = null;

	const text = await plugin.app.vault.process(file, (data) => {
		const lines = data.split("\n");
		const own = parent ? removeTappedLine(lines, task) : null;
		if (own) return own.join("\n");
		// A projected day of the repeating row itself: find that day's copy near it.
		const anchor = parent ?? task;
		const index = locateTaskLine(lines, anchor.line, anchor.raw);
		if (index < 0) {
			failure = "Lam: that repeating task has changed — re-open it from the note.";
			return data;
		}
		const copy = findFinishedCopy(lines, index, day, plugin.statuses);
		if (copy < 0) {
			failure = `Lam: no finished copy of ${day} sits near that repeating line.`;
			return data;
		}
		lines.splice(copy, 1);
		return lines.join("\n");
	});

	if (failure) {
		new Notice(failure);
		return;
	}
	await afterTaskWrite(plugin, file, text);
}

/** Re-open a done repeating line and take back the next occurrence completing it
 *  wrote, in one write. False when the note's line is no longer a finished repeat. */
async function reopenCompletedRepeat(plugin: LamPlugin, task: VaultTask, symbol: string): Promise<boolean> {
	const file = taskFile(plugin, task);
	if (!file) return false;
	let missed = false;

	const text = await plugin.app.vault.process(file, (data) => {
		const lines = data.split("\n");
		const index = locateTaskLine(lines, task.line, task.raw);
		const reopened =
			index < 0
				? null
				: undoCompletedRepeat({
						lines,
						index,
						symbol,
						statuses: plugin.statuses,
						format: defaultTaskFormat(plugin),
					});
		if (reopened === null) {
			missed = true;
			return data;
		}
		return reopened.join("\n");
	});

	if (missed) return false;
	await afterTaskWrite(plugin, file, text);
	return true;
}

/** Set the status of one day of a task. A projected occurrence of a repeating
 *  task is a line of its own, written or removed for that date; its own current
 *  occurrence is the task line itself, written the ordinary way. */
export async function setTaskStatusOn(
	plugin: LamPlugin,
	task: VaultTask,
	day: string,
	symbol: string,
): Promise<void> {
	if (isProjectedDay(task, day)) {
		if (isOpenType(statusOf(plugin.statuses, symbol).type)) {
			await removeFinishedDay(plugin, task, day);
			return;
		}
		await writeDayCopy(plugin, task, day, symbol);
		return;
	}
	await setTaskStatus(plugin, task, symbol);
}

/** Tick or untick one day of a task — the box itself, with no status chosen:
 *  today's occurrence is done, and a finished day is undone. */
export async function toggleTaskOn(plugin: LamPlugin, task: VaultTask, day: string): Promise<void> {
	if (isProjectedDay(task, day)) {
		await writeDayCopy(plugin, task, day, doneSymbol(plugin.statuses));
		return;
	}
	await toggleTask(plugin, task);
}

export async function setTaskStatus(plugin: LamPlugin, task: VaultTask, symbol: string): Promise<void> {
	const file = taskFile(plugin, task);
	if (!file) return;

	// Re-opening a done repeating line takes back the occurrence completing it wrote.
	if (task.recurrence && isDone(task) && isOpenType(statusOf(plugin.statuses, symbol).type)) {
		if (await reopenCompletedRepeat(plugin, task, symbol)) return;
	}

	// A finished copy of a repeating day is undone by removing it, not by opening it.
	const parent = isDone(task) ? repeatingParent(plugin.tasks, task) : null;
	if (parent) {
		if (isOpenType(statusOf(plugin.statuses, symbol).type)) {
			await removeFinishedDay(plugin, task, referenceDate(task), parent);
			return;
		}
		let failure: string | null = null;
		const text = await plugin.app.vault.process(file, (data) => {
			const lines = data.split("\n");
			const index = locateTaskLine(lines, task.line, task.raw);
			if (index < 0) {
				failure = "Lam: that task line has changed — re-open the task from the note.";
				return data;
			}
			const written = rewrittenCopyLine(
				lines[index],
				symbol,
				todayYmd(),
				plugin.statuses,
				defaultTaskFormat(plugin),
			);
			if (written === null) {
				failure = "Lam: that line is no longer a finished task.";
				return data;
			}
			lines[index] = written;
			return lines.join("\n");
		});
		if (failure) {
			new Notice(failure);
			return;
		}
		await afterTaskWrite(plugin, file, text);
		return;
	}

	const api = tasksApi(plugin);
	const current = statusChar(task.raw) ?? " ";
	const targetsDone = isDoneType(statusOf(plugin.statuses, symbol).type);
	// The toggle steps one place along the user's cycle; it is the right tool
	// only when that step is the status asked for.
	const viaToggle = api !== null && targetsDone && sameSymbol(nextSymbol(plugin.statuses, current), symbol);

	let failure: string | null = null;
	const text = await plugin.app.vault.process(file, (data) => {
		const lines = data.split("\n");
		const index = locateTaskLine(lines, task.line, task.raw);
		if (index < 0) {
			failure = "Lam: that task line has changed — re-open the task from the note.";
			return data;
		}
		if (viaToggle && api) {
			const source = lines[index];
			try {
				// Recurrence: completing a repeating task returns the line plus
				// the next one, so the command's answer is written back as it came.
				writeCompletion(plugin, lines, index, source, api.executeToggleTaskDoneCommand(source, task.file));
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
			// A status chosen without the API still owes a repeat its next line.
			writeCompletion(plugin, lines, index, lines[index], written);
		}
		return lines.join("\n");
	});

	if (failure) {
		new Notice(failure);
		return;
	}
	await afterTaskWrite(plugin, file, text);
}

/** Set or clear one task's emoji (`""` clears it) — the line's own field, written in
 *  the line's own notation, so a day copy and the next occurrence keep it. */
export async function setTaskIcon(plugin: LamPlugin, task: VaultTask, icon: string): Promise<void> {
	const file = taskFile(plugin, task);
	if (!file) return;
	let failure: string | null = null;
	const text = await plugin.app.vault.process(file, (data) => {
		const lines = data.split("\n");
		const index = locateTaskLine(lines, task.line, task.raw);
		if (index < 0) {
			failure = "Lam: that task line has changed — re-open the task from the note.";
			return data;
		}
		const written = withTaskIcon(lines[index], icon, plugin.statuses);
		if (written === null) {
			failure = "Lam: that line is no longer a task.";
			return data;
		}
		lines[index] = written;
		return lines.join("\n");
	});
	if (failure) {
		new Notice(failure);
		return;
	}
	await afterTaskWrite(plugin, file, text);
}

export async function toggleTask(plugin: LamPlugin, task: VaultTask): Promise<void> {
	const file = taskFile(plugin, task);
	if (!file) return;

	// Unticking a done repeating line re-opens it and takes its next line with it.
	if (task.recurrence && isDone(task)) {
		const open = nextSymbol(plugin.statuses, statusChar(task.raw) ?? " ");
		if (await reopenCompletedRepeat(plugin, task, open)) return;
	}

	// A finished copy of a repeating day is a day's mark, not a task of its own:
	// unticking it deletes that line and leaves the repeating line untouched.
	const parent = isDone(task) ? repeatingParent(plugin.tasks, task) : null;
	if (parent) {
		await removeFinishedDay(plugin, task, referenceDate(task), parent);
		return;
	}

	const api = tasksApi(plugin);
	let failure: string | null = null;

	const text = await plugin.app.vault.process(file, (data) => {
		const lines = data.split("\n");
		const index = locateTaskLine(lines, task.line, task.raw);
		if (index < 0) {
			failure = "Lam: that task line has changed — re-open the task from the note.";
			return data;
		}
		const source = lines[index];
		if (api) {
			try {
				// The Tasks command owns recurrence handling: completing a
				// repeating task returns the current line plus the next one.
				writeCompletion(plugin, lines, index, source, api.executeToggleTaskDoneCommand(source, task.file));
			} catch (error) {
				failure = `Lam: the Tasks plugin refused the toggle — ${message(error)}`;
				return data;
			}
		} else {
			const toggled = toggleTaskLine(source, plugin.statuses);
			if (toggled === null) {
				failure = "Lam: that line is no longer a task.";
				return data;
			}
			writeCompletion(plugin, lines, index, source, toggled);
		}
		return lines.join("\n");
	});

	if (failure) {
		new Notice(failure);
		return;
	}
	await afterTaskWrite(plugin, file, text);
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
