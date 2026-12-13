/**
 * Lam — a read-only calendar for Obsidian, in two views over one data layer.
 *
 * Two sources, one agenda:
 *   - events from the `.ics` files the calendar SOURCES cover: one file is one
 *     calendar, read with the vault adapter (so non-Markdown files work on
 *     mobile) and re-parsed only when its mtime moves. The default source is one
 *     folder, and it is the only one that exists until the user adds another or a
 *     server. Since 0.6.16 those sources are ONE list (`settings.sources`,
 *     `icsFiles.ts`): any number of vault folders, whose `.ics` files are read
 *     directly inside them, mixed with single `.ics` files from anywhere in the
 *     vault — same mtime check, same parser, same watcher, same de-duplication;
 *   - OPTIONALLY, events from CalDAV servers, fetched with Obsidian's
 *     `requestUrl` and cached per calendar in plugin data. With no server
 *     configured there is no client, no timer and no request at all;
 *   - tasks from the vault, in Obsidian Tasks format, read from the metadata
 *     cache and re-parsed when a note changes. What a checkbox character means
 *     is NEVER Lam's decision (0.6.8): the status table comes from the user's
 *     Obsidian Tasks settings (`statuses.ts`, read from the running plugin or
 *     its `data.json`, else Tasks' own four defaults), and a tick is delegated
 *     to that plugin whenever it is installed. Since 0.6.12 the tasks are also
 *     ONE MORE CALENDAR — `Tasks`, listed under `Lam` beside the own one — so
 *     they are shown, hidden, coloured and published like a calendar; nothing
 *     is written for it, and the tasks stay in their notes.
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
 * An event the clock has passed is drawn for what it is, and nothing is written
 * to say so (0.6.17, `passed.ts`): a plain event reads done — crossed out and
 * faded — while one that is a DEADLINE (a Canvas `event-assignment-…` entry, or
 * one of a calendar whose "Events are deadlines" switch is on) reads OVERDUE, in
 * normal text with a red `N d. late` label and its mark at full strength. The
 * user's own tri-state mark (`doneEvents`: done, or explicitly NOT done) always
 * wins over the clock, and both views re-decide it on a one-minute tick.
 *
 * The `ics` extension is registered to the FULL panel (0.6.1), so opening a
 * calendar file — from the file explorer, the quick switcher or a link — lands
 * here instead of in an empty tab. The path is decided by `resolveIcsTarget`
 * (`openFile.ts`): a calendar file filters the panel to that calendar for the
 * session (a chip in the header clears it, no setting is touched, and a
 * calendar hidden in settings is still shown), any other `.ics` in the vault is
 * parsed for the session only, and Lam's own calendar file filters the panel to
 * `Lam`. An already open panel is reused rather than stacked.
 *
 * Lam can change events in exactly two places:
 *
 *  - its OWN calendar (`own.ts`): a folder of one `.ics` file per event under
 *    `<calendar folder>/lam`, which Lam creates, edits and deletes;
 *  - a SERVER calendar whose collection grants `write`/`write-content` in its
 *    `DAV:current-user-privilege-set` (0.6.0). The privilege set is read at every
 *    Discover and every refresh; missing privilege information means read-only,
 *    and the collection the own calendar is published to is excluded because it
 *    is Lam's own mirror. An edit starts from the resource's fetched text (href,
 *    etag and body kept in memory per resource) and is `PUT` back with
 *    `If-Match`, so a `412` never overwrites a change made elsewhere.
 *
 * Every other calendar stays read-only: the exported `.ics` files and every
 * collection Lam may not write are only ever read. Optionally the own folder is
 * mirrored one-way to one CalDAV collection (`publish.ts`) — and, since 0.6.12,
 * the vault's dated OPEN tasks with it, one all-day `VEVENT` each
 * (`publishTasks.ts`). A published task is never read back as an event.
 *
 * data.json holds settings, the cached server occurrences and the published-event
 * hashes — never a password. Each password lives in Obsidian's secret storage;
 * data.json only keeps the name of that secret (`secretId`). The raw iCalendar of
 * each server resource is kept in memory only, for the session.
 */

import {
	MarkdownRenderChild,
	Notice,
	Plugin,
	TAbstractFile,
	TFile,
	type OpenViewState,
	type SecretStorage,
	type Vault,
	type WorkspaceLeaf,
} from "obsidian";
import {
	deleteCalendarObject,
	fetchCalendarObjects,
	fetchCalendarWritable,
	normalizeServerUrl,
	putCalendarObject,
	sendRequest,
	type CalendarResource,
	type DiscoveredCalendar,
} from "./caldav";
import {
	createEventRequest,
	deleteEventRequest,
	updateEventRequest,
	writeOutcome,
	type HttpRequest,
} from "./caldavWrite";
import { addDays, addMonths, diffDays, firstOfMonth, formatLocalDateTime, lastOfMonth, monthKey, pad2, parseLocalDateTime, todayYmd } from "./dates";
import {
	EventFormModal,
	type CalendarChoice,
	type FormTarget,
	type OwnCalendarHost,
	type SaveOutcome,
} from "./ui/eventForm";
import { pruneDoneEvents, readDoneEvents, toggleDoneEvent } from "./done";
import { IcsCalendar } from "./ics";
import {
	calendarEntries,
	calendarName,
	calendarPaths,
	CALENDAR_POLL_MS,
	isCoveredCalendar,
	paletteColor,
	readSources,
	reconcileCalendarSettings,
} from "./icsFiles";
import { clampUpcomingRange, EventIndex, buildTaskIndex } from "./model";
import {
	conflictCopyKind,
	contentHash,
	createEventIcs,
	eventIcs,
	folderOf,
	isLamCalendar,
	isOwnFile,
	mergeOwnCalendars,
	newUid,
	OWN_CALENDAR_NAME,
	ownFileName,
	ownFilePath,
	ownFolderFrom,
	parseOwnCalendar,
	parseOwnEvent,
	removeOwnEvent,
	renameNoteInIcs,
	renameNoteInOwnCalendar,
	updateEventInCalendar,
	upsertOwnEvent,
	type OwnEventDraft,
} from "./own";
import { LamPanelView } from "./ui/panel";
import { eventState as eventRowState, type EventState } from "./passed";
import { publishDiff, type LocalEvent } from "./publish";
import { isPublishedTask, taskPublishSet } from "./publishTasks";
import { DEFAULT_REFRESH_MINUTES, DEFAULT_SETTINGS, LamSettingTab } from "./ui/settings";
import { LamSidebarView } from "./ui/sidebar";
import {
	caldavKey,
	caldavKeyParts,
	dedupeEvents,
	newServerId,
	nonVaultSettings,
	occursWithin,
	OWN_KEY,
	sameOccurrence,
	serverSectionTitle,
	TASKS_KEY,
	tasksShown,
	withTasksCalendar,
} from "./sources";
import { makeTask, setStatusChar, statusChar, toggleTaskLine } from "./tasks";
import { DEFAULT_STATUSES, isDoneType, nextSymbol, normaliseStatuses, statusOf } from "./statuses";
import type {
	CalDavCacheEntry,
	CalDavServer,
	CalendarEvent,
	CalendarSettings,
	EventSeed,
	LamData,
	TaskInstance,
	TaskStatus,
	VaultTask,
} from "./types";
import { LamViewBase, VIEW_TYPE_LAM, VIEW_TYPE_LAM_PANEL, renderLamBlock, type LamHost } from "./ui/view";
import { clampHourHeight } from "./zoom";

/** How far either side of today's month the one task index reaches. */
const TASK_INDEX_MONTHS = 24;

/**
 * What `getTaskIndex` answers while the Tasks calendar is hidden (its own row in
 * the header's filter menu, or its toggle in Settings → Own calendar): one shared
 * empty map, so every view agrees and nothing is built per call.
 */
const NO_TASKS: Map<string, TaskInstance[]> = new Map();

/** Debounce for a burst of vault events (an exporter writing a file at once). */
const CALENDAR_SYNC_DELAY = 200;

/** How often the server refresh intervals are checked, in milliseconds. */
const SERVER_TICK_MS = 30_000;

/** How long after a local change the own calendar is published, in milliseconds. */
const PUBLISH_DELAY_MS = 2_000;

/**
 * What the own calendar is written to before being renamed into place: a temp
 * file the vault will not mistake for a calendar (0.6.17).
 */
const OWN_TEMP_SUFFIX = ".tmp";

/**
 * How long a numbered duplicate (`Lam 1.ics`) may have existed and still be taken
 * as a sync-conflict copy of the own file without sharing a UID with it — a day,
 * because that is how long a copy from a session earlier today looks new.
 */
const CONFLICT_COPY_FRESH_MS = 24 * 60 * 60 * 1000;

/**
 * How often the folder the own file lives in may be listed to look for a
 * sync-conflict copy (0.6.17). A calendar sync runs on every vault change and
 * every poll, and re-reading a whole vault root each time is not free; a conflict
 * copy that a vault event pointed at is scanned for at once, whatever this says.
 */
const CONFLICT_SCAN_MS = 30_000;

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

/**
 * Lam's own calendar — ONE file (0.6.17): its body kept as-is (an edit starts from
 * the exact text, so nothing Lam does not manage is lost), its parsed
 * occurrences, and every event as a draft by UID.
 */
interface OwnFile {
	path: string;
	mtime: number;
	source: string;
	calendar: IcsCalendar | null;
	/** Every event of the file the form can edit, keyed by UID. */
	drafts: Map<string, OwnEventDraft>;
}

/**
 * One calendar object on a server as the last fetch returned it: the href an
 * edit or delete is sent to, the etag that guards it, the body an edit starts
 * from (kept verbatim, so `VTIMEZONE`, `VALARM` and unknown properties survive),
 * and the note links it carries. Keyed by the event's UID.
 */
interface ServerResource {
	href: string;
	etag: string;
	data: string;
	notes: string[];
}

/**
 * The slice of the Tasks plugin's API this plugin uses: the one command that
 * ticks a task exactly as Tasks would, honouring the user's own status cycle,
 * recurrence and done-date. Nothing else about a task is Lam's to decide.
 */
interface TasksApi {
	executeToggleTaskDoneCommand(line: string, path: string): string;
}

/** Where the user's status table is read from when the plugin is not reachable. */
const TASKS_DATA_PATH = (configDir: string): string => `${configDir}/plugins/obsidian-tasks-plugin/data.json`;

interface FileTasks {
	mtime: number;
	tasks: VaultTask[];
}

export default class LamPlugin extends Plugin implements LamHost, OwnCalendarHost {
	settings: LamData = {
		...DEFAULT_SETTINGS,
		calendars: {},
		servers: [],
		cache: {},
		published: {},
		doneEvents: {},
	};

	private tasks: VaultTask[] = [];
	/** Every `.ics` file in the calendar folder, keyed by vault path. */
	private readonly calendars = new Map<string, CalendarFile>();
	/** Lam's own calendar file, once it has been read. */
	private ownFile: OwnFile | null = null;
	/** When the own file's folder was last listed, for a sync-conflict copy. */
	private lastConflictScan = 0;
	/** Set when a vault event named a conflict copy: scan now, throttle or not. */
	private conflictScanWanted = false;
	/**
	 * Every fetched server resource, per calendar key then UID — the href, etag
	 * and body a write needs. Memory only: data.json keeps occurrences, never
	 * response bodies.
	 */
	private readonly serverResources = new Map<string, Map<string, ServerResource>>();
	/**
	 * Calendars a write was refused on (401/403). They stay read-only until the
	 * next Discover, even if a later privilege read would allow a write.
	 */
	private readonly writeDenied = new Set<string>();
	/**
	 * Note renames whose server-side `PUT` failed. Retried after the next refresh,
	 * which carries fresh bodies — a rename in the vault is never blocked by it.
	 */
	private pendingNoteRenames: { oldPath: string; newPath: string }[] = [];
	private rebuildTimer: number | null = null;
	private syncTimer: number | null = null;
	private publishTimer: number | null = null;
	/** True while a publish round is in flight, so two cannot overlap. */
	private publishing = false;
	/** True when the last publish round failed — the faint offline note says so. */
	private publishFailed = false;
	/** When a publish was last attempted, so the server's interval is honoured. */
	private lastPublishAttempt = 0;
	/** Bumped whenever the parsed events or the settings shaping them change. */
	private eventsVersion = 0;
	/**
	 * The status table in force: the user's Tasks statuses, read from the Tasks
	 * plugin (else its `data.json`, else Tasks' defaults). Everything about a
	 * checkbox character — what it renders, what a tap does, what the menu
	 * offers — comes from here.
	 */
	private statuses: TaskStatus[] = DEFAULT_STATUSES.map((status) => ({ ...status }));
	/** mtime of the Tasks `data.json` the table was read from, so a change re-reads it. */
	private statusesMtime = -1;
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
		// The status table has to be known BEFORE any line is parsed: a task's
		// checkbox character only means what the user's Tasks settings say.
		await this.refreshStatuses(false);

		this.registerView(VIEW_TYPE_LAM, (leaf: WorkspaceLeaf) => new LamSidebarView(leaf, this));
		this.registerView(VIEW_TYPE_LAM_PANEL, (leaf: WorkspaceLeaf) => new LamPanelView(leaf, this));
		// 0.6.1: an `.ics` file opens the full panel, not a blank tab — filtered to
		// that calendar, or on the day of one own-calendar event (`openFile.ts`).
		this.registerExtensions(["ics"], VIEW_TYPE_LAM_PANEL);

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
				this.handleRename(file, oldPath);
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
		// The tasks are read BEFORE the first publish, and the publish waits for
		// them: an empty task list would look like "every published task is gone"
		// and delete the whole mirrored set (0.6.12).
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
					// Absent means "not known to be writable", which is read-only:
					// the next Discover or refresh reads the real privilege set.
					...(entry.writable === true ? { writable: true } : {}),
					// "Events are deadlines" (0.6.17) — off unless it was switched on.
					...(entry.deadline === true ? { deadline: true } : {}),
				};
			}
		}

		// 0.6.16: the calendar folder and the additional files became ONE list of
		// sources (folders and `.ics` files alike). `readSources` migrates a 0.6.15
		// data.json on the way in — the old folder first, the old additional files
		// after it — so nothing the user configured is lost and every stored colour
		// still applies to its file path.
		const sources = readSources(stored.sources, stored.calendarFolder, stored.extraFiles);

		// 0.6.12: the separate `showTasks` flag became the Tasks CALENDAR's own
		// show/hide flag, which since 0.6.16 is the filter menu's "Show → Tasks"
		// kind switch. `withTasksCalendar` migrates the old value in, once.
		const migrated = withTasksCalendar(calendars, stored.showTasks);

		this.settings = {
			sources,
			// 0.6.17: the own calendar became ONE file, so `ownCalendarFile` replaces
			// `ownCalendarFolder`. The old folder is kept — untouched — until the
			// migration has folded its per-event files into the file, so a migration
			// that cannot finish loses nothing and simply runs again next load.
			ownCalendarFile: typeof stored.ownCalendarFile === "string" ? stored.ownCalendarFile.trim() : "",
			ownCalendarFolder:
				typeof stored.ownCalendarFolder === "string" ? stored.ownCalendarFolder.trim() : "",
			ownMigrated: stored.ownMigrated === true,
			calendars: migrated.calendars,
			servers: readServers(stored.servers),
			cache: readCache(stored.cache),
			publishServer: typeof stored.publishServer === "string" ? stored.publishServer.trim() : "",
			publishPath: typeof stored.publishPath === "string" ? stored.publishPath.trim() : "",
			publishTasks: stored.publishTasks !== false,
			published: readPublished(stored.published),
			// The done marks are Lam's own data, so they are pruned here — once, on
			// load — rather than on every render: nothing older than 400 days is kept.
			doneEvents: pruneDoneEvents(readDoneEvents(stored.doneEvents), todayYmd()),
			weekStart: readWeekStart(stored.weekStart, stored.weekStartsMonday),
			markerStyle: stored.markerStyle === "squares" ? "squares" : "dots",
			hourHeight: clampHourHeight(stored.hourHeight),
			showWeekNumbers: stored.showWeekNumbers === true,
			showDayNumbers: stored.showDayNumbers === true,
			// The filter menu's saved ticks (0.6.16). `showDone` is the old "Show done
			// items" setting under the menu's "Status → Done".
			showEvents: stored.showEvents !== false,
			showOpen: stored.showOpen !== false,
			showDone: stored.showDone === true,
			overdueOnToday: stored.overdueOnToday !== false,
			deadlineWarningDays: readWarningDays(stored.deadlineWarningDays),
			upcomingRangeDays: clampUpcomingRange(stored.upcomingRangeDays),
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
	 *
	 * `settings.calendars.tasks.show === false` (the Tasks calendar's flag — the
	 * header filter menu's "Tasks" row, and Settings → Own calendar) answers with
	 * nothing at all, so every consumer — both views and every ```lam``` block —
	 * hides tasks together and the index itself keeps being built and cached as
	 * usual.
	 */
	getTaskIndex(): Map<string, TaskInstance[]> {
		if (!tasksShown(this.settings.calendars)) return NO_TASKS;
		const today = todayYmd();
		if (!this.taskIndexCache || this.taskIndexDay !== today) {
			const month = monthKey(today);
			this.taskIndexCache = buildTaskIndex(this.tasks, {
				showDone: this.settings.showDone,
				overdueOnToday: this.settings.overdueOnToday,
				warningDays: this.settings.deadlineWarningDays,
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

	/**
	 * True when the last server round failed — the cache is what is on screen — or
	 * when the last publish round did (the mirror will be retried).
	 */
	isOffline(): boolean {
		return this.offline || this.publishFailed;
	}

	/** `last synced HH:MM`, or "" before the first successful fetch or publish. */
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
		// The Tasks plugin's status settings may have changed under us (statuses
		// edited, the plugin enabled or disabled): re-read them on this tick.
		void this.refreshStatuses(true);
		const due = this.settings.servers.some((server) => {
			const last = this.serverAttempts.get(server.id) ?? 0;
			const minutes = Math.max(1, Math.round(server.refreshMinutes) || DEFAULT_REFRESH_MINUTES);
			return now - last >= minutes * 60_000;
		});
		if (due) void this.refreshServers(true);

		// The published mirror runs on the same cadence as the server it publishes
		// to, so a device that made no local change still repairs a missed round.
		const target = this.publishTarget();
		if (target) {
			const minutes = Math.max(1, Math.round(target.server.refreshMinutes) || DEFAULT_REFRESH_MINUTES);
			if (now - this.lastPublishAttempt >= minutes * 60_000) void this.publishOwn();
		}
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
							console.warn("Lam: no password in secret storage for", server.url, parts.path);
							new Notice(`Lam: ${label} — no password is stored for ${serverSectionTitle(server)}.`);
						}
						continue;
					}
					const result = await this.loadCalendar(key, server, password, parts.path, window);
					if (result.ok) this.lastSyncAt = Date.now();
					else {
						failures++;
						if (announce) new Notice(`Lam: ${label} — ${result.error}`);
					}
					if (result.changed) changed = true;
				}
			}

			// A rename whose PUT failed is retried here, against the bodies the
			// refresh just fetched — it never held the rename in the vault back.
			if (await this.retryNoteRenames()) changed = true;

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

	/* ---------------- server resources and privileges ---------------- */

	/**
	 * Fetch ONE server calendar into the cache and into the in-memory resources.
	 *
	 * The occurrences take the same `ical.js` path a vault file does — a REPORT
	 * body becomes exactly the occurrences a `.ics` file would produce — and each
	 * object's href, etag and verbatim body are kept, because that is what an edit
	 * or a delete needs (`If-Match: <etag>` against the resource's own href).
	 * The collection's privilege set is re-read here too, so a calendar that
	 * gained or lost write access since the last Discover is noticed on its normal
	 * refresh. Returns whether the cache changed, and what failed.
	 */
	private async loadCalendar(
		key: string,
		server: CalDavServer,
		password: string,
		path: string,
		window: { from: string; to: string },
	): Promise<{ ok: boolean; changed: boolean; error: string }> {
		const start = new Date(`${window.from}T00:00:00`);
		const end = new Date(`${window.to}T23:59:59`);
		try {
			const { ics, resources } = await fetchCalendarObjects(
				server.url,
				server.username,
				password,
				path,
				start,
				end,
			);
			const calendar = IcsCalendar.parse(ics);
			const events = calendar ? calendar.occurrences(window.from, window.to) : [];
			const changed = this.rememberFetch(key, window, events);
			this.indexResources(key, resources);
			await this.readPrivileges(key);
			return { ok: true, changed, error: "" };
		} catch (error) {
			console.error("Lam: calendar fetch failed", key, error);
			return { ok: false, changed: false, error: message(error) };
		}
	}

	/** Replace one calendar's resource index from a fetched reply. */
	private indexResources(key: string, resources: readonly CalendarResource[]): void {
		const map = new Map<string, ServerResource>();
		for (const resource of resources) {
			const draft = parseOwnEvent(resource.data);
			const uid = draft?.uid ?? "";
			if (uid === "") continue;
			map.set(uid, {
				href: resource.href,
				etag: resource.etag,
				data: resource.data,
				notes: draft?.notes ?? [],
			});
		}
		this.serverResources.set(key, map);
	}

	/**
	 * The resource behind one event UID. A fresh session has no resources until
	 * its first fetch, and a window may not have covered the event, so a miss
	 * refetches that one calendar before giving up.
	 */
	private async ensureResource(key: string, uid: string): Promise<ServerResource | null> {
		const known = this.serverResources.get(key)?.get(uid);
		if (known) return known;
		await this.refreshServerCalendar(key);
		return this.serverResources.get(key)?.get(uid) ?? null;
	}

	/**
	 * Re-read a collection's privilege set and remember whether Lam may write it.
	 * A privilege read that fails — or that the server refuses — is read-only;
	 * and a calendar a write was refused on stays read-only until the next
	 * Discover (`writeDenied`), whatever a later read says.
	 */
	private async readPrivileges(key: string): Promise<void> {
		const target = this.serverFor(key);
		if (!target) return;
		let writable = false;
		try {
			writable = await fetchCalendarWritable(
				target.server.url,
				target.server.username,
				target.password,
				target.path,
			);
		} catch (error) {
			console.warn("Lam: could not read a calendar's privilege set", key, error);
		}
		const next = this.writeDenied.has(key) ? false : writable;
		const settings = this.settings.calendars[key];
		if (!settings || settings.writable === next) return;
		this.settings.calendars[key] = { ...settings, writable: next };
		await this.saveSettings();
	}

	/** The server, collection and password behind a `caldav:` key; `null` when unusable. */
	private serverFor(key: string): { server: CalDavServer; path: string; password: string } | null {
		const parts = caldavKeyParts(key);
		if (!parts) return null;
		const server = this.settings.servers.find((item) => item.id === parts.serverId);
		if (!server) return null;
		const password = this.serverPassword(server);
		return password === null ? null : { server, path: parts.path, password };
	}

	/**
	 * Refetch ONE server calendar right away — what a successful write does, so
	 * the view shows the change without waiting for the interval — and refresh the
	 * in-memory resources with it.
	 */
	async refreshServerCalendar(key: string): Promise<void> {
		const target = this.serverFor(key);
		if (!target) return;
		const result = await this.loadCalendar(key, target.server, target.password, target.path, this.fetchWindow(this.lastRange));
		if (!result.ok) return;
		if (result.changed) await this.saveData(this.settings);
		this.invalidateEvents();
		this.renderViews();
	}

	/**
	 * LamSettingTab: a Discover run's result. Every calendar of that server that
	 * Lam is already tracking takes the privilege set it just read, and the
	 * "refused" mark is cleared — a Discover is what re-opens a calendar a write
	 * was refused on.
	 */
	async applyDiscovery(serverId: string, found: readonly DiscoveredCalendar[]): Promise<void> {
		const byPath = new Map(found.map((calendar) => [calendar.path, calendar]));
		let changed = false;
		for (const [key, settings] of Object.entries(this.settings.calendars)) {
			const parts = caldavKeyParts(key);
			if (!parts || parts.serverId !== serverId) continue;
			this.writeDenied.delete(key);
			const calendar = byPath.get(parts.path);
			if (!calendar) continue;
			const name = settings.name || calendar.name;
			if (settings.writable === calendar.writable && settings.name === name) continue;
			this.settings.calendars[key] = { ...settings, name, writable: calendar.writable };
			changed = true;
		}
		if (changed) await this.saveSettings();
		this.renderViews();
	}

	/**
	 * The calendars a NEW event may go to: the own one first — always, and it is
	 * in the vault — then every server calendar whose privilege set granted write.
	 * The publish target is left out: that collection is Lam's own mirror, never a
	 * place to edit.
	 */
	eventCalendars(): CalendarChoice[] {
		const choices: CalendarChoice[] = [{ key: OWN_KEY, name: `${OWN_CALENDAR_NAME} (vault)` }];
		const publishKey = this.publishKey();
		const server: CalendarChoice[] = [];
		for (const [key, settings] of Object.entries(this.settings.calendars)) {
			const parts = caldavKeyParts(key);
			if (!parts || settings.writable !== true || key === publishKey) continue;
			const name = settings.name || parts.path.replace(/\/+$/, "").split("/").pop() || parts.path;
			server.push({ key, name });
		}
		server.sort((a, b) => a.name.localeCompare(b.name));
		return [...choices, ...server];
	}

	/** The `caldav:` key of the publish-target collection, or "" when unset. */
	publishKey(): string {
		const { publishServer, publishPath } = this.settings;
		return publishServer !== "" && publishPath !== "" ? caldavKey(publishServer, publishPath) : "";
	}

	/* ---------------- calendar files ---------------- */

	/**
	 * Bring the in-memory calendars in step with the folder AND the additional
	 * `.ics` files chosen by hand: files that are gone are dropped, files whose
	 * mtime moved are re-read and re-parsed, and new files are picked up. With
	 * `force`, every file is re-read even when its mtime looks unchanged.
	 *
	 * The own calendar comes first, and comes through three gates of its own
	 * (0.6.17): the one-time migration from the old per-event folder, the merge of
	 * any sync-conflict copy that landed beside the file, and then the read — so
	 * what the views see is always the file AFTER those two have run.
	 */
	async syncCalendars(force: boolean): Promise<void> {
		const ownPath = this.ownCalendarPath();
		await this.migrateOwnCalendar(ownPath);
		await this.mergeOwnConflicts(ownPath);

		const vaultPaths = this.vaultPaths();
		// Every `.ics` file the calendar sources cover right now. A source whose
		// path is gone is left out — its settings row says "(missing)" and its
		// events stop being served, rather than lingering in memory. The own file is
		// never one of them, even when the user put it inside a source folder: it is
		// Lam's to WRITE, not a read-only calendar.
		const paths = calendarPaths(this.settings.sources, vaultPaths, [ownPath]);

		let changed = await this.syncOwnFile(ownPath, force);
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

		let dirty = false;
		// The own calendar is a row in the calendar list like any other, so it gets
		// a palette colour the first time it is seen.
		if (!this.settings.calendars[OWN_KEY]) {
			this.settings.calendars = {
				...this.settings.calendars,
				[OWN_KEY]: { color: paletteColor(paths.length), show: true },
			};
			dirty = true;
		}

		// The Tasks calendar (0.6.12) is a row like the others: it gets the palette's
		// next colour the first time the vault is scanned, and keeps it after that.
		// `loadSettings` has already migrated the old `showTasks` flag into it.
		const tasks = this.settings.calendars[TASKS_KEY];
		if (!tasks) {
			this.settings.calendars = {
				...this.settings.calendars,
				[TASKS_KEY]: { color: paletteColor(paths.length + 1), show: true },
			};
			dirty = true;
		} else if (!tasks.color) {
			this.settings.calendars = {
				...this.settings.calendars,
				[TASKS_KEY]: { ...tasks, color: paletteColor(paths.length + 1) },
			};
			dirty = true;
		}

		// Every `.ics` file the sources cover is a calendar like any other: same
		// entries, same colour bookkeeping, in source order.
		const entries = calendarEntries(paths, this.settings.sources, this.settings.calendars);
		const nextSettings = reconcileCalendarSettings(
			entries,
			this.settings.calendars,
			// Server calendars are keyed `caldav:…` and the own one `own`: neither is
			// this function's business, so both are carried over untouched.
			nonVaultSettings(this.settings.calendars),
		);
		if (nextSettings) {
			this.settings.calendars = nextSettings;
			dirty = true;
		}

		if (!changed && !dirty) return;
		if (dirty) await this.saveData(this.settings);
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
	 *
	 * The filter menu's "Show → Events" tick (0.6.16) is answered here, with no
	 * events at all: it is a KIND switch, so it hides events in the grids as well
	 * as in the lists, exactly as the Tasks kind hides tasks.
	 */
	private buildEvents(from: string, to: string): CalendarEvent[] {
		const out: CalendarEvent[] = [];
		if (!this.settings.showEvents) return out;
		// A source may be the collection Lam publishes its own calendar to. Anything
		// carrying a published TASK (`X-LAM-TASK`, or a `lam-task-` UID) is Lam's
		// own mirror of a note line, never an event, so it is dropped on the way in
		// — a task must never be shown twice (0.6.12).
		for (const [path, file] of this.calendars) {
			const settings = this.settings.calendars[path];
			if (!file.calendar || settings?.show === false) continue;
			const name = calendarName(path);
			const color = settings?.color ?? paletteColor(0);
			for (const occurrence of file.calendar.occurrences(from, to)) {
				if (isPublishedTask(occurrence)) continue;
				out.push({
					uid: occurrence.uid,
					title: occurrence.title,
					allDay: occurrence.allDay,
					start: occurrence.start,
					end: occurrence.end,
					location: occurrence.location,
					description: occurrence.description,
					categories: occurrence.categories ?? [],
					status: occurrence.status ?? "confirmed",
					calendarPath: path,
					calendarName: name,
					color,
					source: "vault",
				});
			}
		}

		// Lam's own calendar: the one it writes, out of its one file. Its events
		// carry their linked notes, which is what the details modal lists.
		const own = this.settings.calendars[OWN_KEY];
		const ownFile = this.ownFile;
		if (own?.show !== false && ownFile?.calendar) {
			for (const occurrence of ownFile.calendar.occurrences(from, to)) {
				if (isPublishedTask(occurrence)) continue;
				out.push({
					uid: occurrence.uid,
					title: occurrence.title,
					allDay: occurrence.allDay,
					start: occurrence.start,
					end: occurrence.end,
					location: occurrence.location,
					description: occurrence.description,
					categories: occurrence.categories ?? [],
					status: occurrence.status ?? "confirmed",
					calendarPath: ownFile.path,
					calendarName: OWN_CALENDAR_NAME,
					color: own?.color ?? paletteColor(0),
					source: "own",
					notes: ownFile.drafts.get(occurrence.uid)?.notes ?? [],
					recurring: occurrence.recurring,
					recurrenceOverride: occurrence.override,
				});
			}
		}

		for (const [key, entry] of Object.entries(this.settings.cache)) {
			const parts = caldavKeyParts(key);
			if (!parts) continue;
			const settings = this.settings.calendars[key];
			if (!settings || settings.show === false) continue;
			const name = settings.name || parts.path.replace(/\/+$/, "").split("/").pop() || parts.path;
			const resources = this.serverResources.get(key);
			for (const occurrence of entry.events) {
				if (!occursWithin(occurrence, from, to)) continue;
				if (isPublishedTask(occurrence)) continue;
				out.push({
					uid: occurrence.uid,
					title: occurrence.title,
					allDay: occurrence.allDay,
					start: occurrence.start,
					end: occurrence.end,
					location: occurrence.location,
					description: occurrence.description,
					categories: occurrence.categories ?? [],
					status: occurrence.status ?? "confirmed",
					calendarPath: key,
					calendarName: name,
					color: settings.color,
					source: "caldav",
					// Note links live in the resource's own text, which is in memory
					// for this calendar; a calendar Lam may not write gets none.
					...(settings.writable === true ? { notes: resources?.get(occurrence.uid)?.notes ?? [] } : {}),
					recurring: occurrence.recurring,
					recurrenceOverride: occurrence.override,
				});
			}
		}

		const merged = dedupeEvents(out);
		merged.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
		return merged;
	}

	private handleVaultChange(file: TAbstractFile): void {
		const ownPath = this.ownCalendarPath();
		const own = isOwnFile(file.path, ownPath);
		const calendar = isCoveredCalendar(file.path, this.settings.sources);
		// A sync-conflict copy of the own file, landing beside it, is merged rather
		// than read: the pass that does it runs at the head of a calendar sync.
		const conflict = conflictCopyKind(file.path, ownPath) !== null;
		if (!calendar && !own && !conflict) return;
		if (conflict) this.conflictScanWanted = true;
		this.scheduleCalendarSync();
		// The own file changing — here or on another device — is republished.
		if (own) this.schedulePublish();
	}

	/**
	 * A rename reaches both jobs. An `.ics` file Lam watches needs a re-scan (and
	 * an own one a republish); a Markdown note that an own event links to needs the
	 * event's `X-LAM-NOTE`/`ATTACH` rewritten so the link does not break — and a
	 * folder rename moves everything under it, which `renameNoteInIcs` handles by
	 * prefix.
	 */
	private handleRename(file: TAbstractFile, oldPath: string): void {
		const ownPath = this.ownCalendarPath();
		const calendar =
			isCoveredCalendar(oldPath, this.settings.sources) ||
			isCoveredCalendar(file.path, this.settings.sources);
		// A sync tool that copies a conflict file in and then renames it is still a
		// conflict file appearing next to the own one.
		const own = isOwnFile(oldPath, ownPath) || isOwnFile(file.path, ownPath);
		const conflict =
			conflictCopyKind(oldPath, ownPath) !== null || conflictCopyKind(file.path, ownPath) !== null;
		if (conflict) this.conflictScanWanted = true;
		if (calendar || own || conflict) {
			this.scheduleCalendarSync();
			if (own) this.schedulePublish();
		}
		void this.updateLinkedNotes(oldPath, file.path);
	}

	private scheduleCalendarSync(): void {
		if (this.syncTimer !== null) window.clearTimeout(this.syncTimer);
		this.syncTimer = window.setTimeout(() => {
			this.syncTimer = null;
			void this.syncCalendars(false);
		}, CALENDAR_SYNC_DELAY);
	}

	/* ---------------- the own calendar ---------------- */

	/** The vault path of Lam's own calendar file — the one it writes. */
	ownCalendarPath(): string {
		return ownFilePath(this.settings.ownCalendarFile);
	}

	/** The vault's name, for the `obsidian://open?vault=…` links in event files. */
	vaultName(): string {
		return this.app.vault.getName();
	}

	/**
	 * The own file's text as it is on disk right now — `""` when it does not exist
	 * yet (it is created by the first saved event). Read through the ADAPTER rather
	 * than the vault's file index, so a file just written here is already there.
	 */
	private async readOwnSource(): Promise<string> {
		try {
			return await this.app.vault.adapter.read(this.ownCalendarPath());
		} catch {
			return "";
		}
	}

	/** Read the own file with both parses: what to show, and what to edit. */
	private async readOwnFile(path: string, mtime: number): Promise<OwnFile> {
		let source = "";
		try {
			source = await this.app.vault.adapter.read(path);
		} catch (error) {
			console.error("Lam: could not read the own calendar", path, error);
		}
		const drafts = new Map<string, OwnEventDraft>();
		for (const entry of parseOwnCalendar(source).entries) {
			if (entry.draft !== null && entry.uid !== "") drafts.set(entry.uid, entry.draft);
		}
		return { path, mtime, source, calendar: IcsCalendar.parse(source), drafts };
	}

	/**
	 * Re-read the own file when its mtime moved (or when the setting points
	 * somewhere else); `true` when anything changed. A file that is gone simply
	 * leaves nothing to show — the next saved event creates it again.
	 */
	private async syncOwnFile(path: string, force: boolean): Promise<boolean> {
		const mtime = await this.mtimeOf(path);
		if (mtime === null) {
			const had = this.ownFile !== null;
			this.ownFile = null;
			return had;
		}
		const known = this.ownFile;
		if (!force && known && known.path === path && known.mtime === mtime) return false;
		this.ownFile = await this.readOwnFile(path, mtime);
		return true;
	}

	/** One own event as the file has it right now; `null` when it is gone. */
	async readOwnDraft(uid: string): Promise<OwnEventDraft | null> {
		const source = await this.readOwnSource();
		if (source === "") return null;
		const entry = parseOwnCalendar(source).entries.find((candidate) => candidate.uid === uid);
		return entry?.draft ?? null;
	}

	/**
	 * Write the own file. Where the adapter can rename, the body goes to a temp
	 * file first and is renamed into place, so a sync tool never sees half a
	 * calendar; otherwise (or if that fails) it is one plain write. The temp name is
	 * not an `.ics`, so nothing mistakes it for a calendar — and nothing matches it
	 * as a conflict copy either.
	 */
	private async writeOwnBody(body: string): Promise<void> {
		const path = this.ownCalendarPath();
		await this.ensureFolder(folderOf(path));
		const adapter = this.app.vault.adapter;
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

	/**
	 * Move one file to the vault's TRASH — never a hard delete. `fileManager`'s
	 * `trashFile` honours the user's own trash setting and `vault.trash` is the
	 * documented older call; either can be missing, and then nothing is removed at
	 * all, so the caller can leave the file where it is and try again next load.
	 */
	private async trashPath(path: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) throw new Error(`no such file: ${path}`);
		const manager = this.app.fileManager;
		if (manager && typeof manager.trashFile === "function") {
			await manager.trashFile(file);
			return;
		}
		const vault = this.app.vault as Vault & {
			trash?: (target: TAbstractFile, system?: boolean) => Promise<void>;
		};
		if (typeof vault.trash === "function") {
			await vault.trash(file, false);
			return;
		}
		throw new Error("this vault cannot move a file to the trash");
	}

	/** Remove a folder, but only once nothing at all is left in it. */
	private async removeFolderIfEmpty(folder: string): Promise<void> {
		if (folder === "") return;
		const adapter = this.app.vault.adapter;
		try {
			const listing = await adapter.list(folder);
			if ((listing.files ?? []).length > 0 || (listing.folders ?? []).length > 0) return;
			await adapter.rmdir(folder, false);
		} catch (error) {
			// A folder that will not go is cosmetic; the events are already merged.
			console.error("Lam: could not remove the old own calendar folder", folder, error);
		}
	}

	/**
	 * The 0.6.16 own calendar was a FOLDER with one `.ics` file per event. 0.6.17
	 * keeps one file, so on the first load that has not run this yet, every event
	 * of every Lam-written file in that folder is merged into the own file (by UID;
	 * for a UID both sides hold, the newer `SEQUENCE`, then the newer
	 * `LAST-MODIFIED`), the old files are moved to the vault trash, and the folder
	 * is removed once it is empty. `ownMigrated` is recorded LAST: a failure anywhere
	 * leaves every old file where it is, and the next load tries again — merging
	 * twice is merging once, so the retry is free. UIDs never change, so the
	 * published-hash map stays valid across the migration.
	 *
	 * Only files with `PRODID:-//lam//EN` are touched; anything else in that folder
	 * is somebody else's and is left exactly where it is.
	 */
	private async migrateOwnCalendar(ownPath: string): Promise<void> {
		if (this.settings.ownMigrated === true) return;
		const folder = ownFolderFrom(this.settings.sources, this.settings.ownCalendarFolder);

		const paths = await this.icsFilesIn(folder);
		const bodies: string[] = [];
		const merged: string[] = [];
		for (const path of paths) {
			// The own FILE may itself live in that folder (an old setting pointed at
			// it): merging it into itself is harmless, but it must not be trashed.
			if (path === ownPath) continue;
			let source = "";
			try {
				source = await this.app.vault.adapter.read(path);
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
			await this.finishOwnMigration();
			return;
		}

		const base = await this.readOwnSource();
		const result = mergeOwnCalendars(base, bodies);
		try {
			if (result.body !== base) await this.writeOwnBody(result.body);
			for (const path of merged) await this.trashPath(path);
			await this.removeFolderIfEmpty(folder);
		} catch (error) {
			console.error("Lam: could not migrate the old own calendar folder", folder, error);
			return;
		}
		await this.finishOwnMigration();
	}

	/** Record that the 0.6.17 migration ran, and drop the old folder setting. */
	private async finishOwnMigration(): Promise<void> {
		this.settings.ownMigrated = true;
		this.settings.ownCalendarFolder = "";
		await this.saveData(this.settings);
	}

	/** Every `.ics` file directly inside `folder`, sorted; none when it is gone. */
	private async icsFilesIn(folder: string): Promise<string[]> {
		try {
			const listing = await this.app.vault.adapter.list(folder);
			return [...(listing.files ?? [])].filter((path) => path.toLowerCase().endsWith(".ics")).sort();
		} catch {
			return [];
		}
	}

	/**
	 * A single file can COLLIDE: two devices that edit the own calendar offline
	 * produce two files, and the sync tool keeps both. Any such copy next to the own
	 * file is merged into it by UID (`mergeOwnCalendars`) and moved to the trash,
	 * with ONE notice for the round.
	 *
	 * The rules, per `conflictCopyKind`: Syncthing's
	 * `Lam.sync-conflict-<date>-<time>-<device>.ics` and Obsidian's
	 * `Lam (conflicted copy …).ics` are specific enough to be taken as they are; a
	 * numbered `Lam 1.ics` is only a guess, so it must say `PRODID:-//lam//EN` AND
	 * either share a UID with the own file or have been made in the last day. A copy
	 * that will not parse is left alone — that is the one case worth looking at by
	 * hand — and a deletion cannot be inferred from a file, so an event only one
	 * side has is KEPT (a deleted event may come back once, and is deleted again).
	 */
	private async mergeOwnConflicts(ownPath: string): Promise<void> {
		const now = Date.now();
		if (!this.conflictScanWanted && now - this.lastConflictScan < CONFLICT_SCAN_MS) return;
		this.conflictScanWanted = false;
		this.lastConflictScan = now;

		const folder = folderOf(ownPath);
		const paths = (await this.icsFilesIn(folder)).filter((path) => conflictCopyKind(path, ownPath) !== null);
		if (paths.length === 0) return;

		let base = await this.readOwnSource();
		const ownUids = new Set(parseOwnCalendar(base).entries.map((entry) => entry.uid));
		let total = 0;
		let changed = false;

		for (const path of paths) {
			let source = "";
			try {
				source = await this.app.vault.adapter.read(path);
			} catch {
				continue;
			}
			const copy = parseOwnCalendar(source);
			if (copy.root === null) continue;
			if (copy.entries.length === 0) continue;
			if (conflictCopyKind(path, ownPath) === "numbered") {
				const shared = copy.entries.some((entry) => ownUids.has(entry.uid));
				const mtime = await this.mtimeOf(path);
				const fresh = mtime !== null && Date.now() - mtime < CONFLICT_COPY_FRESH_MS;
				if (!copy.lam || (!shared && !fresh)) continue;
			}

			const result = mergeOwnCalendars(base, [source]);
			if (result.body !== base) {
				try {
					await this.writeOwnBody(result.body);
				} catch (error) {
					console.error("Lam: could not merge a sync conflict into the own calendar", path, error);
					continue;
				}
				base = result.body;
				for (const entry of copy.entries) ownUids.add(entry.uid);
				changed = true;
			}
			try {
				await this.trashPath(path);
			} catch (error) {
				// The events ARE merged; a copy that will not move is left for next time.
				console.error("Lam: could not move a merged conflict copy to the trash", path, error);
				continue;
			}
			total += result.merged;
		}

		if (changed) this.invalidateEvents();
		if (total > 0) {
			new Notice(`Lam merged a sync conflict (${total} event${total === 1 ? "" : "s"})`);
		}
	}

	/** A blank draft for a new event at `seed` — what the "+" starts from. */
	newDraft(seed: EventSeed): OwnEventDraft {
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

	/** LamHost: the "+" in either header, and an empty slot in Week/Day. */
	createEvent(seed: EventSeed): void {
		new EventFormModal(this, this.newDraft(seed)).open();
	}

	/**
	 * LamHost: the Edit button in an event's details. An own event is read back
	 * from its file; a server event is edited from the resource's fetched body, so
	 * everything Lam does not manage survives (a recurring series is edited at its
	 * master, with the RRULE kept).
	 *
	 * The EVENT goes with the form since 0.6.20: the form owns the Delete button
	 * now, and deleting is `deleteEvent` on what was opened.
	 */
	editEvent(event: CalendarEvent): void {
		if (event.source === "own") {
			void this.readOwnDraft(event.calendarPath).then((draft) => {
				if (!draft) {
					new Notice("Lam: could not read that event's file.");
					return;
				}
				new EventFormModal(this, draft, { kind: "own", path: event.calendarPath }, "", event).open();
			});
			return;
		}
		if (event.source !== "caldav") return;
		if (event.recurrenceOverride === true) {
			new Notice("Lam: that is one changed occurrence of a series — it is read-only.");
			return;
		}
		void this.openServerEventForm(event.calendarPath, event.uid, event);
	}

	/** Read a server resource and open the form on it. */
	private async openServerEventForm(key: string, uid: string, event: CalendarEvent | null = null): Promise<void> {
		// The publish target is Lam's own mirror: never edited in place.
		if (this.settings.calendars[key]?.writable !== true || key === this.publishKey()) return;
		const resource = await this.ensureResource(key, uid);
		const draft = resource ? parseOwnEvent(resource.data) : null;
		if (!resource || !draft) {
			new Notice("Lam: could not read that event from the server.");
			return;
		}
		new EventFormModal(this, draft, { kind: "server", calendarKey: key, uid }, key, event).open();
	}

	/** LamHost: the Delete button, after the modal asked for confirmation. */
	async deleteEvent(event: CalendarEvent): Promise<void> {
		if (event.source === "own") {
			await this.deleteOwnEvent(event);
			return;
		}
		if (event.source !== "caldav") return;
		const target = this.serverFor(event.calendarPath);
		if (!target) {
			new Notice("Lam: that calendar is not connected — check its server and password.");
			return;
		}
		const resource = await this.ensureResource(event.calendarPath, event.uid);
		if (!resource) {
			new Notice("Lam: could not find that event on the server.");
			await this.refreshServerCalendar(event.calendarPath);
			return;
		}
		// Deleting the resource removes every occurrence of a series, which is what
		// the modal's "Delete series" confirmation says.
		const request = deleteEventRequest(
			target.server.url,
			resource.href,
			resource.etag,
			target.server.username,
			target.password,
		);
		// No UID: a conflict must not reopen a form for an event that is gone.
		await this.sendWrite(request, event.calendarPath, null, "Deleting the event");
	}

	/**
	 * Delete one own event: its `VEVENT` goes out of the own file, and the file
	 * stays (an empty calendar is still a calendar). The file is the unit 0.6.17
	 * made it, so nothing is put in the trash here — Obsidian's own file recovery
	 * covers the previous version of the file.
	 */
	private async deleteOwnEvent(event: CalendarEvent): Promise<void> {
		const source = await this.readOwnSource();
		const body = source === "" ? null : removeOwnEvent(source, event.uid);
		if (body === null) {
			new Notice("Lam: that event is already gone.");
			await this.syncCalendars(true);
			return;
		}
		try {
			await this.writeOwnBody(body);
		} catch (error) {
			new Notice(`Lam: could not delete the event — ${message(error)}`);
			return;
		}
		await this.syncCalendars(true);
		this.schedulePublish();
	}

	/**
	 * OwnCalendarHost: write one draft into the own calendar FILE. Which event is
	 * being edited is the draft's own UID, so a new event and an edit are the same
	 * upsert — the `VEVENT` is modified in place, keeping every property Lam does
	 * not manage (see `upsertOwnEvent`), and the file is created when it is the
	 * first event. `existing` names the own file, which since 0.6.17 is always the
	 * one `settings.ownCalendarFile`.
	 */
	async saveOwnEvent(draft: OwnEventDraft, existing: FormTarget | null): Promise<void> {
		void existing;
		const source = await this.readOwnSource();
		const body =
			source.trim() === ""
				? createEventIcs(draft, this.vaultName())
				: upsertOwnEvent(source, draft, this.vaultName());
		await this.writeOwnBody(body);
		await this.syncCalendars(true);
		this.schedulePublish();
	}

	/* ---------------- writing server calendars ---------------- */

	/**
	 * OwnCalendarHost: write one draft to a server collection — the other calendar
	 * Lam may edit. A new event is `PUT <collection>/<uid>.ics` with a fresh UID
	 * and `If-None-Match: *`; an edit starts from the resource's own fetched text,
	 * changes only the managed fields and `PUT`s it back with `If-Match`.
	 */
	async saveServerEvent(draft: OwnEventDraft, calendarKey: string, uid: string | null): Promise<SaveOutcome> {
		if (calendarKey === this.publishKey()) {
			new Notice("Lam: that collection is Lam's own mirror — edit the event in the vault calendar instead.");
			return "failed";
		}
		if (this.settings.calendars[calendarKey]?.writable !== true) {
			new Notice("Lam: that calendar is read-only — the server did not grant write access.");
			return "failed";
		}
		const target = this.serverFor(calendarKey);
		if (!target) {
			new Notice("Lam: that calendar is not connected — check its server and password.");
			return "failed";
		}

		if (uid === null) {
			const created: OwnEventDraft = { ...draft, uid: draft.uid || newUid(), notes: [...draft.notes] };
			const request = createEventRequest(
				target.server.url,
				target.path,
				created.uid,
				createEventIcs(created, this.vaultName()),
				target.server.username,
				target.password,
			);
			return this.sendWrite(request, calendarKey, null, "Creating the event");
		}

		const resource = await this.ensureResource(calendarKey, uid);
		if (!resource) {
			new Notice("Lam: could not find that event on the server.");
			return "failed";
		}
		const body = updateEventInCalendar(resource.data, draft, this.vaultName());
		if (body === null) {
			new Notice("Lam: that event is not readable iCalendar — nothing was changed.");
			return "failed";
		}
		const request = updateEventRequest(
			target.server.url,
			resource.href,
			body,
			resource.etag,
			target.server.username,
			target.password,
		);
		return this.sendWrite(request, calendarKey, uid, "Saving the event");
	}

	/**
	 * Send one write and behave the same way whatever comes back:
	 *
	 *  - success refetches that one calendar at once, so the view shows the change
	 *    without waiting for the interval;
	 *  - `412` means the event changed elsewhere: refetch, say so, and reopen the
	 *    fresh version (an edit), never overwrite it;
	 *  - `401`/`403` marks the calendar read-only until the next Discover;
	 *  - anything else only says so — nothing local changes on a failure.
	 */
	private async sendWrite(
		request: HttpRequest,
		key: string,
		uid: string | null,
		what: string,
	): Promise<SaveOutcome> {
		let status: number;
		try {
			status = (await sendRequest(request)).status;
		} catch (error) {
			new Notice(`Lam: could not reach the server — ${message(error)}`);
			return "failed";
		}

		const outcome = writeOutcome(status, what);
		if (outcome.ok) {
			await this.refreshServerCalendar(key);
			return "saved";
		}

		new Notice(outcome.notice);
		if (outcome.kind === "conflict") {
			await this.refreshServerCalendar(key);
			// An edit reopens on the fresh version; a create or a delete has no
			// version to reopen, so its form stays as it is with nothing written.
			if (uid === null) return "failed";
			await this.openServerEventForm(key, uid);
			return "conflict";
		}
		if (outcome.kind === "forbidden") await this.markReadOnly(key);
		return "failed";
	}

	/** A refused write turns the calendar read-only until the next Discover. */
	private async markReadOnly(key: string): Promise<void> {
		this.writeDenied.add(key);
		const settings = this.settings.calendars[key];
		if (!settings || settings.writable === false) return;
		this.settings.calendars[key] = { ...settings, writable: false };
		await this.saveSettings();
		this.renderViews();
	}

	/** Create the folder the own file lives in, when it is missing. */
	private async ensureFolder(folder: string): Promise<void> {
		if (folder === "") return;
		const adapter = this.app.vault.adapter;
		if (await adapter.exists(folder)) return;
		try {
			await this.app.vault.createFolder(folder);
		} catch (error) {
			// A parent may still be missing on a fresh vault; the write below then
			// reports the real problem.
			console.error("Lam: could not create the own calendar folder", folder, error);
		}
	}

	/**
	 * Rewrite every event that links to a note (or folder) that moved, in both
	 * calendars Lam may write. The vault files are rewritten in place; a server
	 * event is `PUT` back with `If-Match`, and if that fails the rename is queued
	 * and retried after the next refresh — a rename in the vault is never blocked
	 * by a server.
	 */
	private async updateLinkedNotes(oldPath: string, newPath: string): Promise<void> {
		let changed = false;
		// The own calendar is ONE file, so one rewrite covers every event in it.
		const source = await this.readOwnSource();
		const next = source === "" ? null : renameNoteInOwnCalendar(source, oldPath, newPath, this.vaultName());
		if (next !== null) {
			try {
				await this.writeOwnBody(next);
				changed = true;
			} catch (error) {
				console.error("Lam: could not follow a moved note", error);
			}
		}
		if (changed) {
			await this.syncCalendars(true);
			this.schedulePublish();
		}

		const result = await this.renameNotesOnServers(oldPath, newPath);
		// A failure is retried after the next refresh, which carries fresh bodies;
		// the rename in the vault has already happened either way.
		if (result.failed) this.pendingNoteRenames.push({ oldPath, newPath });
	}

	/** Follow one note rename on every fetched server resource. */
	private async renameNotesOnServers(
		oldPath: string,
		newPath: string,
	): Promise<{ failed: boolean; changed: boolean }> {
		let failed = false;
		let changed = false;
		for (const [key, resources] of this.serverResources) {
			const target = this.serverFor(key);
			if (!target) continue;
			for (const [uid, resource] of resources) {
				const next = renameNoteInIcs(resource.data, oldPath, newPath, this.vaultName());
				if (next === null) continue;
				const reply = await this.putResource(target, resource, next);
				if (!reply.ok) {
					failed = true;
					continue;
				}
				resources.set(uid, {
					...resource,
					data: next,
					etag: reply.etag || resource.etag,
					notes: parseOwnEvent(next)?.notes ?? [],
				});
				changed = true;
			}
		}
		if (changed) {
			this.invalidateEvents();
			this.renderViews();
		}
		return { failed, changed };
	}

	/**
	 * Retry note renames whose PUT failed, against the bodies a refresh just
	 * fetched. Runs as part of a refresh round; returns true when something was
	 * written. A failure is queued again for the next round.
	 */
	private async retryNoteRenames(): Promise<boolean> {
		if (this.pendingNoteRenames.length === 0) return false;
		const queue = this.pendingNoteRenames;
		this.pendingNoteRenames = [];
		let changed = false;
		for (const pair of queue) {
			const result = await this.renameNotesOnServers(pair.oldPath, pair.newPath);
			if (result.failed) this.pendingNoteRenames.push(pair);
			if (result.changed) changed = true;
		}
		return changed;
	}

	/** `PUT` one resource body back, guarded by its etag. Never throws on a status. */
	private async putResource(
		target: { server: CalDavServer; password: string },
		resource: ServerResource,
		body: string,
	): Promise<{ ok: boolean; etag: string }> {
		const request = updateEventRequest(
			target.server.url,
			resource.href,
			body,
			resource.etag,
			target.server.username,
			target.password,
		);
		try {
			const reply = await sendRequest(request);
			return { ok: writeOutcome(reply.status, "Saving the event").ok, etag: reply.etag };
		} catch (error) {
			console.error("Lam: could not follow a moved note on the server", resource.href, error);
			return { ok: false, etag: "" };
		}
	}

	/* ---------------- publishing the own calendar (one-way) ---------------- */

	/** The collection the own calendar is mirrored to; `null` when it is not. */
	publishTarget(): { server: CalDavServer; path: string } | null {
		const serverId = this.settings.publishServer;
		const path = this.settings.publishPath;
		if (serverId === "" || path === "") return null;
		const server = this.settings.servers.find((item) => item.id === serverId);
		return server ? { server, path } : null;
	}

	/** Publish after each local change, debounced: a burst is one round. */
	private schedulePublish(): void {
		if (this.publishTarget() === null) return;
		if (this.publishTimer !== null) window.clearTimeout(this.publishTimer);
		this.publishTimer = window.setTimeout(() => {
			this.publishTimer = null;
			void this.publishOwn();
		}, PUBLISH_DELAY_MS);
	}

	/**
	 * The publish set: every event of the own FILE (the vault is the authority) and,
	 * since 0.6.12, every dated OPEN vault task as one all-day `VEVENT`, so the same
	 * mirror carries the tasks to the same collection (`publishTasks.ts`).
	 *
	 * The one file is split into one body PER UID (`eventIcs`), because a published
	 * resource is still one event: the hash is taken from the text that resource
	 * would get, so a change to one event does not re-`PUT` the others.
	 *
	 * The tasks are the ones already parsed for the views, filtered by nothing:
	 * hiding the Tasks calendar changes what is DRAWN, never what is published.
	 * `publishTasks` off leaves them out of the set entirely, which is what turns
	 * them into `DELETE`s on the next round.
	 */
	private async localPublishSet(): Promise<{ uid: string; hash: string; body: string }[]> {
		const out: { uid: string; hash: string; body: string }[] = [];
		const source = await this.readOwnSource();
		if (source !== "") {
			for (const entry of parseOwnCalendar(source).entries) {
				// An event Lam cannot read is not one Lam publishes: a half-understood
				// VEVENT must not become a resource on a server.
				if (entry.uid === "" || entry.draft === null) continue;
				const body = eventIcs(source, entry.uid);
				if (body === null) continue;
				out.push({ uid: entry.uid, hash: contentHash(body), body });
			}
		}
		if (this.settings.publishTasks !== false) {
			out.push(...taskPublishSet(this.tasks, this.app.vault.getName()));
		}
		return out;
	}

	/**
	 * Mirror the own file — and the tasks — to the configured collection. `PUT`s
	 * what is new or changed, `DELETE`s what Lam published and no longer has, and
	 * nothing else — see `publishDiff`. A failure changes nothing in `published`, so
	 * the next round retries it, and the header shows the same faint "offline" note
	 * a failed fetch does. Never a blocking error: the vault is the authority either
	 * way, and Lam never reads any of it back.
	 */
	async publishOwn(): Promise<void> {
		const target = this.publishTarget();
		if (target === null || this.publishing) return;
		this.publishing = true;
		this.lastPublishAttempt = Date.now();
		let failed = false;

		try {
			const password = this.serverPassword(target.server);
			if (password === null) {
				console.warn("Lam: no password in secret storage for", target.server.url);
				failed = true;
			} else {
				const local = await this.localPublishSet();
				const plan = publishDiff(
					local.map((event): LocalEvent => ({ uid: event.uid, hash: event.hash })),
					this.settings.published,
				);

				let dirtied = false;
				const published = { ...this.settings.published };
				const bodies = new Map(local.map((event) => [event.uid, event.body]));

				for (const event of plan.put) {
					const body = bodies.get(event.uid);
					if (body === undefined) continue;
					try {
						await putCalendarObject(
							target.server.url,
							target.server.username,
							password,
							target.path,
							ownFileName(event.uid),
							body,
						);
						published[event.uid] = event.hash;
						this.lastSyncAt = Date.now();
						dirtied = true;
					} catch (error) {
						failed = true;
						console.error("Lam: publishing an event failed", event.uid, error);
					}
				}

				for (const uid of plan.remove) {
					try {
						await deleteCalendarObject(
							target.server.url,
							target.server.username,
							password,
							target.path,
							ownFileName(uid),
						);
						delete published[uid];
						this.lastSyncAt = Date.now();
						dirtied = true;
					} catch (error) {
						failed = true;
						console.error("Lam: removing a published event failed", uid, error);
					}
				}

				if (dirtied) {
					this.settings.published = published;
					await this.saveData(this.settings);
				}
			}
		} catch (error) {
			failed = true;
			console.error("Lam: publishing the own calendar failed", error);
		} finally {
			this.publishing = false;
		}

		this.publishFailed = failed;
		if (failed) console.warn("Lam: the own calendar could not be published — the next round retries.");
		this.renderViews();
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
				const task = makeTask(file.path, lineNo, lines[lineNo] ?? "", this.statuses);
				if (task) parsed.push(task);
			}
			this.fileTasks.set(file.path, { mtime: file.stat.mtime, tasks: parsed });
			tasks.push(...parsed);
		}

		for (const path of Array.from(this.fileTasks.keys())) {
			if (!seen.has(path)) this.fileTasks.delete(path);
		}

		this.tasks = tasks;
		// The task list changed, so the shared index must be rebuilt on demand...
		this.taskIndexCache = null;
		// ...and so does the published set: a task ticked, re-dated or deleted is a
		// `PUT` or a `DELETE` on the next round (debounced like any other change).
		this.schedulePublish();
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
	 * The status table in force — the user's Tasks statuses, or Tasks' own
	 * defaults when nothing could be read. The row renderer draws its
	 * right-click menu from this, in this order.
	 */
	taskStatuses(): TaskStatus[] {
		return this.statuses;
	}

	/** The running Tasks plugin's `statusSettings`, when it is reachable. */
	private tasksPluginStatusSettings(): unknown {
		const plugins = (this.app as unknown as { plugins?: { plugins: Record<string, unknown> } }).plugins;
		const plugin = plugins?.plugins?.["obsidian-tasks-plugin"] as
			| { settings?: { statusSettings?: unknown } }
			| undefined;
		return plugin?.settings?.statusSettings;
	}

	/** `statusSettings` as the Tasks plugin has it on disk. */
	private async statusSettingsFromDisk(): Promise<unknown> {
		try {
			const text = await this.app.vault.adapter.read(TASKS_DATA_PATH(this.app.vault.configDir));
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
	private async refreshStatuses(rebuild: boolean): Promise<boolean> {
		let raw = this.tasksPluginStatusSettings();
		if (raw === undefined) {
			const path = TASKS_DATA_PATH(this.app.vault.configDir);
			let mtime = -1;
			try {
				mtime = (await this.app.vault.adapter.stat(path))?.mtime ?? -1;
			} catch {
				mtime = -1;
			}
			// The file has not moved since the last read: nothing to do.
			if (mtime !== -1 && mtime === this.statusesMtime) return false;
			this.statusesMtime = mtime;
			raw = mtime === -1 ? undefined : await this.statusSettingsFromDisk();
		}

		const next = normaliseStatuses(raw);
		if (sameStatuses(next, this.statuses)) return false;

		this.statuses = next;
		// Every cached line was parsed against the old table.
		this.fileTasks.clear();
		this.taskIndexCache = null;
		if (rebuild) {
			await this.rebuildTasks();
			this.renderViews();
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
	async setTaskStatus(task: VaultTask, symbol: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(task.file);
		if (!(file instanceof TFile)) {
			new Notice("Lam: the note holding this task no longer exists.");
			return;
		}

		const api = this.tasksApi();
		const current = statusChar(task.raw) ?? " ";
		const targetsDone = isDoneType(statusOf(this.statuses, symbol).type);
		// The toggle steps one place along the user's cycle; it is the right tool
		// only when that step is the status asked for.
		const viaToggle = api !== null && targetsDone && sameSymbol(nextSymbol(this.statuses, current), symbol);

		let failure: string | null = null;
		await this.app.vault.process(file, (data) => {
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
		this.fileTasks.delete(file.path);
		await this.rebuildTasks();
		this.renderViews();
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
				const toggled = toggleTaskLine(lines[index], this.statuses);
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

	/* ---------------- done events (Lam's own data) ---------------- */

	/**
	 * LamHost: the checkbox on an event row, and the button in its details modal.
	 *
	 * The mark is Lam's OWN data — `settings.doneEvents`, in data.json, synced with
	 * the vault — and never touches the calendar. That is what makes it work for a
	 * read-only `.ics` file, for a server calendar Lam may not write, and for an
	 * event two calendars both list (one UID, so one mark). Publishing ignores it:
	 * what goes to the server is the event as it stands.
	 *
	 * `new Date().toISOString()` is the value: when the user marked it, not when
	 * the occurrence is — the occurrence's own day is in the key.
	 */
	async toggleEventDone(event: CalendarEvent): Promise<void> {
		// The tap contradicts what the row SHOWS, not what the map stores (0.6.17):
		// a passed event reads done with nothing stored, so tapping it has to store
		// the "not done" that keeps it un-crossed.
		this.settings.doneEvents = toggleDoneEvent(
			this.settings.doneEvents,
			event,
			new Date().toISOString(),
			this.eventState(event).done,
		);
		await this.saveSettings();
		this.renderViews();
	}

	/** LamHost: the state one event OCCURRENCE is drawn in — see `passed.ts`. */
	eventState(event: CalendarEvent): EventState {
		return eventRowState(event, this.settings.calendars, this.settings.doneEvents, new Date());
	}

	/** LamHost: true when this occurrence is drawn crossed out — done, or passed. */
	isEventDone(event: CalendarEvent): boolean {
		return this.eventState(event).done;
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

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * The week's first day as stored: 0 = Sunday … 6 = Saturday (0.6.14). The
 * `weekStartsMonday` boolean of 0.6.13 and earlier is migrated once — true →
 * Monday, false → Sunday — and anything unusable falls back to Monday.
 */
function readWeekStart(raw: unknown, legacyMondayStart: unknown): number {
	if (raw !== undefined && raw !== null) {
		const value = Number(raw);
		if (Number.isInteger(value) && value >= 0 && value <= 6) return value;
	}
	if (typeof legacyMondayStart === "boolean") return legacyMondayStart ? 1 : 0;
	return DEFAULT_SETTINGS.weekStart;
}

/**
 * The deadline-warning window as stored: whole days, never negative, and
 * `DEFAULT_SETTINGS` when the value is missing or not a number.
 */
function readWarningDays(raw: unknown): number {
	const value = Number(raw);
	if (raw === undefined || raw === null || !Number.isFinite(value)) {
		return DEFAULT_SETTINGS.deadlineWarningDays;
	}
	return Math.max(0, Math.round(value));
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
		// Normalised on the way in as well as on save: a stored `…/.web` address
		// (or one with trailing slashes) must not put every path one level deep.
		const url = typeof entry.url === "string" ? normalizeServerUrl(entry.url) : "";
		if (url === "") continue;
		let id = typeof entry.id === "string" ? entry.id.trim() : "";
		if (id === "" || seen.has(id)) id = newServerId(out);
		seen.add(id);
		const minutes = Number(entry.refreshMinutes);
		out.push({
			id,
			// No label: 0.6.16 removed the "Name" field and identifies a server by
			// its host, so an older data.json's name is simply not read again.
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

/**
 * The `uid → contents hash` map of what Lam has published, cleaned field by
 * field. It is the only record that lets Lam delete a resource on the server, so
 * anything that is not a non-empty string is dropped rather than trusted.
 */
function readPublished(raw: unknown): Record<string, string> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: Record<string, string> = {};
	for (const [uid, value] of Object.entries(raw as Record<string, unknown>)) {
		if (uid === "" || typeof value !== "string" || value === "") continue;
		out[uid] = value;
	}
	return out;
}
