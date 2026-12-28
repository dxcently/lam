/** Shared types for Lam. */

import type { IcsOccurrence } from "./ics";

export interface CalendarSettings {
	/** CSS colour of this calendar's bar/dot. */
	color: string;
	/** False hides every event read from this calendar. */
	show: boolean;
	name?: string;
	writable?: boolean;
	/** Events as deadlines: off unless a stored `true` says otherwise — never inferred. */
	deadline?: boolean;
}

export type CalendarSource = "vault" | "caldav" | "own";

/** One find-and-replace applied to event titles for display only. */
export interface TitleRule {
	/** Plain text, replaced everywhere it appears, or a `/pattern/flags` regex. */
	match: string;
	/** What it becomes; `$1` and `$&` mean something inside a pattern rule. */
	replace: string;
	/** A key of `calendars` this rule is limited to; "" means every calendar. */
	calendar: string;
}

export interface CalDavServer {
	/** Stable id, also the middle segment of its calendars' keys. */
	id: string;
	/** Base URL, e.g. `https://radicale.example.com`. */
	url: string;
	/** The account used to log in. */
	username: string;
	owner: string;
	/** Name of the password inside Obsidian's secret storage; empty when unset. */
	secretId: string;
	/** How often to re-fetch this server's calendars, in minutes. */
	refreshMinutes: number;
}

export interface CalDavCacheEntry {
	/** When the fetch that produced this entry succeeded (ms since epoch). */
	fetchedAt: number;
	/** `YYYY-MM-DD` window actually requested. */
	from: string;
	to: string;
	/** The occurrences that window produced, as parsed by `ical.js`. */
	events: IcsOccurrence[];
}

export type MarkerStyle = "dots" | "squares" | "squircles";

/** Everything persisted in data.json. Holds no credentials: only secret ids. */
export interface LamData {
	sources: string[];
	ownCalendarFile: string;
	ownCalendarFolder: string;
	ownMigrated: boolean;
	calendars: Record<string, CalendarSettings>;
	/** CalDAV servers; empty (the default) means no network requests at all. */
	servers: CalDavServer[];
	/** Last successful fetch per server calendar, keyed like `calendars`. */
	cache: Record<string, CalDavCacheEntry>;
	/** Server id the own calendar is published to; empty means "do not publish". */
	publishServer: string;
	/** Collection path on that server; empty means "do not publish". */
	publishPath: string;
	/** False by default: Lam's own tasks are not published unless asked for. */
	publishTasks: boolean;
	published: Record<string, string>;
	doneEvents: Record<string, string>;
	weekStart: number;
	markerStyle: MarkerStyle;
	/** How many marks a day cell draws before it summarises the rest with `+`. */
	markersPerDay: number;
	hourHeight: number;
	/** How many days one narrow pane's time grid holds across — its zoom, which the
	 *  Day / 3 days / Week tabs set to 1, 3 and 7. */
	narrowDays: number;
	showWeekNumbers: boolean;
	showDayNumbers: boolean;
	showEvents: boolean;
	showOpen: boolean;
	showDone: boolean;
	overdueOnToday: boolean;
	deadlineWarningDays: number;
	upcomingRangeDays: number;
	/** Folders and notes no task is read from: an entry is a folder path, or
	 *  the path of one `.md` note. The stored key stays `excludedFolders`. */
	excludedFolders: string[];
	/** One-time data migrations already applied, by name (`migrations.ts`). */
	migrations: string[];
	/** Emoji for events Lam may not write, keyed `calendarKey\u0000uid` — every
	 *  occurrence of that UID wears it. Writable events carry `X-LAM-ICON` instead. */
	eventIcons: Record<string, string>;
	/** The emoji the picker offers, most recently used first. */
	recentIcons: string[];
	/** Find-and-replace rules applied to event titles for display only. */
	titleRules: TitleRule[];
}

/** One expanded event occurrence, already placed on the local calendar. */
export interface CalendarEvent {
	uid: string;
	/** What the views draw: the calendar's title with the title rules applied. */
	title: string;
	/** The title as the calendar wrote it — what a note, a write or a publish uses. */
	rawTitle?: string;
	allDay: boolean;
	/** All-day: `YYYY-MM-DD` (inclusive). Timed: local `YYYY-MM-DDTHH:mm`. */
	start: string;
	/** All-day: `YYYY-MM-DD` (inclusive, multi-day supported). Timed: local start+end. */
	end: string;
	location: string;
	description: string;
	categories?: string[];
	/** Vault path of the `.ics` file, or the server calendar's key. */
	calendarPath: string;
	/** The file name without `.ics`, or the collection's display name. */
	calendarName: string;
	color: string;
	/** Which source produced it; the own-calendar copy wins when two agree. */
	source: CalendarSource;
	status?: EventStatus;
	notes?: string[];
	/** True when the occurrence came from a repeating series (`RRULE`/`RDATE`). */
	recurring?: boolean;
	recurrenceOverride?: boolean;
	/** A single emoji drawn in place of this item's marker; not part of the title. */
	icon?: string;
	/** Set only on the stand-in event a timed task is drawn as — see `taskEvent`. */
	task?: TaskInstance;
}

/** Where a new own event should start: the day (and, for a slot, the hour). */
export interface EventSeed {
	/** `YYYY-MM-DD`. */
	day: string;
	allDay: boolean;
	/** `HH:mm`, for a timed event created from an empty hour slot. */
	time?: string;
}

/** The full panel's switcher; the sidebar shows one compact month instead. */
export type ViewMode = "year" | "month" | "week" | "3day" | "day" | "agenda";

/** Every view mode, in the order the header lists them. `"3day"` is a narrow pane's
 *  own view: a wide pane shows the whole week for it and does not offer the tab. */
export const VIEW_MODES: readonly ViewMode[] = ["year", "month", "week", "3day", "day", "agenda"];

/** A `VEVENT`'s `STATUS`. A missing `STATUS` reads as confirmed. */
export type EventStatus = "confirmed" | "tentative" | "cancelled";

export type TaskStatusType = "TODO" | "IN_PROGRESS" | "DONE" | "CANCELLED" | "NON_TASK";

/** One entry of the status table: a checkbox character and what it means. */
export interface TaskStatus {
	/** The single character inside `[ ]`. */
	symbol: string;
	/** Its name in Tasks' settings, e.g. "Waiting". */
	name: string;
	/** What a tap writes next — Tasks' own cycle. */
	nextStatusSymbol: string;
	type: TaskStatusType;
}

/** Obsidian Tasks' priority emoji, strongest first. */
export type Priority = "highest" | "high" | "medium" | "low" | "lowest";

/** The notation a task line's fields are written in: Tasks' emoji, or the
 *  Dataview inline fields (`[due:: 2026-12-16]`) its `taskFormat` setting names. */
export type TaskFormat = "emoji" | "dataview";

/** What a task's time of day was written as: `start 9:30`, `end 15:00`, `due 23:59`. */
export type TaskTimeKind = "start" | "end" | "due";

/** A task's time of day: the Tasks format has no field for one, so it is read
 *  from the start of the text (`14:00`, `9:30-10:15`, `due 23:59`). */
export interface TaskTime {
	/** `HH:MM`, 24-hour. */
	start: string;
	/** `HH:MM`, when the text gave a range and its end is after its start. */
	end?: string;
	/** The keyword the text put before a single time, or absent when it put none. */
	kind?: TaskTimeKind;
}

/** A task as it appears on one calendar day. */
export interface TaskInstance {
	date: string;
	task: VaultTask;
	/** True when this occurrence comes from a 🔁 rule rather than the line itself. */
	future: boolean;
	/** True when this is an unfinished past task pulled onto today. */
	overdue: boolean;
	/** True for the extra copy pulled onto today: a list draws it, a grid does not. */
	carried?: boolean;
}

/** A task line parsed from the vault. */
export interface VaultTask {
	/** Vault-relative path of the file holding the line. */
	file: string;
	/** 0-based line number. */
	line: number;
	/** The exact line text, re-checked before any write. */
	raw: string;
	/** The line without list marker, checkbox, emoji fields and a leading time. */
	text: string;
	/** The time of day the description started with; untimed tasks leave it out. */
	time?: TaskTime;
	/** `⏳` when present, else `📅` — the day the task is placed on. */
	placement: string;
	scheduled?: string;
	due?: string;
	startDate?: string;
	doneDate?: string;
	recurrence?: string;
	completed: boolean;
	cancelled: boolean;
	/** The checkbox character as written, so a write-back keeps it. */
	statusSymbol: string;
	/** What that character means in the user's Tasks settings. */
	statusType: TaskStatusType;
	/** That status's name ("Waiting", "In Progress", …), or "" when it has none. */
	statusName: string;
	/** Obsidian Tasks' priority emoji, when the line carries one. */
	priority?: Priority;
	/** The notation the line's fields are written in, or `null` when it has none. */
	format?: TaskFormat | null;
	/** The task's own emoji, from its `[icon:: …]` field. */
	icon?: string;
}
