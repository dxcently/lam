/** Lam's plugin class: it wires the modules below and does nothing else. */

import {
	MarkdownRenderChild,
	Notice,
	Plugin,
	TFile,
	type SecretStorage,
	type WorkspaceLeaf,
} from "obsidian";
import type { DiscoveredCalendar } from "./caldav";
import { addDays, todayYmd } from "./dates";
import { CALENDAR_POLL_MS } from "./icsFiles";
import { EventIndex } from "./model";
import type { OwnEventDraft } from "./own";
import type { EventState } from "./passed";
import { DEFAULT_STATUSES } from "./statuses";
import type {
	CalDavServer,
	CalendarEvent,
	EventSeed,
	LamData,
	TaskFormat,
	TaskInstance,
	TaskStatus,
	VaultTask,
} from "./types";
import {
	EventFormModal,
	type CalendarChoice,
	type FormTarget,
	type OwnCalendarHost,
	type SaveOutcome,
} from "./ui/eventForm";
import { OpenPicker, type OpenChoice, type OpenFound } from "./ui/openPicker";
import { indexInstances, hitNote, openHits, openSearchRange, type OpenHit } from "./openSearch";
import { parseQuery } from "./search";
import { tasksColor } from "./sources";
import { LamPanelView } from "./ui/panel";
import { DEFAULT_SETTINGS, LamSettingTab } from "./ui/settings";
import { LamSidebarView } from "./ui/sidebar";
import { LamViewBase, VIEW_TYPE_LAM, VIEW_TYPE_LAM_PANEL, renderLamBlock, showEventModal, type LamHost } from "./ui/view";
import * as calendarFiles from "./calendarFiles";
import * as caldavEditing from "./caldavEditing";
import * as doneMarks from "./doneMarks";
import * as icons from "./eventIcon";
import * as ownSync from "./ownSync";
import * as publishing from "./publishing";
import * as secrets from "./secrets";
import * as serverCalendars from "./serverCalendars";
import * as settingsData from "./settingsData";
import * as taskSync from "./taskSync";
import type { CalendarFile } from "./calendarFiles";
import type { OwnFile } from "./ownSync";
import type { FileTasks } from "./taskSync";
import type { ServerResource } from "./serverCalendars";

/** How often the server refresh intervals are checked, in milliseconds. */
const SERVER_TICK_MS = 30_000;

/** Every view type this plugin owns; anything else under `lam-` is left over. */
const VIEW_TYPES = [VIEW_TYPE_LAM, VIEW_TYPE_LAM_PANEL];

export default class LamPlugin extends Plugin implements LamHost, OwnCalendarHost {
	settings: LamData = {
		...DEFAULT_SETTINGS,
		calendars: {},
		servers: [],
		cache: {},
		published: {},
		doneEvents: {},
		eventIcons: {},
		recentIcons: [],
	};

	tasks: VaultTask[] = [];
	/** Every `.ics` file in the calendar folder, keyed by vault path. */
	readonly calendars = new Map<string, CalendarFile>();
	/** Lam's own calendar file, once it has been read. */
	ownFile: OwnFile | null = null;
	/** When the own file's folder was last listed, for a sync-conflict copy. */
	lastConflictScan = 0;
	/** Set when a vault event named a conflict copy: scan now, throttle or not. */
	conflictScanWanted = false;
	/** Every fetched server resource, per calendar key then UID. Memory only. */
	readonly serverResources = new Map<string, Map<string, ServerResource>>();
	/** Calendars a write was refused on (401/403), read-only until next Discover. */
	readonly writeDenied = new Set<string>();
	/** Servers Lam will not contact (plain http, an address it cannot read): said once. */
	readonly urlRefusals = new Set<string>();
	/** Note renames whose server-side `PUT` failed; retried after the next refresh. */
	pendingNoteRenames: { oldPath: string; newPath: string }[] = [];
	rebuildTimer: number | null = null;
	syncTimer: number | null = null;
	publishTimer: number | null = null;
	/** True while a publish round is in flight, so two cannot overlap. */
	publishing = false;
	/** True when the last publish round failed — the faint offline note says so. */
	publishFailed = false;
	/** When a publish was last attempted, so the server's interval is honoured. */
	lastPublishAttempt = 0;
	/** Bumped whenever the parsed events or the settings shaping them change. */
	eventsVersion = 0;
	/** The status table in force: the user's Tasks statuses, else Tasks' defaults. */
	statuses: TaskStatus[] = DEFAULT_STATUSES.map((status) => ({ ...status }));
	/** mtime of the Tasks `data.json` the table was read from, so a change re-reads it. */
	statusesMtime = -1;
	/** The notation Tasks is configured to write; a line with no fields uses it. */
	taskFormat: TaskFormat = "emoji";
	/** True when Tasks puts a repeat's next occurrence below the done line. */
	recurrenceOnNextLine = false;
	/** Each note's tasks as last built; `rebuildTasks` swaps the whole map in. */
	fileTasks: Map<string, FileTasks> = new Map();
	readonly blocks = new Set<LamBlock>();
	/** The last event index built, keyed by the window it covers. */
	eventIndexCache: { key: string; version: number; index: EventIndex } | null = null;
	/** The one task index, built from `tasks` — shared by every view. */
	taskIndexCache: Map<string, TaskInstance[]> | null = null;
	/** The day the task index was built for, so midnight rolls it over. */
	taskIndexDay = "";
	/** True while a server round is in flight, so two views cannot start two. */
	fetching = false;
	/** True when the last server round had a failure — the cache is being shown. */
	offline = false;
	/** When a server fetch last succeeded, for the "last synced HH:MM" note. */
	lastSyncAt = 0;
	/** When each server was last asked, so its own interval is honoured. */
	readonly serverAttempts = new Map<string, number>();
	/** The last window a server fetch was attempted for, to stop retry storms. */
	lastServerAttempt: { window: string; at: number } | null = null;
	/** The range the views last asked for; periodic refreshes reuse it. */
	lastRange: { from: string; to: string } = { from: todayYmd(), to: addDays(todayYmd(), 30) };

	async onload(): Promise<void> {
		await this.loadSettings();
		// The status table has to be known BEFORE any line is parsed: a task's
		// checkbox character only means what the user's Tasks settings say.
		await taskSync.refreshStatuses(this, false);

		this.registerView(VIEW_TYPE_LAM, (leaf: WorkspaceLeaf) => new LamSidebarView(leaf, this));
		this.registerView(VIEW_TYPE_LAM_PANEL, (leaf: WorkspaceLeaf) => new LamPanelView(leaf, this));
		// An `.ics` file opens the full panel, not a blank tab (`openFile.ts`).
		this.registerExtensions(["ics"], VIEW_TYPE_LAM_PANEL);

		this.addRibbonIcon("calendar-days", "Open Lam", () => {
			void this.activateView();
		});

		this.addCommand({
			id: "open",
			name: "Open Lam…",
			icon: "calendar-days",
			callback: () => {
				new OpenPicker(
					this.app,
					[
						{ label: "Sidebar", icon: "panel-right", open: () => void this.activateView() },
						{ label: "Full calendar", icon: "maximize-2", open: () => void this.activatePanel() },
					],
					(query) => this.openFound(query),
				).open();
			},
		});

		this.addCommand({
			id: "open-calendar",
			name: "Open calendar view",
			icon: "panel-right",
			callback: () => {
				void this.activateView();
			},
		});

		this.addCommand({
			id: "open-full-calendar",
			name: "Open full calendar",
			icon: "maximize-2",
			callback: () => {
				void this.activatePanel();
			},
		});

		this.addCommand({
			id: "reload-calendars",
			name: "Refresh calendars",
			icon: "refresh-cw",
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
		this.registerEvent(this.app.vault.on("create", (file) => calendarFiles.handleVaultChange(this, file)));
		this.registerEvent(this.app.vault.on("modify", (file) => calendarFiles.handleVaultChange(this, file)));
		this.registerEvent(this.app.vault.on("delete", (file) => calendarFiles.handleVaultChange(this, file)));
		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				calendarFiles.handleRename(this, file, oldPath);
			}),
		);
		this.registerInterval(window.setInterval(() => void this.syncCalendars(false), CALENDAR_POLL_MS));
		this.registerDomEvent(window, "focus", () => void this.syncCalendars(false));
		// A 30 s tick that starts a server round only for the servers whose own
		// interval has elapsed; with no server it costs one array length check.
		this.registerInterval(window.setInterval(() => serverCalendars.tickServers(this), SERVER_TICK_MS));

		// Tasks: the metadata cache already tracks every Markdown note. One debounced
		// rebuild answers every event, and nothing is dropped before it lands.
		this.registerEvent(
			this.app.metadataCache.on("changed", () => {
				taskSync.scheduleTaskRebuild(this);
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				if (file instanceof TFile) taskSync.scheduleTaskRebuild(this);
			}),
		);
		this.registerEvent(
			this.app.vault.on("rename", () => {
				taskSync.scheduleTaskRebuild(this);
			}),
		);

		this.detachLegacyLeaves();
		void this.syncCalendars(true);
		void serverCalendars.refreshServers(this, true);
		void this.rebuildTasks().then(() => this.publishOwn());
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
		if (this.publishTimer !== null) {
			window.clearTimeout(this.publishTimer);
			this.publishTimer = null;
		}
	}

	/* ---------------- settings ---------------- */

	async loadSettings(): Promise<void> {
		const loaded = await settingsData.loadLamData(this);
		// The migration's name is written back even when it changed nothing else.
		if (loaded.changed) await this.saveSettings();
		if (loaded.turnedOff) {
			new Notice(
				"Lam now reads all task formats. Publishing tasks to the server was turned off — re-enable it in settings after choosing what to exclude.",
			);
		}
	}

	async saveSettings(): Promise<void> {
		// Settings feed both indexes, so everything derived from them is stale.
		this.invalidateEvents();
		this.taskIndexCache = null;
		await this.saveData(this.settings);
	}

	invalidateEvents(): void {
		this.eventsVersion++;
		this.eventIndexCache = null;
	}

	/* ---------------- LamHost ---------------- */

	vaultPaths(): string[] {
		return this.app.vault.getFiles().map((file) => file.path);
	}

	calendarUids(path: string): readonly string[] {
		return this.calendars.get(path)?.calendar?.uids() ?? [];
	}

	getEventIndex(range: { from: string; to: string }): EventIndex {
		const key = `${range.from}..${range.to}`;
		const cached = this.eventIndexCache;
		if (cached && cached.key === key && cached.version === this.eventsVersion) return cached.index;
		const index = new EventIndex(calendarFiles.buildEvents(this, range.from, range.to));
		this.eventIndexCache = { key, version: this.eventsVersion, index };
		return index;
	}

	getTasks(): VaultTask[] {
		return this.tasks;
	}

	getTaskIndex(): Map<string, TaskInstance[]> {
		return taskSync.taskIndex(this);
	}

	/** Re-read every calendar file — and every server calendar — now. */
	async refreshCalendars(): Promise<void> {
		await this.syncCalendars(true);
		await serverCalendars.refreshServers(this, true);
		this.renderViews();
	}

	/* ---------------- what the modules are called through ---------------- */

	async syncCalendars(force: boolean): Promise<void> {
		await calendarFiles.syncCalendars(this, force);
	}

	schedulePublish(): void {
		publishing.schedulePublish(this);
	}

	async publishOwn(): Promise<void> {
		await publishing.publishOwn(this);
	}

	async retryNoteRenames(): Promise<boolean> {
		return caldavEditing.retryNoteRenames(this);
	}

	secretStorage(): SecretStorage | null {
		return secrets.secretStorage(this);
	}

	serverPassword(server: CalDavServer): string | null {
		return secrets.serverPassword(this, server);
	}

	isOffline(): boolean {
		return serverCalendars.isOffline(this);
	}

	lastSyncLabel(): string {
		return serverCalendars.lastSyncLabel(this);
	}

	ensureRange(range: { from: string; to: string }): void {
		serverCalendars.ensureRange(this, range);
	}

	async applyDiscovery(serverId: string, found: readonly DiscoveredCalendar[]): Promise<void> {
		await serverCalendars.applyDiscovery(this, serverId, found);
	}

	eventCalendars(): CalendarChoice[] {
		return serverCalendars.eventCalendars(this);
	}

	ownCalendarPath(): string {
		return ownSync.ownCalendarPath(this);
	}

	async readOwnDraft(event: CalendarEvent): Promise<OwnEventDraft | null> {
		return ownSync.readOwnDraft(this, event);
	}

	async rebuildTasksNow(): Promise<void> {
		return taskSync.rebuildTasksNow(this);
	}

	async rebuildTasks(): Promise<void> {
		await taskSync.rebuildTasks(this);
	}

	taskStatuses(): TaskStatus[] {
		return this.statuses;
	}

	async openTask(task: VaultTask): Promise<void> {
		return taskSync.openTask(this, task);
	}

	async toggleTask(task: VaultTask): Promise<void> {
		return taskSync.toggleTask(this, task);
	}

	async toggleTaskOn(task: VaultTask, day: string): Promise<void> {
		return taskSync.toggleTaskOn(this, task, day);
	}

	async setTaskStatus(task: VaultTask, symbol: string): Promise<void> {
		return taskSync.setTaskStatus(this, task, symbol);
	}

	async setTaskStatusOn(task: VaultTask, day: string, symbol: string): Promise<void> {
		return taskSync.setTaskStatusOn(this, task, day, symbol);
	}

	async toggleEventDone(event: CalendarEvent): Promise<void> {
		return doneMarks.toggleEventDone(this, event);
	}

	async setEventIcon(event: CalendarEvent, icon: string): Promise<void> {
		await icons.setEventIcon(this, event, icon);
	}

	eventIcon(event: CalendarEvent): string {
		return icons.eventIcon(this, event);
	}

	async rememberIcon(icon: string): Promise<void> {
		await icons.rememberIcon(this, icon);
	}

	async setTaskIcon(task: VaultTask, icon: string): Promise<void> {
		return taskSync.setTaskIcon(this, task, icon);
	}

	eventState(event: CalendarEvent): EventState {
		return doneMarks.eventState(this, event);
	}

	isEventDone(event: CalendarEvent): boolean {
		return doneMarks.isEventDone(this, event);
	}

	newDraft(seed: EventSeed): OwnEventDraft {
		return ownSync.newDraft(seed);
	}

	createEvent(seed: EventSeed): void {
		new EventFormModal(this, this.newDraft(seed)).open();
	}

	editEvent(event: CalendarEvent): void {
		if (event.source === "own") {
			// The own calendar is ONE file, so the draft is found by UID, not by path.
			void this.readOwnDraft(event).then((draft) => {
				if (!draft) {
					new Notice("Lam: could not read that event's file.");
					return;
				}
				new EventFormModal(this, draft, { kind: "own", path: event.calendarPath }, "", event).open();
			}, (error: unknown) => {
				const reason = error instanceof Error ? error.message : String(error);
				new Notice(`Lam: could not read ${this.ownCalendarPath()} — ${reason}`);
			});
			return;
		}
		if (event.source !== "caldav") return;
		if (event.recurrenceOverride === true) {
			new Notice("Lam: that is one changed occurrence of a series — it is read-only.");
			return;
		}
		void caldavEditing.openServerEventForm(this, event.calendarPath, event.uid, event);
	}

	async deleteEvent(event: CalendarEvent): Promise<void> {
		await caldavEditing.deleteEvent(this, event);
	}

	async saveOwnEvent(draft: OwnEventDraft, existing: FormTarget | null): Promise<void> {
		await ownSync.saveOwnEvent(this, draft, existing);
	}

	async saveServerEvent(draft: OwnEventDraft, calendarKey: string, uid: string | null): Promise<SaveOutcome> {
		return caldavEditing.saveServerEvent(this, draft, calendarKey, uid);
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

	private detachLegacyLeaves(): void {
		const current = new Set(VIEW_TYPES);
		const stale: WorkspaceLeaf[] = [];
		this.app.workspace.iterateAllLeaves((leaf) => {
			const type = leaf.view.getViewType();
			if (!type.startsWith("lam")) return;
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

	/** The full calendar: a tab in the main workspace area, revealed not duplicated. */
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

	async openPanel(): Promise<void> {
		await this.activatePanel();
	}

	async openSidebar(): Promise<void> {
		await this.activateView();
	}

	/** Lam's own tab in Obsidian's settings window — what the pane menu's item opens. */
	openSettings(): void {
		// Obsidian's settings window is app-level and has no public type; the tab is
		// found by the id this plugin is registered under.
		const setting = (this.app as unknown as {
			setting?: { open(): void; openTabById(id: string): void };
		}).setting;
		if (!setting) return;
		setting.open();
		setting.openTabById(this.manifest.id);
	}

	/* ---------------- "Open Lam…": the picker's own search ---------------- */

	/** What the picker finds for a query: the calendar's events and tasks. */
	private openFound(query: string): OpenFound {
		const today = todayYmd();
		const range = openSearchRange(today);
		// A server calendar needs its window asked for; the rows it adds arrive later,
		// which is what `pending` tells the picker to wait for.
		this.ensureRange(range);
		const hits = openHits(
			{
				events: this.getEventIndex(range),
				tasks: indexInstances(this.getTaskIndex()),
				tasksColor: tasksColor(this.settings.calendars),
				state: (event) => this.eventState(event),
			},
			parseQuery(query),
			today,
		);
		return { choices: hits.map((hit) => this.hitChoice(hit)), pending: this.fetching };
	}

	/** One found item as a picker row: its emoji or colour, title, and date. */
	private hitChoice(hit: OpenHit): OpenChoice {
		return {
			label: hit.title,
			icon: "calendar-days",
			note: hitNote(hit),
			emoji: this.eventIcon(hit.event),
			dot: hit.color,
			open: () => void this.revealHit(hit),
		};
	}

	/** Show the full calendar on the item's day and open the item's own popup. */
	private async revealHit(hit: OpenHit): Promise<void> {
		await this.activatePanel();
		const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE_LAM_PANEL)[0];
		const view = leaf?.view;
		if (view instanceof LamPanelView) view.showDay(hit.day);
		showEventModal(this, hit.event);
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
