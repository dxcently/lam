/**
 * iCalendar → occurrences.
 *
 * The contents of one `.ics` file (written into the vault by a server-side
 * exporter) become the occurrences that fall inside a visible window. ical.js
 * does the parsing and the RRULE/RDATE/EXDATE expansion:
 *
 *  - recurring masters are iterated with `Event.iterator()`, which honours
 *    RRULE, RDATE and EXDATE; each instance keeps the master's duration;
 *  - `RECURRENCE-ID` overrides are read from their own VEVENT: the overridden
 *    instance is skipped on the master and the override is placed at its own
 *    start/end, so a moved instance can move into — or out of — the window;
 *  - all-day values (`VALUE=DATE`) are kept as `YYYY-MM-DD` strings with an
 *    inclusive end, so a multi-day all-day event spans whole days;
 *  - timed values are converted to the machine's local time once, at expansion,
 *    and a timed event with no `DTEND`/`DURATION` is ZERO-LENGTH — kept, never
 *    stretched — so the views can show its start time alone (0.6.12);
 *  - `STATUS` is carried (`cancelled` / `tentative` / `confirmed`), because the
 *    list rows draw a cancelled event struck through and a tentative one
 *    labelled. Since 0.6.8 a cancelled VEVENT is no longer skipped.
 *
 * `IcsCalendar` parses a file ONCE and expands it per visible window, which is
 * what makes "re-parse only the files whose mtime moved" cheap: the expensive
 * part (ical.js parsing, TZID resolution) happens once per file change, not
 * once per render.
 *
 * Nothing here touches Obsidian, so the module is directly testable.
 */

import ICAL from "ical.js";
import { addDays, diffDays, formatLocalDateTime, isValidYmd, pad2, parseYmd } from "./dates";
import type { EventStatus } from "./types";

export interface IcsOccurrence {
	uid: string;
	title: string;
	allDay: boolean;
	/** All-day: `YYYY-MM-DD` inclusive. Timed: local `YYYY-MM-DDTHH:mm`. */
	start: string;
	/** All-day: `YYYY-MM-DD` inclusive. Timed: local `YYYY-MM-DDTHH:mm` (exclusive end). */
	end: string;
	location: string;
	description: string;
	/**
	 * The event's `CATEGORIES`, one entry per value. Optional because occurrences
	 * cached by an older Lam carry none — search treats a missing list as empty.
	 */
	categories?: string[];
	/**
	 * The VEVENT's `STATUS`, lowercased. Optional because occurrences cached by
	 * an older Lam carry none — a missing status reads as confirmed.
	 */
	status?: EventStatus;
	/** True when the occurrence came from a repeating series. */
	recurring: boolean;
	/**
	 * True when this occurrence is one instance of a series that was changed on its
	 * own (`RECURRENCE-ID`) — the exception's own VEVENT, not its master.
	 */
	override: boolean;
	/**
	 * True when the VEVENT carries `X-LAM-TASK` — one of the tasks Lam published
	 * with its calendar (0.6.12). Kept so a published task read back is recognised
	 * and never drawn as an event; optional because occurrences cached by an
	 * earlier Lam carry none.
	 */
	lamTask?: boolean;
}

/** Safety valve: never walk more than this many instances of one event. */
const MAX_OCCURRENCES = 5000;

function pad(n: number): string {
	return pad2(n);
}

function dateOnly(t: ICAL.Time): string {
	return `${t.year}-${pad(t.month)}-${pad(t.day)}`;
}

function textOf(event: ICAL.Event, prop: string): string {
	const value = event.component.getFirstPropertyValue(prop);
	if (value == null) return "";
	return String(value);
}

/**
 * An event's `CATEGORIES` as a list: ical.js hands back one value per
 * comma-separated entry (`CATEGORIES:work,deep` is two), and one written with
 * its own separator is split again here so both spellings read the same. The
 * header search matches these as `#work` / `#deep`, by prefix.
 */
function categoriesOf(event: ICAL.Event): string[] {
	const property = event.component.getFirstProperty("categories");
	if (!property) return [];
	const out: string[] = [];
	for (const value of property.getValues()) {
		for (const part of String(value).split(",")) {
			const category = part.trim();
			if (category !== "") out.push(category);
		}
	}
	return out;
}

/** True when a VEVENT is one of the tasks Lam published with its calendar. */
function isPublishedTaskProperty(event: ICAL.Event): boolean {
	return event.component.getFirstProperty("x-lam-task") != null;
}

/**
 * An event's `STATUS` as Lam draws it: `CANCELLED` and `TENTATIVE` are carried
 * through (they change how the row reads), anything else — including no
 * `STATUS` at all — is a confirmed event.
 */
function statusOf(event: ICAL.Event): EventStatus {
	const value = textOf(event, "status").trim().toUpperCase();
	if (value === "CANCELLED") return "cancelled";
	if (value === "TENTATIVE") return "tentative";
	return "confirmed";
}

/** Days (all-day) or milliseconds (timed) a series instance lasts. */
function durationOf(event: ICAL.Event): { ms: number; days: number } {
	try {
		const start = event.startDate;
		const end = event.endDate;
		if (start.isDate) {
			const days = Math.max(1, diffDays(dateOnly(start), dateOnly(end)));
			return { ms: days * 86400000, days };
		}
		return { ms: Math.max(0, end.toJSDate().getTime() - start.toJSDate().getTime()), days: 1 };
	} catch {
		return { ms: 0, days: 1 };
	}
}

/**
 * One occurrence of `event`, starting at `start` (its own DTSTART unless a
 * recurrence instance is given) and lasting the series' duration.
 */
function makeOccurrence(
	event: ICAL.Event,
	uid: string,
	recurring: boolean,
	from: string,
	to: string,
	start?: ICAL.Time,
	duration?: { ms: number; days: number },
	override = false,
): IcsOccurrence | null {
	let startTime: ICAL.Time;
	try {
		startTime = start ?? event.startDate;
		if (!startTime) return null;
	} catch {
		return null;
	}

	const length = duration ?? durationOf(event);

	if (startTime.isDate) {
		const startDay = dateOnly(startTime);
		const end = addDays(startDay, Math.max(0, length.days - 1));
		if (startDay > to || end < from) return null;
		return {
			uid,
			title: textOf(event, "summary") || "(no title)",
			allDay: true,
			start: startDay,
			end,
			location: textOf(event, "location"),
			description: textOf(event, "description"),
			categories: categoriesOf(event),
			status: statusOf(event),
			recurring,
			override,
			lamTask: isPublishedTaskProperty(event),
		};
	}

	let startDate: Date;
	try {
		startDate = startTime.toJSDate();
	} catch {
		return null;
	}
	// A `DTSTART` without `DTEND`/`DURATION` is a ZERO-LENGTH event (0.6.12): it
	// used to be stretched by a minute, which showed every such event as
	// "16:00–16:01". The views draw a point in time as its start time alone.
	const endMs = startDate.getTime() + Math.max(0, length.ms);
	const endDate = new Date(endMs);

	const windowStart = parseYmd(from);
	const windowEnd = parseYmd(to);
	if (!windowStart || !windowEnd) return null;
	windowEnd.setHours(23, 59, 59, 999);
	if (startDate.getTime() > windowEnd.getTime() || endDate.getTime() < windowStart.getTime()) {
		return null;
	}

	return {
		uid,
		title: textOf(event, "summary") || "(no title)",
		allDay: false,
		start: formatLocalDateTime(startDate),
		end: formatLocalDateTime(endDate),
		location: textOf(event, "location"),
		description: textOf(event, "description"),
		categories: categoriesOf(event),
		status: statusOf(event),
		recurring,
		override,
		lamTask: isPublishedTaskProperty(event),
	};
}

function msOf(time: ICAL.Time | null | undefined): number | null {
	if (!time) return null;
	try {
		return time.toJSDate().getTime();
	} catch {
		return null;
	}
}

/**
 * Identity of an instance, for matching a master occurrence to its
 * RECURRENCE-ID override. Date values are compared as dates: a `VALUE=DATE`
 * instant means "that calendar day", and converting it to an instant would make
 * the comparison depend on the machine's time zone.
 */
function instanceKey(time: ICAL.Time | null | undefined): string | null {
	if (!time) return null;
	if (time.isDate) return `D:${dateOnly(time)}`;
	const ms = msOf(time);
	return ms === null ? null : `T:${ms}`;
}

interface Group {
	master?: ICAL.Event;
	exceptions: ICAL.Event[];
}

/** One `.ics` file, parsed once and expanded for whatever window is asked for. */
export class IcsCalendar {
	private constructor(private readonly groups: Map<string, Group>) {}

	/**
	 * Parse the contents of one `.ics` file. `null` when the file is empty,
	 * unreadable as iCalendar, or holds no usable VEVENT.
	 */
	static parse(source: string): IcsCalendar | null {
		if (!source.trim()) return null;

		let root: ICAL.Component;
		try {
			root = new ICAL.Component(ICAL.parse(source));
		} catch {
			return null;
		}

		let components: ICAL.Component[];
		try {
			const found = root.getAllSubcomponents("vevent");
			components = found ?? [];
		} catch {
			return null;
		}

		const groups = new Map<string, Group>();
		for (const component of components) {
			let event: ICAL.Event;
			try {
				event = new ICAL.Event(component);
				// Touch the dates now: a broken TZID must not poison the whole file.
				void event.startDate;
				void event.endDate;
			} catch {
				continue;
			}
			// A cancelled VEVENT is kept, not skipped: the row draws it struck
			// through with the word "cancelled" after it (0.6.8).
			const uid = textOf(event, "uid") || "no-uid";
			let group = groups.get(uid);
			if (!group) {
				group = { exceptions: [] };
				groups.set(uid, group);
			}
			if (event.isRecurrenceException()) group.exceptions.push(event);
			else group.master = event;
		}

		return groups.size === 0 ? null : new IcsCalendar(groups);
	}

	/** Every occurrence overlapping `from`..`to` (inclusive `YYYY-MM-DD` bounds). */
	occurrences(from: string, to: string): IcsOccurrence[] {
		if (!isValidYmd(from) || !isValidYmd(to)) return [];

		const windowStart = parseYmd(from);
		const windowEnd = parseYmd(to);
		if (!windowStart || !windowEnd) return [];
		windowEnd.setHours(23, 59, 59, 999);

		const out: IcsOccurrence[] = [];

		for (const [uid, group] of this.groups) {
			// Overrides stand on their own: the master's instance at the same
			// RECURRENCE-ID is dropped below.
			const overriddenStarts = new Set<string>();
			for (const exception of group.exceptions) {
				const recurrenceId = exception.component.getFirstPropertyValue("recurrence-id") as ICAL.Time | null;
				const key = instanceKey(recurrenceId);
				if (key !== null) overriddenStarts.add(key);
				const occurrence = makeOccurrence(exception, uid, true, from, to, undefined, undefined, true);
				if (occurrence) out.push(occurrence);
			}

			const master = group.master;
			if (!master) continue;

			let recurring: boolean;
			try {
				recurring = master.isRecurring();
			} catch {
				recurring = false;
			}

			if (!recurring) {
				const occurrence = makeOccurrence(master, uid, false, from, to);
				if (occurrence) out.push(occurrence);
				continue;
			}

			let iterator: ReturnType<ICAL.Event["iterator"]>;
			try {
				iterator = master.iterator();
			} catch {
				continue;
			}

			const duration = durationOf(master);
			// Instances that began before the window can still overlap it.
			const earliest = windowStart.getTime() - duration.ms - 86400000;

			for (let i = 0; i < MAX_OCCURRENCES; i++) {
				let occurrenceTime: ICAL.Time | null;
				try {
					occurrenceTime = iterator.next();
				} catch {
					break;
				}
				if (!occurrenceTime) break;

				const occurrenceMs = msOf(occurrenceTime);
				if (occurrenceMs === null) break;
				if (occurrenceMs > windowEnd.getTime()) break;
				if (occurrenceMs < earliest) continue;
				const key = instanceKey(occurrenceTime);
				if (key !== null && overriddenStarts.has(key)) continue;

				const occurrence = makeOccurrence(master, uid, true, from, to, occurrenceTime, duration);
				if (occurrence) out.push(occurrence);
			}
		}

		out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
		return out;
	}
}

/**
 * Parse and expand in one step. The views keep an `IcsCalendar` instead, so a
 * file is parsed once and expanded per window; this is the convenient form for
 * callers holding a one-off body (and for the tests).
 */
export function parseCalendarData(source: string, from: string, to: string): IcsOccurrence[] {
	const calendar = IcsCalendar.parse(source);
	return calendar ? calendar.occurrences(from, to) : [];
}
