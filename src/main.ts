/**
 * Lam — a read-only calendar for Obsidian, in two views over one data layer.
 *
 * Two sources, one agenda:
 *   - events from the `.ics` files in the calendar folder: one file is one
 *     calendar, read with the vault adapter (so non-Markdown files work on
 *     mobile) and re-parsed only when its mtime moves. This is the default
 *     source and the only one that exists until a server is added;
 *   - OPTIONALLY, events from CalDAV servers, fetched with Obsidian's
 *     `requestUrl` and cached per calendar in plugin data. With no server
 *     configured there is no client, no timer and no request at all;
 *   - tasks from the vault, in Obsidian Tasks format, read from the metadata
 *     cache and re-parsed when a note changes.
 *
 * A server fetch covers the visible window padded a month either side, capped
 * at twelve months. Its result is parsed with the same `ical.js` path as a
 * vault file, so both sources produce the same occurrence objects and the views
 * cannot tell them apart. The last successful fetch per server calendar is kept
 * in `data.json` (occurrences only) and reused while the server is unreachable —
 * the header then says "offline · last synced HH:MM".
 *
 * Two views, no second copy of the data:
 *   - the sidebar (`VIEW_TYPE_LAM`, `sidebar.ts`): one compact month whose
 *     selected day drives the agenda and Upcoming list below it;
 *   - the full calendar (`VIEW_TYPE_LAM_PANEL`, `panel.ts`): Year, Month, Week,
 *     Day and Agenda in a main-area tab.
 * Both read the same event index and the same task index (`getEventIndex` /
 * `getTaskIndex`), so they cannot disagree about a day.
 *
 * Viewer only: events are never edited and nothing is written back to the
 * `.ics` files or to a server; the only write this plugin performs is a task
 * checkbox toggle in the note that task lives in.
 *
 * data.json holds settings plus the cached server occurrences — never a
 * password. Each password lives in Obsidian's secret storage; data.json only
 * keeps the name of that secret (`secretId`).
 */

import {
	MarkdownRenderChild,
	Notice,
	Plugin,
	TAbstractFile,
	TFile,
	type OpenViewState,
	type SecretStorage,
	type WorkspaceLeaf,
} from "obsidian";
import { fetchCalendarIcs } from "./caldav";
import { addDays, addMonths, diffDays, firstOfMonth, lastOfMonth, monthKey, pad2, todayYmd } from "./dates";
import { IcsCalendar } from "./ics";
import {
	calendarEntries,
	calendarName,
	CALENDAR_POLL_MS,
	isCalendarFile,
	listIcsFiles,
	paletteColor,
	reconcileCalendarSettings,
} from "./icsFiles";
import { EventIndex, buildTaskIndex } from "./model";
import { LamPanelView } from "./panel";
import { DEFAULT_REFRESH_MINUTES, DEFAULT_SETTINGS, LamSettingTab } from "./settings";
import { LamSidebarView } from "./sidebar";
import { caldavKeyParts, caldavSettings, dedupeEvents, newServerId, occursWithin, sameOccurrence } from "./sources";
import { makeTask, toggleTaskLine } from "./tasks";
import type {
	CalDavCacheEntry,
	CalDavServer,
	CalendarEvent,
	CalendarSettings,
	LamData,
	TaskInstance,
	VaultTask,
} from "./types";
import { LamViewBase, VIEW_TYPE_LAM, VIEW_TYPE_LAM_PANEL, renderLamBlock, type LamHost } from "./view";

/** How far either side of today's month the one task index reaches. */
const TASK_INDEX_MONTHS = 24;

/** Debounce for a burst of vault events (an exporter writing a file at once). */
const CALENDAR_SYNC_DELAY = 200;

/** How often the server refresh intervals are checked, in milliseconds. */
const SERVER_TICK_MS = 30_000;

/** Never request more than a year of one calendar at a time. */
const MAX_FETCH_DAYS = 366;

/**
 * Never re-attempt the same window within this long: an unreachable server
 * would otherwise be hammered once per render.
 */
const RETRY_QUIET_MS = 60_000;

/** Every view type this plugin owns; anything else under `lam-` is left over. */
const VIEW_TYPES = [VIEW_TYPE_LAM, VIEW_TYPE_LAM_PANEL];

/** One `.ics` file as read from disk, with the mtime that produced it. */
interface CalendarFile {
	mtime: number;
	/** The parsed file; `null` when it could not be read or parsed. */
	calendar: IcsCalendar | null;
}

/** The slice of the Tasks plugin's API this plugin uses. */
interface TasksApi {
	executeToggleTaskDoneCommand(line: string, path: string): string;
}

interface FileTasks {
	mtime: number;
	tasks: VaultTask[];
}

export default class LamPlugin extends Plugin implements LamHost {
	settings: LamData = { ...DEFAULT_SETTINGS, calendars: {}, servers: [], cache: {} };

	private tasks: VaultTask[] = [];
	/** Every `.ics` file in the calendar folder, keyed by vault path. */
	private readonly calendars = new Map<string, CalendarFile>();
	private rebuildTimer: number | null = null;
	private syncTimer: number | null = null;
	/** Bumped whenever the parsed events or the settings shaping them change. */
	private eventsVersion = 0;
	private readonly fileTasks = new Map<string, FileTasks>();
	private readonly blocks = new Set<LamBlock>();
	/** The last event index built, keyed by the window it covers. */
	private eventIndexCache: { key: string; version: number; index: EventIndex } | null = null;
	/** The one task index, built from `tasks` — shared by every view. */
	private taskIndexCache: Map<string, TaskInstance[]> | null = null;
	/** The day the task index was built for, so midnight rolls it over. */
	private taskIndexDay = "";
	/** True while a server round is in flight, so two views cannot start two. */
	private fetching = false;
	/** True when the last server round had a failure — the cache is being shown. */
	private offline = false;
	/** When a server fetch last succeeded, for the "last synced HH:MM" note. */
	private lastSyncAt = 0;
	/** When each server was last asked, so its own interval is honoured. */
	private readonly serverAttempts = new Map<string, number>();
	/** The last window a server fetch was attempted for, to stop retry storms. */
	private lastServerAttempt: { window: string; at: number } | null = null;
	/** The range the views last asked for; periodic refreshes reuse it. */
	private lastRange: { from: string; to: string } = { from: todayYmd(), to: addDays(todayYmd(), 30) };

	async onload(): Promise<void> {
		await this.loadSettings();

		this.registerView(VIEW_TYPE_LAM, (leaf: WorkspaceLeaf) => new LamSidebarView(leaf, this));
		this.registerView(VIEW_TYPE_LAM_PANEL, (leaf: WorkspaceLeaf) => new LamPanelView(leaf, this));

		this.addRibbonIcon("calendar-days", "Open Lam", () => {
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
			id: "reload-calendars",
			name: "Refresh calendars",
			callback: () => {
				void this.refreshCalendars();
			},
		});

		this.addSettingTab(new LamSettingTab(this));

		this.registerMarkdownCodeBlockProcessor("lam", (source, el, ctx) => {
			const child = new LamBlock(el, this, source, ctx.sourcePath);
			ctx.addChild(child);
		});

		// `.ics` files: create/modify/delete/rename are a fast path; the poll below
		// is the fallback, because a non-Markdown file may not reach these events.
		this.registerEvent(this.app.vault.on("create", (file) => this.handleVaultChange(file)));
		this.registerEvent(this.app.vault.on("modify", (file) => this.handleVaultChange(file)));
		this.registerEvent(this.app.vault.on("delete", (file) => this.handleVaultChange(file)));
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				if (!isCalendarFile(oldPath, this.settings.calendarFolder)) return;
				this.scheduleCalendarSync();
			}),
		);
		this.registerInterval(window.setInterval(() => void this.syncCalendars(false), CALENDAR_POLL_MS));
		this.registerDomEvent(window, "focus", () => void this.syncCalendars(false));
		// Server calendars on their own cadence: a 30 s tick that starts a round
		// only for the servers whose own interval has elapsed. With no server
		// configured this costs one array length check and nothing else.
		this.registerInterval(window.setInterval(() => this.tickServers(), SERVER_TICK_MS));

		// Tasks: the metadata cache already tracks every Markdown note.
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

		this.detachLegacyLeaves();
		void this.syncCalendars(true);
		void this.refreshServers(true);
		void this.rebuildTasks();
	}

	onunload(): void {
		this.app.workspace.detachLeavesOfType(VIEW_TYPE_LAM);
		this.app.workspace.detachLeavesOfType(VIEW_TYPE_LAM_PANEL);
		if (this.rebuildTimer !== null) {
			window.clearTimeout(this.rebuildTimer);
			this.rebuildTimer = null;
		}
		if (this.syncTimer !== null) {
			window.clearTimeout(this.syncTimer);
			this.syncTimer = null;
		}
	}

	/* ---------------- settings ---------------- */

	async loadSettings(): Promise<void> {
		const stored = ((await this.loadData()) ?? {}) as Record<string, unknown>;
		const calendars: Record<string, CalendarSettings> = {};
		// 0.2 stored `calendars` as an array of CalDAV collections; only a record
		// keyed by file path means anything now, so anything else starts empty.
		const saved = stored.calendars;
		if (saved && typeof saved === "object" && !Array.isArray(saved)) {
			for (const [path, value] of Object.entries(saved as Record<string, unknown>)) {
				if (!value || typeof value !== "object") continue;
				const entry = value as Partial<CalendarSettings>;
				calendars[path] = {
					color: typeof entry.color === "string" && entry.color !== "" ? entry.color : paletteColor(0),
					show: entry.show !== false,
					...(typeof entry.name === "string" && entry.name !== "" ? { name: entry.name } : {}),
				};
			}
		}

		const folder = typeof stored.calendarFolder === "string" ? stored.calendarFolder.trim() : "";
		this.settings = {
			calendarFolder: folder === "" ? DEFAULT_SETTINGS.calendarFolder : folder,
			calendars,
			servers: readServers(stored.servers),
			cache: readCache(stored.cache),
			weekStartsMonday: stored.weekStartsMonday !== false,
			showDone: stored.showDone === true,
			overdueOnToday: stored.overdueOnToday !== false,
			excludedFolders: Array.isArray(stored.excludedFolders)
				? stored.excludedFolders.filter((value): value is string => typeof value === "string")
				: [],
		};
	}

	async saveSettings(): Promise<void> {
		// Settings feed both indexes (show/hide, colours, done, overdue), so
		// everything derived from them is stale the moment they are written.
		this.invalidateEvents();
		this.taskIndexCache = null;
		await this.saveData(this.settings);
	}

	private invalidateEvents(): void {
		this.eventsVersion++;
		this.eventIndexCache = null;
	}

	/* ---------------- LamHost ---------------- */

	/** Every `.ics` file path in the vault — what the settings list is built from. */
	vaultPaths(): string[] {
		return this.app.vault.getFiles().map((file) => file.path);
	}

	/**
	 * Every event overlapping `from`..`to`, indexed by day. Built once per
	 * window and reused by the sidebar, the panel and every ```lam``` block, so
	 * all three see the same calendar.
	 */
	getEventIndex(range: { from: string; to: string }): EventIndex {
		const key = `${range.from}..${range.to}`;
		const cached = this.eventIndexCache;
		if (cached && cached.key === key && cached.version === this.eventsVersion) return cached.index;
		const index = new EventIndex(this.buildEvents(range.from, range.to));
		this.eventIndexCache = { key, version: this.eventsVersion, index };
		return index;
	}

	getTasks(): VaultTask[] {
		return this.tasks;
	}

	/**
	 * The one task index. Rebuilt when the vault changes, when a setting that
	 * shapes it changes, and when the date rolls over — never per view and never
	 * per render, so the two views cannot drift apart.
	 *
	 * The horizon is a fixed window around today (`TASK_INDEX_MONTHS` either
	 * side): recurrence projection is bounded, but wide enough for the Year view
	 * and the sidebar's Upcoming list.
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

	/** Re-read every calendar file — and every server calendar — now. */
	async refreshCalendars(): Promise<void> {
		await this.syncCalendars(true);
		await this.refreshServers(true);
		this.renderViews();
	}

	/* ---------------- secrets ---------------- */

	/** Obsidian's secret storage, or null when this build does not have it. */
	secretStorage(): SecretStorage | null {
		const storage = (this.app as unknown as { secretStorage?: SecretStorage }).secretStorage;
		return storage && typeof storage.getSecret === "function" ? storage : null;
	}

	/**
	 * A server's password, read from secret storage — never from data.json.
	 * `null` when no secret is named, the secret is gone, or this Obsidian build
	 * has no secret storage at all.
	 */
	serverPassword(server: CalDavServer): string | null {
		const storage = this.secretStorage();
		if (!storage || server.secretId === "") return null;
		try {
			return storage.getSecret(server.secretId);
		} catch {
			return null;
		}
	}

	/* ---------------- server calendars ---------------- */

	/** True when the last server round failed: the cache is what is on screen. */
	isOffline(): boolean {
		return this.offline;
	}

	/** `last synced HH:MM`, or "" before the first successful fetch. */
	lastSyncLabel(): string {
		if (this.lastSyncAt === 0) return "";
		const date = new Date(this.lastSyncAt);
		return `last synced ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
	}

	/**
	 * A view asked for a range. Fetch only when a server calendar's cache does
	 * not cover it, and never re-attempt the same window within a minute —
	 * otherwise an offline server would be hit once per render.
	 */
	ensureRange(range: { from: string; to: string }): void {
		this.lastRange = range;
		if (this.settings.servers.length === 0) return;
		const window = this.fetchWindow(range);
		if (!this.needsFetch(window)) return;
		const key = `${window.from}..${window.to}`;
		const now = Date.now();
		if (this.lastServerAttempt && this.lastServerAttempt.window === key && now - this.lastServerAttempt.at < RETRY_QUIET_MS) {
			return;
		}
		void this.refreshServers(false, range);
	}

	/** Start a round for any server whose own refresh interval has elapsed. */
	private tickServers(): void {
		const now = Date.now();
		const due = this.settings.servers.some((server) => {
			const last = this.serverAttempts.get(server.id) ?? 0;
			const minutes = Math.max(1, Math.round(server.refreshMinutes) || DEFAULT_REFRESH_MINUTES);
			return now - last >= minutes * 60_000;
		});
		if (due) void this.refreshServers(true);
	}

	/** The window a fetch should cover: the visible range, one month each side. */
	private fetchWindow(range: { from: string; to: string }): { from: string; to: string } {
		const padded = { from: addDays(range.from, -31), to: addDays(range.to, 31) };
		// Never ask for more than a year at a time; beyond that, fetch only what
		// is actually on screen.
		return diffDays(padded.from, padded.to) > MAX_FETCH_DAYS ? range : padded;
	}

	/** The keys of one server's ticked calendars. */
	private serverCalendarKeys(server: CalDavServer): string[] {
		const out: string[] = [];
		for (const key of Object.keys(this.settings.calendars)) {
			const parts = caldavKeyParts(key);
			if (parts && parts.serverId === server.id) out.push(key);
		}
		return out;
	}

	/** True when some ticked server calendar's cache does not cover `window`. */
	private needsFetch(window: { from: string; to: string }): boolean {
		for (const server of this.settings.servers) {
			for (const key of this.serverCalendarKeys(server)) {
				const cached = this.settings.cache[key];
				if (!cached || cached.from > window.from || cached.to < window.to) return true;
			}
		}
		return false;
	}

	/**
	 * Fetch every ticked server calendar unless `force` is false and the cache
	 * already covers the window. A failure keeps the previous cache — that is
	 * what the faint "offline · last synced" note in the header is about.
	 */
	async refreshServers(force: boolean, range?: { from: string; to: string }): Promise<void> {
		// No server, no network: this returns before the first `await`.
		if (this.settings.servers.length === 0) {
			if (this.offline || this.lastSyncAt !== 0) {
				this.offline = false;
				this.invalidateEvents();
				this.renderViews();
			}
			return;
		}
		if (this.fetching) return;

		// Servers with nothing ticked are not worth a round: this is also what
		// keeps a freshly added, still-empty server from re-rendering every tick.
		if (!this.settings.servers.some((server) => this.serverCalendarKeys(server).length > 0)) {
			if (this.offline) {
				this.offline = false;
				this.renderViews();
			}
			return;
		}

		const window = this.fetchWindow(range ?? this.lastRange);
		if (!force && !this.needsFetch(window)) return;

		this.fetching = true;
		this.lastServerAttempt = { window: `${window.from}..${window.to}`, at: Date.now() };
		const start = new Date(`${window.from}T00:00:00`);
		const end = new Date(`${window.to}T23:59:59`);

		let changed = false;
		let failures = 0;
		// Only the first failing round says so; a server that stays down must not
		// raise a notice every interval.
		const announce = force || !this.offline;

		try {
			for (const server of this.settings.servers) {
				const keys = this.serverCalendarKeys(server);
				if (keys.length === 0) continue;
				this.serverAttempts.set(server.id, Date.now());
				const password = this.serverPassword(server);

				for (const key of keys) {
					const parts = caldavKeyParts(key);
					if (!parts) continue;
					const label = this.settings.calendars[key]?.name || parts.path;
					if (password === null) {
						// Either no secret is named or Obsidian's secret storage is not
						// there: refuse rather than fetch anonymously.
						failures++;
						if (announce) {
							console.warn("Lam: no password in secret storage for", server.name, parts.path);
							new Notice(`Lam: ${label} — no password is stored for ${server.name}.`);
						}
						continue;
					}
					try {
						const ics = await fetchCalendarIcs(
							server.url,
							server.username,
							password,
							parts.path,
							start,
							end,
						);
						// The same ical.js path as a vault file: REPORT bodies become
						// exactly the occurrences a `.ics` file would produce.
						const calendar = IcsCalendar.parse(ics);
						const events = calendar ? calendar.occurrences(window.from, window.to) : [];
						if (this.rememberFetch(key, window, events)) changed = true;
						this.lastSyncAt = Date.now();
					} catch (error) {
						failures++;
						console.error("Lam: calendar fetch failed", key, error);
						if (announce) new Notice(`Lam: ${label} — ${message(error)}`);
					}
				}
			}

			this.offline = failures > 0;
			if (changed) await this.saveData(this.settings);
			this.invalidateEvents();
			this.renderViews();
		} finally {
			this.fetching = false;
		}
	}

	/**
	 * Keep `entry` for a server calendar, rewritten only when the fetch actually
	 * changed something — so a steady calendar does not rewrite data.json every
	 * few minutes.
	 */
	private rememberFetch(
		key: string,
		window: { from: string; to: string },
		events: CalDavCacheEntry["events"],
	): boolean {
		const cached = this.settings.cache[key];
		if (
			cached &&
			cached.from === window.from &&
			cached.to === window.to &&
			cached.events.length === events.length &&
			cached.events.every((event, index) => sameOccurrence(event, events[index]))
		) {
			return false;
		}
		this.settings.cache[key] = {
			fetchedAt: Date.now(),
			from: window.from,
			to: window.to,
			events,
		};
		return true;
	}

	/* ---------------- calendar files ---------------- */

	/**
	 * Bring the in-memory calendars in step with the folder: files that are gone
	 * are dropped, files whose mtime moved are re-read and re-parsed, and new
	 * files are picked up. With `force`, every file is re-read even when its
	 * mtime looks unchanged.
	 */
	async syncCalendars(force: boolean): Promise<void> {
		const paths = listIcsFiles(this.vaultPaths(), this.settings.calendarFolder);

		let changed = false;
		const present = new Set(paths);
		for (const path of Array.from(this.calendars.keys())) {
			if (present.has(path)) continue;
			this.calendars.delete(path);
			changed = true;
		}

		for (const path of paths) {
			const mtime = await this.mtimeOf(path);
			if (mtime === null) continue;
			const known = this.calendars.get(path);
			if (!force && known && known.mtime === mtime) continue;
			this.calendars.set(path, { mtime, calendar: await this.readCalendar(path) });
			changed = true;
		}

		const nextSettings = reconcileCalendarSettings(
			calendarEntries(paths, this.settings.calendarFolder, this.settings.calendars),
			this.settings.calendars,
			// Server calendars are keyed `caldav:…` and are not this function's
			// business: carry them over so a vault poll never deletes one.
			caldavSettings(this.settings.calendars),
		);
		if (nextSettings) this.settings.calendars = nextSettings;

		if (!changed && !nextSettings) return;
		if (nextSettings) await this.saveData(this.settings);
		this.invalidateEvents();
		this.renderViews();
	}

	/**
	 * The file's mtime, via `adapter.stat` — the one signal that a `.ics` file
	 * changed. `null` when the file is unreadable, which reads as "leave it be".
	 */
	private async mtimeOf(path: string): Promise<number | null> {
		try {
			const stat = await this.app.vault.adapter.stat(path);
			return stat ? stat.mtime : null;
		} catch {
			return null;
		}
	}

	/**
	 * Read and parse one file. `adapter.read` rather than `vault.read`: these are
	 * not Markdown, and the adapter works for any file, on mobile too.
	 */
	private async readCalendar(path: string): Promise<IcsCalendar | null> {
		let source: string;
		try {
			source = await this.app.vault.adapter.read(path);
		} catch (error) {
			console.error("Lam: could not read calendar file", path, error);
			return null;
		}
		const calendar = IcsCalendar.parse(source);
		if (!calendar) console.error("Lam: not a usable iCalendar file", path);
		return calendar;
	}

	/**
	 * Expand every shown calendar into occurrences for one window: the `.ics`
	 * files just parsed, and each server calendar's cache sliced to the window.
	 * Occurrences that both sources know about are collapsed to one — see
	 * `dedupeEvents`.
	 */
	private buildEvents(from: string, to: string): CalendarEvent[] {
		const out: CalendarEvent[] = [];
		for (const [path, file] of this.calendars) {
			const settings = this.settings.calendars[path];
			if (!file.calendar || settings?.show === false) continue;
			const name = calendarName(path);
			const color = settings?.color ?? paletteColor(0);
			for (const occurrence of file.calendar.occurrences(from, to)) {
				out.push({
					uid: occurrence.uid,
					title: occurrence.title,
					allDay: occurrence.allDay,
					start: occurrence.start,
					end: occurrence.end,
					location: occurrence.location,
					description: occurrence.description,
					calendarPath: path,
					calendarName: name,
					color,
					source: "vault",
				});
			}
		}

		for (const [key, entry] of Object.entries(this.settings.cache)) {
			const parts = caldavKeyParts(key);
			if (!parts) continue;
			const settings = this.settings.calendars[key];
			if (!settings || settings.show === false) continue;
			const name = settings.name || parts.path.replace(/\/+$/, "").split("/").pop() || parts.path;
			for (const occurrence of entry.events) {
				if (!occursWithin(occurrence, from, to)) continue;
				out.push({
					uid: occurrence.uid,
					title: occurrence.title,
					allDay: occurrence.allDay,
					start: occurrence.start,
					end: occurrence.end,
					location: occurrence.location,
					description: occurrence.description,
					calendarPath: key,
					calendarName: name,
					color: settings.color,
					source: "caldav",
				});
			}
		}

		const merged = dedupeEvents(out);
		merged.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
		return merged;
	}

	private handleVaultChange(file: TAbstractFile): void {
		if (!isCalendarFile(file.path, this.settings.calendarFolder)) return;
		this.scheduleCalendarSync();
	}

	private scheduleCalendarSync(): void {
		if (this.syncTimer !== null) window.clearTimeout(this.syncTimer);
		this.syncTimer = window.setTimeout(() => {
			this.syncTimer = null;
			void this.syncCalendars(false);
		}, CALENDAR_SYNC_DELAY);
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
			new Notice("Lam: the note holding this task no longer exists.");
			return;
		}

		const api = this.tasksApi();
		let failure: string | null = null;

		await this.app.vault.process(file, (data) => {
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
				const toggled = toggleTaskLine(lines[index]);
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
		this.fileTasks.delete(file.path);
		await this.rebuildTasks();
		this.renderViews();
	}

	async openTask(task: VaultTask): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(task.file);
		if (!(file instanceof TFile)) {
			new Notice("Lam: the note holding this task no longer exists.");
			return;
		}
		const leaf = this.app.workspace.getLeaf("tab");
		const state = { eState: { line: task.line } } as OpenViewState;
		await leaf.openFile(file, state);
	}

	/* ---------------- rendering ---------------- */

	renderViews(): void {
		for (const type of VIEW_TYPES) {
			for (const leaf of this.app.workspace.getLeavesOfType(type)) {
				if (leaf.view instanceof LamViewBase) leaf.view.redraw();
			}
		}
		for (const block of Array.from(this.blocks)) block.render();
	}

	/**
	 * Drop anything that is not one of the two current views: a leaf left over
	 * from an earlier version's view type, and duplicate copies of the two we
	 * do have. Runs once on load, before the first render.
	 */
	private detachLegacyLeaves(): void {
		const current = new Set(VIEW_TYPES);
		const stale: WorkspaceLeaf[] = [];
		this.app.workspace.iterateAllLeaves((leaf) => {
			const type = leaf.view.getViewType();
			if (!type.startsWith("lam")) return;
			// An unknown `lam…` type is a view this version no longer registers;
			// a second leaf of a current type would be a duplicate pane.
			if (!current.has(type) || this.app.workspace.getLeavesOfType(type).indexOf(leaf) > 0) {
				stale.push(leaf);
			}
		});
		// Detach after the sweep: detaching while iterating skips leaves.
		for (const leaf of stale) leaf.detach();
	}

	/** The sidebar: one compact month, reused when it is already open. */
	async activateView(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_LAM);
		if (existing.length > 0) {
			await this.app.workspace.revealLeaf(existing[0]);
			void this.syncCalendars(false);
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
			void this.syncCalendars(false);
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

/**
 * The servers stored in data.json, cleaned field by field. Anything that is not
 * a plausible server record is skipped rather than trusted, and a missing id or
 * interval is filled in — a hand-edited file must not break the plugin.
 */
function readServers(raw: unknown): CalDavServer[] {
	if (!Array.isArray(raw)) return [];
	const out: CalDavServer[] = [];
	const seen = new Set<string>();
	for (const value of raw) {
		if (!value || typeof value !== "object") continue;
		const entry = value as Partial<CalDavServer>;
		const url = typeof entry.url === "string" ? entry.url.trim() : "";
		if (url === "") continue;
		let id = typeof entry.id === "string" ? entry.id.trim() : "";
		if (id === "" || seen.has(id)) id = newServerId(out);
		seen.add(id);
		const minutes = Number(entry.refreshMinutes);
		out.push({
			id,
			name: typeof entry.name === "string" && entry.name.trim() !== "" ? entry.name.trim() : url,
			url,
			username: typeof entry.username === "string" ? entry.username.trim() : "",
			owner: typeof entry.owner === "string" ? entry.owner.trim() : "",
			// Only a secret NAME is ever read back; the password itself lives in
			// Obsidian's secret storage and nowhere else.
			secretId: typeof entry.secretId === "string" ? entry.secretId.trim() : "",
			refreshMinutes: Number.isFinite(minutes) && minutes >= 1 ? Math.round(minutes) : DEFAULT_REFRESH_MINUTES,
		});
	}
	return out;
}

/** The cached occurrences stored in data.json, cleaned field by field. */
function readCache(raw: unknown): Record<string, CalDavCacheEntry> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: Record<string, CalDavCacheEntry> = {};
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		if (!value || typeof value !== "object") continue;
		const entry = value as Partial<CalDavCacheEntry>;
		if (typeof entry.from !== "string" || typeof entry.to !== "string") continue;
		if (!Array.isArray(entry.events)) continue;
		const events = entry.events.filter(
			(event): event is CalDavCacheEntry["events"][number] =>
				!!event && typeof event === "object" && typeof (event as { uid?: unknown }).uid === "string",
		);
		out[key] = {
			fetchedAt: typeof entry.fetchedAt === "number" ? entry.fetchedAt : 0,
			from: entry.from,
			to: entry.to,
			events,
		};
	}
	return out;
}
