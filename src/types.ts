/** Shared types for Làm. */

export interface CalendarConfig {
	/** Server-relative path of the collection, e.g. `/khoa/personal/`. */
	path: string;
	/** Name to show; the server's `displayname` at discovery time. */
	name: string;
	/** CSS colour used for the calendar's bar/dot. */
	color: string;
}

export interface CacheEntry {
	/** When the fetch that produced this entry succeeded (ms since epoch). */
	fetchedAt: number;
	/** iCalendar `YYYYMMDDTHHMMSSZ` window actually requested. */
	from: string;
	to: string;
	/** Raw iCalendar body returned by the REPORT, parsed on demand. */
	ics: string;
}

/** Everything persisted in data.json. Never contains a password — only `secretId`. */
export interface LamData {
	serverUrl: string;
	username: string;
	/** Id of the password inside Obsidian's secret storage; empty when unset. */
	secretId: string;
	calendars: CalendarConfig[];
	refreshMinutes: number;
	weekStartsMonday: boolean;
	showDone: boolean;
	overdueOnToday: boolean;
	excludedFolders: string[];
	cache: Record<string, CacheEntry>;
}

/** One expanded event occurrence, already placed on the local calendar. */
export interface CalendarEvent {
	uid: string;
	title: string;
	allDay: boolean;
	/** All-day: `YYYY-MM-DD` (inclusive). Timed: local `YYYY-MM-DDTHH:mm`. */
	start: string;
	/** All-day: `YYYY-MM-DD` (inclusive, multi-day supported). Timed: local start+end. */
	end: string;
	location: string;
	description: string;
	calendarPath: string;
	calendarName: string;
	color: string;
}

/** The full panel's switcher; the sidebar shows one compact month instead. */
export type ViewMode = "year" | "month" | "week" | "day" | "agenda";

/** A task as it appears on one calendar day. */
export interface TaskInstance {
	date: string;
	task: VaultTask;
	/** True when this occurrence comes from a 🔁 rule rather than the line itself. */
	future: boolean;
	/** True when this is an unfinished past task pulled onto today. */
	overdue: boolean;
}

/** A task line parsed from the vault. */
export interface VaultTask {
	/** Vault-relative path of the file holding the line. */
	file: string;
	/** 0-based line number. */
	line: number;
	/** The exact line text, re-checked before any write. */
	raw: string;
	/** The line without list marker, checkbox and emoji fields. */
	text: string;
	/** `⏳` when present, else `📅` — the day the task is placed on. */
	placement: string;
	scheduled?: string;
	due?: string;
	startDate?: string;
	doneDate?: string;
	recurrence?: string;
	completed: boolean;
	cancelled: boolean;
}
