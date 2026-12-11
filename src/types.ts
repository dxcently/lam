/** Shared types for Làm. */

/**
 * Per-calendar settings. One `.ics` file in the calendar folder is one
 * calendar, keyed by that file's vault path.
 */
export interface CalendarSettings {
	/** CSS colour of this calendar's bar/dot. */
	color: string;
	/** False hides every event read from this file. */
	show: boolean;
}

/** Everything persisted in data.json. Làm holds no credentials and no cache. */
export interface LamData {
	/** Vault folder the `.ics` files are read from; empty means the vault root. */
	calendarFolder: string;
	/** Per-calendar settings, keyed by the calendar file's vault path. */
	calendars: Record<string, CalendarSettings>;
	weekStartsMonday: boolean;
	showDone: boolean;
	overdueOnToday: boolean;
	excludedFolders: string[];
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
	/** Vault path of the `.ics` file this event came from. */
	calendarPath: string;
	/** The file name without `.ics`. */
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
