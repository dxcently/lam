/**
 * What an `.ics` file means when Obsidian hands one to the full panel.
 *
 * Since 0.6.1 the `ics` extension is registered to the full calendar view
 * (`main.ts`), so tapping a calendar file in the file explorer, picking one in
 * the quick switcher or following a link to it opens that panel instead of a
 * blank tab. This module is the whole decision, and it is pure — no Obsidian, no
 * vault — so the rules are unit-testable:
 *
 *   - `<own folder>/<uid>.ics` — ONE event of Lam's own calendar: open the panel
 *     on that event's day and its details modal, with no filter;
 *   - `<calendar folder>/<name>.ics`, or any file on the additional-files list —
 *     one read-only calendar file: open the panel filtered to it. The saved
 *     show/hide toggles are not touched, so a calendar hidden in settings is
 *     still shown while the filter is on;
 *   - any other `.ics` in the vault — the same filtered view, parsed for this
 *     session only and never added to the settings;
 *   - anything else — not ours.
 *
 * The own folder is checked FIRST: a user may point `ownCalendarFolder` at the
 * calendar folder itself, and those files must still read as single events.
 *
 * `sessionEvents` turns one such session-parsed file into the events the panel
 * draws while filtered. They never reach `data.json` and never touch
 * `settings.calendars`: the filter lives in the view, is cleared when the panel
 * closes, and is gone with the session.
 */

import { calendarName, isCalendarFile } from "./icsFiles";
import { IcsCalendar } from "./ics";
import { isOwnEventFile } from "./own";
import type { CalendarEvent } from "./types";

/** What one `.ics` path asks the full panel to show. */
export type IcsOpenTarget =
	/** A calendar file in the calendar folder: the panel, filtered to it. */
	| { kind: "calendar"; path: string; name: string }
	/** One event of Lam's own calendar: its day and its details modal. */
	| { kind: "event"; path: string }
	/** Some other `.ics` in the vault: the same filter, for this session only. */
	| { kind: "file"; path: string; name: string }
	/** Not an `.ics` file — this plugin has no business opening it. */
	| { kind: "none" };

/** True for a path this plugin opens as a calendar, whatever its folder. */
export function isIcsPath(path: string): boolean {
	return path.toLowerCase().endsWith(".ics");
}

/**
 * Which calendar — or which single event — `path` means. `ownFolder` is the
 * resolved own-calendar folder (`ownFolderFrom(calendarFolder, ownCalendarFolder)`),
 * never the configured value, so an unset setting is already `<calendar folder>/lam`.
 * `extras` is the additional-files list: those are configured calendars too, even
 * when they live somewhere else in the vault.
 */
export function resolveIcsTarget(
	path: string,
	calendarFolder: string,
	ownFolder: string,
	extras: readonly string[] = [],
): IcsOpenTarget {
	if (!isIcsPath(path)) return { kind: "none" };
	// First: an own event file is `<uid>.ics`, and the own folder may even be the
	// calendar folder itself, where the calendar rule would otherwise claim it.
	if (isOwnEventFile(path, ownFolder)) return { kind: "event", path };
	const name = calendarName(path);
	if (isCalendarFile(path, calendarFolder) || extras.includes(path)) return { kind: "calendar", path, name };
	return { kind: "file", path, name };
}

/** One `.ics` file parsed for the session — what the panel's filter points at. */
export interface SessionCalendar {
	/** Vault path of the file, which is also its `calendarPath` on every event. */
	path: string;
	/** What the header chip says: the file name without `.ics`. */
	name: string;
	/** The calendar's colour, from the settings it already had — or a default. */
	color: string;
	calendar: IcsCalendar;
}

/**
 * The occurrences of a session-parsed file for `from`..`to`, shaped exactly like
 * the plugin's own events so the views cannot tell them apart. Read-only: no
 * notes are attached, so the details modal offers no Edit or Delete.
 */
export function sessionEvents(session: SessionCalendar, from: string, to: string): CalendarEvent[] {
	return session.calendar.occurrences(from, to).map((occurrence) => ({
		uid: occurrence.uid,
		title: occurrence.title,
		allDay: occurrence.allDay,
		start: occurrence.start,
		end: occurrence.end,
		location: occurrence.location,
		description: occurrence.description,
		categories: occurrence.categories ?? [],
		calendarPath: session.path,
		calendarName: session.name,
		color: session.color,
		source: "vault",
	}));
}
