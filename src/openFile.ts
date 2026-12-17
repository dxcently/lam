/** What an `.ics` file means when Obsidian hands one to the full panel. */

import { calendarName, isCoveredCalendar } from "./icsFiles";
import { IcsCalendar } from "./ics";
import { isOwnFile } from "./own";
import { applyTitleRules } from "./titleRules";
import type { CalendarEvent, TitleRule } from "./types";

/** What one `.ics` path asks the full panel to show. */
type IcsOpenTarget =
	/** A calendar file in the calendar folder: the panel, filtered to it. */
	| { kind: "calendar"; path: string; name: string }
	/** Lam's own calendar file: the panel, filtered to `Lam`. */
	| { kind: "own"; path: string }
	/** Some other `.ics` in the vault: the same filter, for this session only. */
	| { kind: "file"; path: string; name: string }
	/** Not an `.ics` file — this plugin has no business opening it. */
	| { kind: "none" };

/** True for a path this plugin opens as a calendar, whatever its folder. */
export function isIcsPath(path: string): boolean {
	return path.toLowerCase().endsWith(".ics");
}

export function resolveIcsTarget(path: string, sources: readonly string[], ownFile: string): IcsOpenTarget {
	if (!isIcsPath(path)) return { kind: "none" };
	// First: the own file may even sit inside a source folder, where the calendar
	// rule would otherwise claim it as somebody's read-only calendar.
	if (isOwnFile(path, ownFile)) return { kind: "own", path };
	const name = calendarName(path);
	if (isCoveredCalendar(path, sources)) return { kind: "calendar", path, name };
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

export function sessionEvents(
	session: SessionCalendar,
	from: string,
	to: string,
	rules: readonly TitleRule[] = [],
): CalendarEvent[] {
	return session.calendar.occurrences(from, to).map((occurrence) => ({
		uid: occurrence.uid,
		title: applyTitleRules(occurrence.title, session.path, rules),
		rawTitle: occurrence.title,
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
