/** Shared types for Lam. */

import type { IcsOccurrence } from "./ics";

/**
 * Per-calendar settings. One `.ics` file in the calendar folder is one
 * calendar, keyed by that file's vault path; one collection on a CalDAV server
 * is one calendar too, keyed by `caldav:<server id>:<collection path>`.
 */
export interface CalendarSettings {
	/** CSS colour of this calendar's bar/dot. */
	color: string;
	/** False hides every event read from this calendar. */
	show: boolean;
	/**
	 * Display name, kept for server calendars: the collection's `displayname`
	 * at discovery time. Vault calendars are named after their file, so they
	 * leave it unset.
	 */
	name?: string;
	/**
	 * Server calendars only: true when the collection's
	 * `DAV:current-user-privilege-set` granted `write`/`write-content` at the last
	 * Discover or refresh, so Lam may create, edit and delete events on it. A
	 * missing privilege set reads as `false`, and a vault `.ics` file calendar
	 * leaves it unset — those are read-only, always.
	 */
	writable?: boolean;
	/**
	 * "Events are deadlines" (0.6.17), off by default and offered for vault `.ics`
	 * files and server calendars — never for `Lam` (the calendar Lam writes) or
	 * `Tasks`. On, every event of that calendar is a DEADLINE: one that has passed
	 * and is not marked done reads as OVERDUE (a red `N d. late` label, a
	 * full-opacity mark in the grids) instead of being crossed out. A Canvas
	 * assignment entry is a deadline whether this is on or not — see `passed.ts`.
	 */
	deadline?: boolean;
}

/**
 * Which of the three sources a calendar, and every event it yields, comes from:
 * a read-only `.ics` file in the calendar folder, a CalDAV collection (writable
 * only when its server grants it — see `CalendarSettings.writable`), or Lam's
 * OWN calendar — the one Lam writes itself.
 */
export type CalendarSource = "vault" | "caldav" | "own";

/**
 * One CalDAV server the user added. The password is deliberately absent: it
 * lives in Obsidian's secret storage and `secretId` is only its name. An empty
 * `servers` list means Lam never touches the network.
 *
 * There is no user-set label (0.6.16 removed it): a server is identified by its
 * host, which is what every surface heading it says (`serverSectionTitle`).
 */
export interface CalDavServer {
	/** Stable id, also the middle segment of its calendars' keys. */
	id: string;
	/** Base URL, e.g. `https://radicale.example.com`. */
	url: string;
	/** The account used to log in. */
	username: string;
	/**
	 * The principal whose calendars are listed — the path segment under the
	 * base URL. Empty means "the username". Logging in as `magi` to read
	 * `khoa`'s calendars is `username: magi, owner: khoa`.
	 */
	owner: string;
	/** Name of the password inside Obsidian's secret storage; empty when unset. */
	secretId: string;
	/** How often to re-fetch this server's calendars, in minutes. */
	refreshMinutes: number;
}

/**
 * The last successful fetch of one server calendar. Occurrences only — no
 * response bodies, no etags, no credentials — and rewritten only when the fetch
 * changed something, so an offline start still shows the calendar. The raw
 * iCalendar of each resource (href, etag, body) is what an edit starts from; it
 * is kept in memory for the session, not here.
 */
export interface CalDavCacheEntry {
	/** When the fetch that produced this entry succeeded (ms since epoch). */
	fetchedAt: number;
	/** `YYYY-MM-DD` window actually requested. */
	from: string;
	to: string;
	/** The occurrences that window produced, as parsed by `ical.js`. */
	events: IcsOccurrence[];
}

/**
 * How the marks under a day number are drawn (0.6.14) — the "Marker style"
 * setting. `dots` is the 5px round dot (event) and 5px round ring (task) that
 * Month, Year and the sidebar have drawn since 0.6.13; `squares` is the same two
 * at the same size with square corners.
 */
export type MarkerStyle = "dots" | "squares";

/** Everything persisted in data.json. Holds no credentials: only secret ids. */
export interface LamData {
	/**
	 * The calendar sources (0.6.16 replaced `calendarFolder` + `extraFiles` with
	 * this one list): vault paths, each either a FOLDER whose `.ics` files are
	 * read-only calendars, or a single `.ics` FILE anywhere in the vault. See
	 * `icsFiles.ts`; a path that is gone keeps its row and is simply not read.
	 */
	sources: string[];
	/**
	 * Vault path of Lam's OWN calendar file (0.6.17) — the ONE `.ics` file it writes
	 * every event into, a normal `VCALENDAR` of `VEVENT`s. Empty (the default) means
	 * `Lam.ics` in the vault root; the file is created when the first event is
	 * saved, and any vault path ending in `.ics` will do. See `own.ts`.
	 */
	ownCalendarFile: string;
	/**
	 * The PRE-0.6.17 own-calendar FOLDER, one `.ics` file per event. Nothing writes
	 * here any more: it is kept only until the migration has folded its files into
	 * `ownCalendarFile` (see `ownMigrated`), and cleared then.
	 */
	ownCalendarFolder: string;
	/**
	 * True once the 0.6.17 migration has run — the old per-event folder was found,
	 * merged into the one own file, and its files moved to the trash. Until then the
	 * migration is retried on every load, so a failure part-way loses nothing.
	 */
	ownMigrated: boolean;
	/**
	 * Per-calendar settings for every calendar Lam lists — vault paths for `.ics`
	 * files, `caldav:<server id>:<collection path>` for server calendars, the one
	 * own calendar under the key `own`, and the vault's tasks under `tasks`
	 * (0.6.12 — a calendar Lam only ever reads from the notes).
	 */
	calendars: Record<string, CalendarSettings>;
	/** CalDAV servers; empty (the default) means no network requests at all. */
	servers: CalDavServer[];
	/** Last successful fetch per server calendar, keyed like `calendars`. */
	cache: Record<string, CalDavCacheEntry>;
	/** Server id the own calendar is published to; empty means "do not publish". */
	publishServer: string;
	/** Collection path on that server; empty means "do not publish". */
	publishPath: string;
	/**
	 * True (the default) when the publish also mirrors the vault's dated OPEN
	 * tasks (0.6.12) into that same collection, one all-day `VEVENT` each, so a
	 * calendar app that subscribed to Lam's calendar sees them. One-way, like the
	 * events: ticking still happens in Obsidian.
	 */
	publishTasks: boolean;
	/**
	 * Content hash of every own event Lam itself published to
	 * `publishServer`/`publishPath`, keyed by UID. It is the ONLY thing Lam is
	 * ever allowed to delete from — anything else in the collection is not ours.
	 * Since 0.6.12 it holds the published TASKS too, keyed `lam-task-…`, so the
	 * same rule covers them: only what Lam put there is ever removed.
	 */
	published: Record<string, string>;
	/**
	 * Every event OCCURRENCE the user has marked done from Lam (0.6.13), keyed by
	 * `<uid>\u0000<start>` with an ISO timestamp as the value — see `done.ts`. It is
	 * Lam's own data and never reaches a calendar: an event Lam cannot edit (any
	 * read-only `.ics` file) can still be marked, and publishing ignores it.
	 */
	doneEvents: Record<string, string>;
	/**
	 * The week's first day, 0 = Sunday … 6 = Saturday (0.6.14 replaced the
	 * `weekStartsMonday` toggle with this dropdown). Every week-shaped surface
	 * follows it: the weekday headers, the month grids (Month, Year, sidebar), the
	 * Week view's range and label, the start-of-week step, and the week numbers.
	 */
	weekStart: number;
	/**
	 * How the marks under a day number are drawn (0.6.14): 5px round dots for
	 * events and 5px round rings for tasks (`dots`, the default), or the same two
	 * as squares and square outlines (`squares`). It reaches the views as ONE
	 * class on the view root — `lam-markers-squares` — so the shapes are pure CSS.
	 * It covers Month, Year and the sidebar mini-month, and a done mark's fade and
	 * an out-of-month day's dimming apply to both styles.
	 */
	markerStyle: MarkerStyle;
	/**
	 * The Week/Day time grid's hour row height, in px (0.6.14): one value shared
	 * by Week and Day, wide and narrow, clamped to 24–120. Two fingers (touch) or
	 * Ctrl/⌘ + wheel (desktop) change it, and the view saves it once the gesture
	 * settles — there is no settings row for it. See `zoom.ts`.
	 */
	hourHeight: number;
	/**
	 * "Show week numbers" (0.6.14), off by default. On: Month and the sidebar
	 * mini-month grow a narrow leading column holding each row's week number; the
	 * Week view's header label appends " · W50"; day headings in the lists append
	 * it for the first day of each week they show. The Year mini-months never get
	 * the column — too dense. ISO-8601 numbering when the week starts on Monday,
	 * otherwise week 1 is the week containing 1 January (`weekNumber`).
	 */
	showWeekNumbers: boolean;
	/**
	 * "Show day numbers" (0.6.14), off by default: the day of the year (1–366)
	 * appended to the day headings in the lists and to the Day view's header
	 * ("· day 347"), faint. The event and task rows below are untouched.
	 */
	showDayNumbers: boolean;
	/**
	 * The header filter menu's **Show → Events** tick (0.6.16), on by default.
	 * False hides every event, in the grids as well as in the lists — the events
	 * half of the "kinds" switch, with the Tasks calendar's own `show` flag as the
	 * other half. It is a saved flag, like the two below, so the filter menu's
	 * "Reset filters" is what turns it back on.
	 */
	showEvents: boolean;
	/**
	 * The header filter menu's **Status → Open** tick (0.6.16), on by default:
	 * open tasks and events with no done mark, in the LISTS (a grid still draws
	 * every event, faded when done). Off hides them, so "Done" alone shows what
	 * has been finished.
	 */
	showOpen: boolean;
	/**
	 * The header filter menu's **Status → Done** tick (0.6.16), off by default —
	 * it IS the old "Show done items" setting, migrated over unchanged: done tasks
	 * (a DONE or CANCELLED status) and events marked done, in the LISTS. The grids
	 * still draw a done event, faded.
	 */
	showDone: boolean;
	overdueOnToday: boolean;
	/**
	 * How many days before its 📅 due date an unscheduled task is also shown
	 * under today (the deadline warning). 0 disables it. Default 3.
	 */
	deadlineWarningDays: number;
	/**
	 * How many days ahead the sidebar's **Upcoming** list looks (0.6.9) — it
	 * lists only the days in that window that hold something, so a longer range
	 * finds a quiet week's first item. Clamped to 1–90; default 14.
	 */
	upcomingRangeDays: number;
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
	/**
	 * The event's `CATEGORIES`, when it has any. The header search matches them
	 * as `#tags` (`#sch` finds `#school`); nothing else reads them.
	 */
	categories?: string[];
	/** Vault path of the `.ics` file, or the server calendar's key. */
	calendarPath: string;
	/** The file name without `.ics`, or the collection's display name. */
	calendarName: string;
	color: string;
	/** Which source produced it; the own-calendar copy wins when two agree. */
	source: CalendarSource;
	/**
	 * The event's `STATUS`: a cancelled event is drawn struck through and
	 * labelled, a tentative one is labelled. Missing (an older cached
	 * occurrence) reads as confirmed.
	 */
	status?: EventStatus;
	/**
	 * Vault paths of the notes an editable event links to (`X-LAM-NOTE`). Set for
	 * Lam's own events and for events on a writable server calendar; absent for
	 * every event Lam cannot edit.
	 */
	notes?: string[];
	/** True when the occurrence came from a repeating series (`RRULE`/`RDATE`). */
	recurring?: boolean;
	/**
	 * True when this occurrence is itself a `RECURRENCE-ID` override — one instance
	 * of a series that was changed separately. Server overrides are read-only.
	 */
	recurrenceOverride?: boolean;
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
export type ViewMode = "year" | "month" | "week" | "day" | "agenda";

/** A `VEVENT`'s `STATUS`. A missing `STATUS` reads as confirmed. */
export type EventStatus = "confirmed" | "tentative" | "cancelled";

/**
 * What a task's checkbox character MEANS — one of the five types Obsidian Tasks
 * uses. Lam takes these from the user's Tasks settings and never invents one;
 * see `statuses.ts`.
 */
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

/** A task as it appears on one calendar day. */
export interface TaskInstance {
	date: string;
	task: VaultTask;
	/** True when this occurrence comes from a 🔁 rule rather than the line itself. */
	future: boolean;
	/** True when this is an unfinished past task pulled onto today. */
	overdue: boolean;
	/**
	 * True when the task is shown on this day only because its 📅 due date is
	 * close (the deadline warning) rather than because it is placed on it.
	 */
	deadline?: boolean;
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
	/** The checkbox character as written, so a write-back keeps it. */
	statusSymbol: string;
	/** What that character means in the user's Tasks settings. */
	statusType: TaskStatusType;
	/** That status's name ("Waiting", "In Progress", …), or "" when it has none. */
	statusName: string;
	/** Obsidian Tasks' priority emoji, when the line carries one. */
	priority?: Priority;
}
