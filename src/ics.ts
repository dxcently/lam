/** iCalendar to occurrences, through ical.js. */

import ICAL from "ical.js";
import { addDays, diffDays, formatLocalDateTime, isValidYmd, pad2, parseYmd } from "./dates";
import { readIcon } from "./icon";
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
	categories?: string[];
	status?: EventStatus;
	/** True when the occurrence came from a repeating series. */
	recurring: boolean;
	override: boolean;
	lamTask?: boolean;
	/** `X-LAM-ICON`: a single emoji this event wears in place of its marker. */
	icon?: string;
}

/** Safety valve: never walk more than this many instances of one event. */
const MAX_OCCURRENCES = 5000;

/** How long one event's expansion may take before it gives up, in milliseconds. */
const EXPANSION_BUDGET_MS = 50;

/** Days in each month, February at its leap-year longest: a day 29 is possible. */
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** UIDs already warned about, so a hostile rule logs once and not every render. */
const warnedRules = new Set<string>();

/** The RRULE's `NAME=value` parts, upper-cased. */
function ruleParts(rule: string): Map<string, string> {
	const parts = new Map<string, string>();
	for (const piece of rule.toUpperCase().split(";")) {
		const at = piece.indexOf("=");
		if (at > 0) parts.set(piece.slice(0, at).trim(), piece.slice(at + 1).trim());
	}
	return parts;
}

/** The integers an RRULE part lists; `null` when one of them is not an integer. */
function numbersOf(value: string | undefined): number[] | null {
	if (value === undefined || value === "") return [];
	const out: number[] = [];
	for (const part of value.split(",")) {
		const number = Number(part.trim());
		if (!Number.isInteger(number)) return null;
		out.push(number);
	}
	return out;
}

/** True when every listed number is inside `1..max`, or its negative is. */
function withinRange(values: readonly number[] | null, max: number, negative = true): boolean {
	if (values === null) return false;
	return values.every((n) => (n > 0 ? n <= max : negative && n < 0 && -n <= max));
}

/** Why an RRULE can never expand — ical.js would loop on it — or `null`. */
export function rruleProblem(rule: string): string | null {
	const parts = ruleParts(rule);
	const freq = parts.get("FREQ") ?? "";
	if (freq === "SECONDLY" || freq === "MINUTELY") return `${freq} is too frequent to expand`;
	const interval = numbersOf(parts.get("INTERVAL"));
	if (interval === null || interval.some((n) => n < 1)) return "INTERVAL must be at least 1";

	const months = numbersOf(parts.get("BYMONTH"));
	const monthDays = numbersOf(parts.get("BYMONTHDAY"));
	if (months === null || !withinRange(months, 12, false)) return "BYMONTH out of range";
	if (monthDays === null || !withinRange(monthDays, 31)) return "BYMONTHDAY out of range";
	if (months.length > 0 && monthDays.length > 0) {
		// A negative day always exists; a positive one only in a month that long.
		const possible = months.some((month) =>
			monthDays.some((day) => day < 0 || day <= (DAYS_IN_MONTH[month - 1] ?? 0)),
		);
		if (!possible) return "no such month and day";
	}
	if (!withinRange(numbersOf(parts.get("BYYEARDAY")), 366)) return "BYYEARDAY out of range";
	if (!withinRange(numbersOf(parts.get("BYWEEKNO")), 53)) return "BYWEEKNO out of range";
	const setPos = numbersOf(parts.get("BYSETPOS"));
	if (setPos === null || !withinRange(setPos, 366)) return "BYSETPOS out of range";
	return null;
}

/** The first problem any of an event's RRULEs has, or `null` when they look expandable. */
function ruleProblemOf(event: ICAL.Event): string | null {
	let rules: ICAL.Property[] = [];
	try {
		rules = event.component.getAllProperties("rrule") ?? [];
	} catch {
		return null;
	}
	for (const property of rules) {
		const value = property.getFirstValue();
		const rule = value == null ? "" : String(value.toString() ?? "");
		if (rule.trim() === "") continue;
		const problem = rruleProblem(rule);
		if (problem !== null) return problem;
	}
	return null;
}

/** The rule parts that are anchored at DTSTART, so a later start would change results. */
const ANCHORED_PARTS = new Set([
	"BYMONTH",
	"BYMONTHDAY",
	"BYYEARDAY",
	"BYWEEKNO",
	"BYDAY",
	"BYHOUR",
	"BYMINUTE",
	"BYSECOND",
	"BYSETPOS",
	"COUNT",
]);

/**
 * A later member of a bare interval rule to seed the iterator with, or `null`.
 * Only DAILY and WEEKLY are day arithmetic; a BY* part or COUNT is counted from
 * DTSTART, and MONTHLY/YEARLY do not land on the same days, so both stay as is.
 */
function fastForwardStart(master: ICAL.Event, earliestMs: number, durationMs: number): ICAL.Time | null {
	try {
		if (master.component.hasProperty("rdate")) return null;
		const properties = master.component.getAllProperties("rrule") ?? [];
		if (properties.length !== 1) return null;
		const value = properties[0].getFirstValue();
		const parts = ruleParts(value == null ? "" : String(value.toString() ?? ""));
		if ([...parts.keys()].some((key) => ANCHORED_PARTS.has(key))) return null;
		const freq = parts.get("FREQ") ?? "";
		const perPeriod = freq === "DAILY" ? 1 : freq === "WEEKLY" ? 7 : 0;
		if (perPeriod === 0) return null;
		const interval = parts.has("INTERVAL") ? Number(parts.get("INTERVAL")) : 1;
		if (!Number.isInteger(interval) || interval < 1) return null;

		const startMs = master.startDate.toJSDate().getTime();
		const periods = Math.floor((earliestMs - durationMs - startMs) / (perPeriod * 86400000));
		if (periods < interval) return null;
		const days = Math.floor(periods / interval) * interval * perPeriod;
		const start = master.startDate.clone();
		start.addDuration(ICAL.Duration.fromString(`P${days}D`));
		return start;
	} catch {
		return null;
	}
}

function warnOnce(uid: string, problem: string): void {
	if (warnedRules.has(uid)) return;
	if (warnedRules.size > 1000) warnedRules.clear();
	warnedRules.add(uid);
	console.warn(`Lam: not expanding the repeat of ${uid} (${problem}); showing its first occurrence only.`);
}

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

/** `X-LAM-ICON` as a usable emoji: anything else on the property is ignored. */
function iconOf(event: ICAL.Event): string | undefined {
	return readIcon(textOf(event, "x-lam-icon"));
}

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
			icon: iconOf(event),
		};
	}

	let startDate: Date;
	try {
		startDate = startTime.toJSDate();
	} catch {
		return null;
	}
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
		icon: iconOf(event),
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

function instanceKey(time: ICAL.Time | null | undefined): string | null {
	if (!time) return null;
	if (time.isDate) return `D:${dateOnly(time)}`;
	const ms = msOf(time);
	return ms === null ? null : `T:${ms}`;
}

interface Group {
	master?: ICAL.Event;
	exceptions: ICAL.Event[];
	/** Why the event's repeat will not be expanded, from the rule as the FILE wrote it. */
	ruleProblem?: string;
}

/** The RRULE values keyed by UID, as written: ical.js normalises some of them away. */
function rawRules(source: string): Map<string, string[]> {
	const out = new Map<string, string[]>();
	let inside = false;
	let uid = "";
	let found: string[] = [];
	for (const line of source.replace(/\r?\n[ \t]/g, "").split(/\r?\n/)) {
		const upper = line.toUpperCase();
		if (upper.startsWith("BEGIN:VEVENT")) {
			inside = true;
			uid = "";
			found = [];
			continue;
		}
		if (upper.startsWith("END:VEVENT")) {
			if (inside && uid !== "" && found.length > 0) out.set(uid, [...(out.get(uid) ?? []), ...found]);
			inside = false;
			continue;
		}
		if (!inside) continue;
		const at = line.indexOf(":");
		if (at < 0) continue;
		const name = upper.slice(0, at).split(";")[0];
		if (name === "UID") uid = line.slice(at + 1).trim();
		else if (name === "RRULE") found.push(line.slice(at + 1).trim());
	}
	return out;
}

/** One `.ics` file, parsed once and expanded for whatever window is asked for. */
export class IcsCalendar {
	private constructor(private readonly groups: Map<string, Group>) {}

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

		const written = rawRules(source);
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
			const uid = textOf(event, "uid") || "no-uid";
			let group = groups.get(uid);
			if (!group) {
				group = { exceptions: [] };
				groups.set(uid, group);
			}
			if (event.isRecurrenceException()) group.exceptions.push(event);
			else group.master = event;
			if (group.ruleProblem === undefined) {
				for (const rule of written.get(uid) ?? []) {
					const problem = rruleProblem(rule);
					if (problem !== null) {
						group.ruleProblem = problem;
						break;
					}
				}
			}
		}

		return groups.size === 0 ? null : new IcsCalendar(groups);
	}

	/** Every UID the file holds — what says whether another calendar is this one. */
	uids(): string[] {
		return Array.from(this.groups.keys());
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
			const master = group.master;
			// An emoji is kept on the master, so every occurrence of the UID reads it
			// — an override of one day included, unless it carries one of its own.
			const masterIcon = master ? iconOf(master) : undefined;
			const overriddenStarts = new Set<string>();
			for (const exception of group.exceptions) {
				const recurrenceId = exception.component.getFirstPropertyValue("recurrence-id") as ICAL.Time | null;
				const key = instanceKey(recurrenceId);
				if (key !== null) overriddenStarts.add(key);
				const occurrence = makeOccurrence(exception, uid, true, from, to, undefined, undefined, true);
				if (!occurrence) continue;
				if (occurrence.icon === undefined) occurrence.icon = masterIcon;
				out.push(occurrence);
			}

			if (!master) continue;

			let recurring: boolean;
			try {
				recurring = master.isRecurring();
			} catch {
				recurring = false;
			}

			// A rule that can never be satisfied would loop inside ical.js forever,
			// so it is refused here and the event shows only its DTSTART instance.
			const problem = recurring ? (group.ruleProblem ?? ruleProblemOf(master)) : null;
			if (problem !== null) {
				warnOnce(uid, problem);
				const occurrence = makeOccurrence(master, uid, false, from, to);
				if (occurrence) out.push(occurrence);
				continue;
			}

			if (!recurring) {
				const occurrence = makeOccurrence(master, uid, false, from, to);
				if (occurrence) out.push(occurrence);
				continue;
			}

			const duration = durationOf(master);
			// Instances that began before the window can still overlap it.
			const earliest = windowStart.getTime() - duration.ms - 86400000;

			let iterator: ReturnType<ICAL.Event["iterator"]>;
			try {
				iterator = master.iterator(fastForwardStart(master, earliest, duration.ms) ?? undefined);
			} catch {
				continue;
			}
			// The iterator stays anchored at DTSTART (passing a later start would
			// change the rule's results), so an old series is skipped ahead instead
			// and the skipped instances do not use up the cap. The deadline is the
			// second line of defence, checked every 64 steps.
			const deadline = Date.now() + EXPANSION_BUDGET_MS;
			let emitted = 0;

			for (let step = 0; emitted < MAX_OCCURRENCES; step++) {
				if ((step & 63) === 0 && Date.now() > deadline) break;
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
				if (!occurrence) continue;
				out.push(occurrence);
				emitted++;
			}
		}

		out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
		return out;
	}
}

export function parseCalendarData(source: string, from: string, to: string): IcsOccurrence[] {
	const calendar = IcsCalendar.parse(source);
	return calendar ? calendar.occurrences(from, to) : [];
}
