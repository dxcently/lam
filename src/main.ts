/**
 * Làm — a read-only calendar for Obsidian, in two views over one data layer.
 *
 * Two sources, one agenda:
 *   - events from a CalDAV server (Radicale), fetched with `requestUrl` and
 *     cached per calendar in plugin data;
 *   - tasks from the vault, in Obsidian Tasks format, read from the metadata
 *     cache and re-parsed when a note changes.
 *
 * Two views, no second copy of the data:
 *   - the sidebar (`VIEW_TYPE_LAM`, `sidebar.ts`): one compact month whose
 *     selected day drives the agenda and Upcoming list below it;
 *   - the full calendar (`VIEW_TYPE_LAM_PANEL`, `panel.ts`): Year, Month, Week,
 *     Day and Agenda in a main-area tab.
 * Both read the same cached events and the same task index (`getEventIndex` /
 * `getTaskIndex`), so they cannot disagree about a day and a second view never
 * costs a second fetch.
 *
 * Viewer only: events are never edited, nothing is written back to CalDAV, and
 * the only write this plugin ever performs is a task checkbox toggle in the
 * note that task lives in.
 *
 * data.json holds settings plus the cached iCalendar bodies — never a password.
 * The password lives in Obsidian's secret storage; data.json only keeps the id
 * of that secret (`secretId`).
 */

import {
	MarkdownRenderChild,
	Notice,
	Plugin,
	TFile,
	type OpenViewState,
	type SecretStorage,
	type WorkspaceLeaf,
} from "obsidian";
import { fetchCalendarIcs } from "./caldav";
import { addDays, addMonths, diffDays, firstOfMonth, lastOfMonth, monthKey, todayYmd } from "./dates";
import { parseCalendarData } from "./ics";
import { EventIndex, buildTaskIndex } from "./model";
import { LamPanelView } from "./panel";
import { DEFAULT_SETTINGS, LamSettingTab } from "./settings";
import { LamSidebarView } from "./sidebar";
import { makeTask, toggleTaskLine } from "./tasks";
import type { CalendarEvent, LamData, TaskInstance, VaultTask } from "./types";
import { LamViewBase, VIEW_TYPE_LAM, VIEW_TYPE_LAM_PANEL, renderLamBlock, type LamHost } from "./view";

/** How far either side of today's month the one task index reaches. */
const TASK_INDEX_MONTHS = 24;


/** The slice of the Tasks plugin's API this plugin uses. */
interface TasksApi {
	executeToggleTaskDoneCommand(line: string, path: string): string;
}

interface FileTasks {
	mtime: number;
	tasks: VaultTask[];
}

export default class LamPlugin extends Plugin implements LamHost {
	settings: LamData = { ...DEFAULT_SETTINGS, cache: {} };

	private events: CalendarEvent[] = [];
	private tasks: VaultTask[] = [];
	private offline = false;
	private lastSyncAt = 0;
	private fetching = false;
	/** The last window a fetch was attempted for, and when — stops retry storms. */
	private lastAttempt: { window: string; at: number } | null = null;
	/** The range the view last asked for; periodic refreshes reuse it. */
	private lastRange: { from: string; to: string } = {
		from: todayYmd(),
		to: addDays(todayYmd(), 30),
	};
	private refreshTimer: number | null = null;
	private rebuildTimer: number | null = null;
	private readonly fileTasks = new Map<string, FileTasks>();
	private readonly blocks = new Set<LamBlock>();
	/** The one event index, built from `events` and invalidated with them. */
	private eventIndexCache: EventIndex | null = null;
	/** The one task index, built from `tasks` — shared by every view. */
	private taskIndexCache: Map<string, TaskInstance[]> | null = null;
	/** The day the task index was built for, so midnight rolls it over. */
	private taskIndexDay = "";

	async onload(): Promise<void> {
		await this.loadSettings();
		this.events = this.buildEvents();

		this.registerView(VIEW_TYPE_LAM, (leaf: WorkspaceLeaf) => new LamSidebarView(leaf, this));
		this.registerView(VIEW_TYPE_LAM_PANEL, (leaf: WorkspaceLeaf) => new LamPanelView(leaf, this));

		this.addRibbonIcon("calendar-days", "Open Làm", () => {
			void this.activateView();
		});

		this.addCommand({
			id: "open-calendar",
			name: "Open calendar view",
			callback: () => {
				void this.activateView();
			},
		});

		this.addCommand({
			id: "open-full-calendar",
			name: "Open full calendar",
			callback: () => {
				void this.activatePanel();
			},
		});

		this.addCommand({
			id: "refresh-calendars",
			name: "Refresh calendars",
			callback: () => {
				void this.refreshEvents(true);
			},
		});

		this.addSettingTab(new LamSettingTab(this));

		this.registerMarkdownCodeBlockProcessor("lam", (source, el, ctx) => {
			const child = new LamBlock(el, this, source, ctx.sourcePath);
			ctx.addChild(child);
		});

		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				this.fileTasks.delete(file.path);
				this.scheduleTaskRebuild();
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				if (file instanceof TFile) {
					this.fileTasks.delete(file.path);
					this.scheduleTaskRebuild();
				}
			}),
		);
		this.registerEvent(
			this.app.vault.on("rename", () => {
				this.fileTasks.clear();
				this.scheduleTaskRebuild();
			}),
		);

		void this.rebuildTasks();
		this.restartRefreshTimer();
		void this.refreshEvents(true);
	}

	onunload(): void {
		this.app.workspace.detachLeavesOfType(VIEW_TYPE_LAM);
		this.app.workspace.detachLeavesOfType(VIEW_TYPE_LAM_PANEL);
		if (this.refreshTimer !== null) {
			window.clearInterval(this.refreshTimer);
			this.refreshTimer = null;
		}
		if (this.rebuildTimer !== null) {
			window.clearTimeout(this.rebuildTimer);
			this.rebuildTimer = null;
		}
	}

	/* ---------------- settings & secrets ---------------- */

	async loadSettings(): Promise<void> {
		const stored = (await this.loadData()) as Partial<LamData> | null;
		const settings: LamData = {
			...DEFAULT_SETTINGS,
			...(stored ?? {}),
			cache: stored?.cache ?? {},
		};
		settings.calendars = (stored?.calendars ?? []).map((calendar) => ({
			path: calendar.path,
			name: calendar.name || calendar.path,
			color: calendar.color || "#4f7cff",
		}));
		settings.excludedFolders = (stored?.excludedFolders ?? []).filter((folder) => typeof folder === "string");
		this.settings = settings;
	}

	async saveSettings(): Promise<void> {
		// Settings feed both indexes (show done, overdue on today, calendars),
		// so anything cached is stale the moment they are written.
		this.invalidateIndexes();
		await this.saveData(this.settings);
	}

	private invalidateIndexes(): void {
		this.eventIndexCache = null;
		this.taskIndexCache = null;
	}

	/** Obsidian's secret storage, or null when this build does not have it. */
	private secretStorage(): SecretStorage | null {
		const storage = (this.app as unknown as { secretStorage?: SecretStorage }).secretStorage;
		return storage && typeof storage.getSecret === "function" ? storage : null;
	}

	/** The CalDAV password, read from secret storage; never from data.json. */
	getPassword(): string | null {
		const storage = this.secretStorage();
		if (!storage || this.settings.secretId === "") return null;
		try {
			return storage.getSecret(this.settings.secretId);
		} catch {
			return null;
		}
	}

	/* ---------------- LamHost ---------------- */

	getEvents(): CalendarEvent[] {
		return this.events;
	}

	getTasks(): VaultTask[] {
		return this.tasks;
	}

	/**
	 * Every cached event, indexed by day. Built once and reused by the sidebar,
	 * the panel and every ```lam``` block, so all three see the same calendar.
	 */
	getEventIndex(): EventIndex {
		if (!this.eventIndexCache) this.eventIndexCache = new EventIndex(this.events);
		return this.eventIndexCache;
	}

	/**
	 * The one task index. Rebuilt when the vault changes, when a setting that
	 * shapes it changes, and when the date rolls over — never per view and never
	 * per render, so the two views cannot drift apart.
	 *
	 * The horizon is a fixed window around today (`TASK_INDEX_MONTHS` either
	 * side): recurrence projection is bounded, but wide enough for the panel's
	 * continuous month scroll and the sidebar's Upcoming list.
	 */
	getTaskIndex(): Map<string, TaskInstance[]> {
		const today = todayYmd();
		if (!this.taskIndexCache || this.taskIndexDay !== today) {
			const month = monthKey(today);
			this.taskIndexCache = buildTaskIndex(this.tasks, {
				showDone: this.settings.showDone,
				overdueOnToday: this.settings.overdueOnToday,
				today,
				horizonFrom: firstOfMonth(addMonths(month, -TASK_INDEX_MONTHS)),
				horizonTo: lastOfMonth(addMonths(month, TASK_INDEX_MONTHS)),
			});
			this.taskIndexDay = today;
		}
		return this.taskIndexCache;
	}

	isOffline(): boolean {
		return this.offline;
	}

	lastSyncLabel(): string {
		if (this.lastSyncAt === 0) return "";
		const date = new Date(this.lastSyncAt);
		const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
		return `last synced ${time}`;
	}

	async refresh(): Promise<void> {
		await this.refreshEvents(true);
	}

	/* ---------------- calendars ---------------- */

	/** The window a fetch should cover: the visible range, one month each side. */
	private fetchWindow(range: { from: string; to: string }): { from: string; to: string } {
		const padded = { from: addDays(range.from, -31), to: addDays(range.to, 31) };
		// Never more than a year at a time: beyond that, fetch only what is viewed.
		if (diffDays(padded.from, padded.to) > 366) return range;
		return padded;
	}

	/** True when some enabled calendar's cache does not cover `window`. */
	private needsFetch(window: { from: string; to: string }): boolean {
		return this.settings.calendars.some((calendar) => {
			const cached = this.settings.cache[calendar.path];
			return !cached || cached.from > window.from || cached.to < window.to;
		});
	}

	/**
	 * Fetch every enabled calendar unless `force` is false and the cache already
	 * covers the window. Failures keep the previous cache — that is what the
	 * "offline · last synced" indicator is for.
	 */
	async refreshEvents(force: boolean, range?: { from: string; to: string }): Promise<void> {
		if (this.fetching) return;
		const settings = this.settings;

		if (settings.serverUrl === "" || settings.calendars.length === 0) {
			this.offline = false;
			this.events = this.buildEvents();
			return;
		}

		const window = this.fetchWindow(range ?? this.lastRange);
		if (!force && !this.needsFetch(window)) {
			this.events = this.buildEvents();
			return;
		}

		this.fetching = true;
		this.lastAttempt = { window: `${window.from}..${window.to}`, at: Date.now() };
		const password = this.getPassword() ?? "";
		const start = new Date(`${window.from}T00:00:00`);
		const end = new Date(`${window.to}T23:59:59`);
		let changed = false;
		let failures = 0;

		try {
			for (const calendar of settings.calendars) {
				try {
					const ics = await fetchCalendarIcs(
						settings.serverUrl,
						settings.username,
						password,
						calendar.path,
						start,
						end,
					);
					const cached = settings.cache[calendar.path];
					// Rewritten only when the body actually changed — the cache is
					// what makes an offline start useful.
					if (!cached || cached.ics !== ics || cached.from !== window.from || cached.to !== window.to) {
						settings.cache[calendar.path] = {
							fetchedAt: Date.now(),
							from: window.from,
							to: window.to,
							ics,
						};
						changed = true;
					}
					this.lastSyncAt = Date.now();
				} catch (error) {
					failures++;
					console.error("Làm: calendar fetch failed", calendar.path, error);
					new Notice(`Làm: ${calendar.name} — ${message(error)}`);
				}
			}

			this.offline = failures > 0;
			if (changed) await this.saveSettings();
			this.events = this.buildEvents();
			this.renderViews();
		} finally {
			this.fetching = false;
		}
	}

	/** Parse every cached body into occurrences, tagged with its calendar. */
	private buildEvents(): CalendarEvent[] {
		const out: CalendarEvent[] = [];
		for (const calendar of this.settings.calendars) {
			const cached = this.settings.cache[calendar.path];
			if (!cached || cached.ics === "") continue;
			let occurrences;
			try {
				occurrences = parseCalendarData(cached.ics, cached.from, cached.to);
			} catch (error) {
				console.error("Làm: could not parse cached calendar", calendar.path, error);
				continue;
			}
			for (const occurrence of occurrences) {
				out.push({
					...occurrence,
					calendarPath: calendar.path,
					calendarName: calendar.name,
					color: calendar.color,
				});
			}
		}
		out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
		// The parsed occurrence list just changed, so the shared index is stale.
		this.eventIndexCache = null;
		return out;
	}

	/**
	 * A view asked for a range; fetch only if the cache does not cover it, and
	 * never re-attempt the same window within a minute — otherwise an offline
	 * server would be hammered once per render.
	 */
	ensureRange(range: { from: string; to: string }): void {
		this.lastRange = range;
		const window = this.fetchWindow(range);
		if (this.settings.calendars.length === 0) return;
		if (!this.needsFetch(window)) return;
		const key = `${window.from}..${window.to}`;
		if (this.lastAttempt && this.lastAttempt.window === key && Date.now() - this.lastAttempt.at < 60000) return;
		void this.refreshEvents(false, range);
	}

	restartRefreshTimer(): void {
		if (this.refreshTimer !== null) {
			window.clearInterval(this.refreshTimer);
			this.refreshTimer = null;
		}
		const minutes = Math.max(1, this.settings.refreshMinutes || 15);
		this.refreshTimer = window.setInterval(() => {
			void this.refreshEvents(true);
		}, minutes * 60 * 1000);
	}

	refreshNow(): void {
		void this.refreshEvents(true);
	}

	/* ---------------- tasks ---------------- */

	/** Rebuild the task list now (settings changes, file events). */
	async rebuildTasksNow(): Promise<void> {
		await this.rebuildTasks();
	}

	async rebuildTasks(): Promise<void> {
		const excluded = this.settings.excludedFolders;
		const seen = new Set<string>();
		const tasks: VaultTask[] = [];

		for (const file of this.app.vault.getMarkdownFiles()) {
			if (isExcluded(file.path, excluded)) continue;
			const cache = this.app.metadataCache.getFileCache(file);
			const listItems = cache?.listItems;
			if (!listItems || !listItems.some((item) => item.task)) {
				this.fileTasks.delete(file.path);
				continue;
			}
			seen.add(file.path);

			const known = this.fileTasks.get(file.path);
			if (known && known.mtime === file.stat.mtime) {
				tasks.push(...known.tasks);
				continue;
			}

			let content: string;
			try {
				content = await this.app.vault.cachedRead(file);
			} catch {
				continue;
			}
			const parsed: VaultTask[] = [];
			const lines = content.split("\n");
			for (const item of listItems) {
				if (!item.task) continue;
				const lineNo = item.position.start.line;
				const task = makeTask(file.path, lineNo, lines[lineNo] ?? "");
				if (task) parsed.push(task);
			}
			this.fileTasks.set(file.path, { mtime: file.stat.mtime, tasks: parsed });
			tasks.push(...parsed);
		}

		for (const path of Array.from(this.fileTasks.keys())) {
			if (!seen.has(path)) this.fileTasks.delete(path);
		}

		this.tasks = tasks;
		// The task list changed, so the shared index must be rebuilt on demand.
		this.taskIndexCache = null;
	}

	private scheduleTaskRebuild(): void {
		if (this.rebuildTimer !== null) window.clearTimeout(this.rebuildTimer);
		this.rebuildTimer = window.setTimeout(() => {
			this.rebuildTimer = null;
			void this.rebuildTasks().then(() => this.renderViews());
		}, 300);
	}

	/** The Tasks plugin's API, when it is installed and enabled. */
	private tasksApi(): TasksApi | null {
		const plugins = (this.app as unknown as { plugins?: { plugins: Record<string, unknown> } }).plugins;
		const plugin = plugins?.plugins?.["obsidian-tasks-plugin"] as { apiV1?: TasksApi } | undefined;
		const api = plugin?.apiV1;
		return api && typeof api.executeToggleTaskDoneCommand === "function" ? api : null;
	}

	/**
	 * Tick or untick a task in its own note. The line is re-verified before the
	 * write: if the file changed underneath us the task is re-found by its exact
	 * text, and failing that the write is abandoned with a notice.
	 */
	async toggleTask(task: VaultTask): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(task.file);
		if (!(file instanceof TFile)) {
			new Notice("Làm: the note holding this task no longer exists.");
			return;
		}

		const api = this.tasksApi();
		let failure: string | null = null;

		await this.app.vault.process(file, (data) => {
			const lines = data.split("\n");
			const index = findTaskLine(lines, task);
			if (index < 0) {
				failure = "Làm: that task line has changed — re-open the task from the note.";
				return data;
			}
			if (api) {
				try {
					// The Tasks command owns recurrence handling: completing a
					// repeating task returns the current line plus the next one.
					lines[index] = api.executeToggleTaskDoneCommand(lines[index], task.file);
				} catch (error) {
					failure = `Làm: the Tasks plugin refused the toggle — ${message(error)}`;
					return data;
				}
			} else {
				const toggled = toggleTaskLine(lines[index]);
				if (toggled === null) {
					failure = "Làm: that line is no longer a task.";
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
		this.fileTasks.delete(file.path);
		await this.rebuildTasks();
		this.renderViews();
	}

	async openTask(task: VaultTask): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(task.file);
		if (!(file instanceof TFile)) {
			new Notice("Làm: the note holding this task no longer exists.");
			return;
		}
		const leaf = this.app.workspace.getLeaf("tab");
		const state = { eState: { line: task.line } } as OpenViewState;
		await leaf.openFile(file, state);
	}

	/* ---------------- rendering ---------------- */

	renderViews(): void {
		for (const type of [VIEW_TYPE_LAM, VIEW_TYPE_LAM_PANEL]) {
			for (const leaf of this.app.workspace.getLeavesOfType(type)) {
				if (leaf.view instanceof LamViewBase) leaf.view.redraw();
			}
		}
		for (const block of Array.from(this.blocks)) block.render();
	}

	/** The sidebar: one compact month, reused when it is already open. */
	async activateView(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_LAM);
		if (existing.length > 0) {
			await this.app.workspace.revealLeaf(existing[0]);
			// Opening the view refreshes it, as does the refresh button and timer.
			void this.refreshEvents(true);
			return;
		}
		const leaf = this.app.workspace.getRightLeaf(false);
		if (!leaf) return;
		await leaf.setViewState({ type: VIEW_TYPE_LAM, active: true });
		await this.app.workspace.revealLeaf(leaf);
	}

	/**
	 * The full calendar: a tab in the main workspace area. An open panel is
	 * revealed rather than duplicated, so ⌘-clicking around never stacks tabs.
	 */
	async activatePanel(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_LAM_PANEL);
		if (existing.length > 0) {
			await this.app.workspace.revealLeaf(existing[0]);
			void this.refreshEvents(true);
			return;
		}
		const leaf = this.app.workspace.getLeaf("tab");
		await leaf.setViewState({ type: VIEW_TYPE_LAM_PANEL, active: true });
		await this.app.workspace.revealLeaf(leaf);
	}

	/** LamHost: what the sidebar's "Open full calendar" button calls. */
	async openPanel(): Promise<void> {
		await this.activatePanel();
	}

	registerBlock(block: LamBlock): void {
		this.blocks.add(block);
	}

	unregisterBlock(block: LamBlock): void {
		this.blocks.delete(block);
	}
}

/** Re-renders as the data changes, and unregisters itself when scrolled away. */
class LamBlock extends MarkdownRenderChild {
	private readonly plugin: LamPlugin;
	private readonly source: string;
	private readonly filePath: string;

	constructor(containerEl: HTMLElement, plugin: LamPlugin, source: string, filePath: string) {
		super(containerEl);
		this.plugin = plugin;
		this.source = source;
		this.filePath = filePath;
	}

	onload(): void {
		this.plugin.registerBlock(this);
		this.render();
	}

	onunload(): void {
		this.plugin.unregisterBlock(this);
	}

	render(): void {
		renderLamBlock(this.plugin, this.containerEl, this.source, this.filePath);
	}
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

function isExcluded(path: string, folders: string[]): boolean {
	for (const folder of folders) {
		if (folder === "") continue;
		if (path === folder || path.startsWith(`${folder}/`)) return true;
	}
	return false;
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
