/**
 * Expansion of Obsidian Tasks `🔁` recurrence rules for display.
 *
 * Supported forms (the subset the Tasks plugin writes):
 *   every day / every N days
 *   every week / every N weeks / every week on Monday, Wednesday
 *   every month / every N months / every month on the 1st / on the last
 *   every year / every N years
 *
 * `when done` (and anything unparseable) cannot be projected onto future days —
 * the next date is decided when the task is ticked — so it expands to nothing
 * and the task simply stays on its own date.
 */

import { addDays, daysInMonth, isValidYmd, startOfWeek } from "./dates";

export type RecurKind = "daily" | "weekly" | "monthly" | "yearly" | "whenDone" | "unknown";

export interface RecurRule {
	kind: RecurKind;
	/** Repeat every `interval` units; 1 when the rule says just "every week". */
	interval: number;
	/** ISO weekday numbers, 1 = Monday … 7 = Sunday, for "every week on …". */
	weekdays: number[];
	/** Days of the month for "every month on …", or "last". */
	monthDays: (number | "last")[];
}

const WEEKDAYS: Record<string, number> = {
	monday: 1,
	mon: 1,
	tuesday: 2,
	tue: 2,
	tues: 2,
	wednesday: 3,
	wed: 3,
	thursday: 4,
	thu: 4,
	thur: 4,
	thurs: 4,
	friday: 5,
	fri: 5,
	saturday: 6,
	sat: 6,
	sunday: 7,
	sun: 7,
};

/** ISO weekday number, 1 = Monday … 7 = Sunday. */
export function isoWeekday(ymd: string): number {
	const d = new Date(`${ymd}T00:00:00Z`);
	return ((d.getUTCDay() + 6) % 7) + 1;
}

function parseWeekdayList(text: string): number[] {
	const out: number[] = [];
	for (const part of text.split(/,|\band\b/)) {
		const name = part.trim().replace(/\.$/, "");
		const wd = WEEKDAYS[name];
		if (wd && !out.includes(wd)) out.push(wd);
	}
	return out;
}

function parseMonthDayList(text: string): (number | "last")[] {
	const out: (number | "last")[] = [];
	for (const part of text.split(/,|\band\b/)) {
		const token = part.trim().replace(/^the\s+/, "");
		if (token === "last") {
			if (!out.includes("last")) out.push("last");
			continue;
		}
		const m = /^(\d{1,2})(?:st|nd|rd|th)?$/.exec(token);
		if (!m) continue;
		const day = Number(m[1]);
		if (day >= 1 && day <= 31 && !out.includes(day)) out.push(day);
	}
	return out;
}

/** Parse a `🔁` rule into its parts. Unrecognised text yields `kind: "unknown"`. */
export function parseRecurrence(rule: string): RecurRule {
	const text = rule
		.replace(/🔁/g, " ")
		.trim()
		.toLowerCase()
		.replace(/\s+/g, " ");

	const base: RecurRule = { kind: "unknown", interval: 1, weekdays: [], monthDays: [] };

	if (text === "" || text === "when done") {
		return text === "when done" ? { ...base, kind: "whenDone" } : base;
	}

	const m = /^every\s+(?:(\d+)\s+)?(day|days|week|weeks|month|months|year|years)\b(.*)$/.exec(text);
	if (!m) return base;

	const interval = m[1] ? Number(m[1]) : 1;
	if (!Number.isFinite(interval) || interval < 1) return base;

	const rest = m[3].trim();
	const unit = m[2];

	switch (unit) {
		case "day":
		case "days": {
			if (rest !== "") return base;
			return { ...base, kind: "daily", interval };
		}
		case "week":
		case "weeks": {
			if (rest === "") return { ...base, kind: "weekly", interval };
			const on = /^on\s+(.+)$/.exec(rest);
			if (!on) return base;
			const weekdays = parseWeekdayList(on[1]);
			if (weekdays.length === 0) return base;
			return { ...base, kind: "weekly", interval, weekdays };
		}
		case "month":
		case "months": {
			if (rest === "") return { ...base, kind: "monthly", interval };
			const on = /^on\s+(?:the\s+)?(.+)$/.exec(rest);
			if (!on) return base;
			const monthDays = parseMonthDayList(on[1]);
			if (monthDays.length === 0) return base;
			return { ...base, kind: "monthly", interval, monthDays };
		}
		case "year":
		case "years": {
			if (rest !== "") return base;
			return { ...base, kind: "yearly", interval };
		}
	}
	return base;
}

function ymdParts(ymd: string): { year: number; month: number; day: number } {
	return {
		year: Number(ymd.slice(0, 4)),
		month: Number(ymd.slice(5, 7)),
		day: Number(ymd.slice(8, 10)),
	};
}

function monthStamp(ymd: string): number {
	const p = ymdParts(ymd);
	return p.year * 12 + (p.month - 1);
}

function stampToYm(stamp: number): string {
	return `${Math.floor(stamp / 12)}-${String((stamp % 12) + 1).padStart(2, "0")}`;
}

/**
 * Occurrences after `start` and up to `until` (both inclusive bounds on the
 * returned dates; `start` itself is not repeated). At most `maxOccurrences`
 * dates are produced.
 *
 * `notBefore` keeps a long-running series cheap: dates earlier than it are
 * computed but not collected, so a daily task placed years ago still projects
 * into a window far from its anchor without producing thousands of dates.
 */
export function expandOccurrences(
	rule: string | RecurRule,
	start: string,
	until: string,
	maxOccurrences = 400,
	notBefore = "",
): string[] {
	if (!isValidYmd(start) || !isValidYmd(until) || start > until) return [];
	const parsed = typeof rule === "string" ? parseRecurrence(rule) : rule;
	const floor = isValidYmd(notBefore) ? notBefore : "";

	const accept = (d: string): boolean => d > start && d <= until && (floor === "" || d >= floor);
	const out: string[] = [];
	const push = (d: string): void => {
		if (accept(d) && !out.includes(d)) out.push(d);
	};

	// A hard ceiling on loop turns, so a huge interval or a far-away `until`
	// can never spin: occurrences themselves are also capped below.
	const MAX_STEPS = 20000;

	switch (parsed.kind) {
		case "daily": {
			for (let k = 1; k <= MAX_STEPS; k++) {
				const d = addDays(start, parsed.interval * k);
				if (d > until) break;
				push(d);
				if (out.length >= maxOccurrences) break;
			}
			break;
		}
		case "weekly": {
			if (parsed.weekdays.length === 0) {
				for (let k = 1; k <= MAX_STEPS; k++) {
					const d = addDays(start, 7 * parsed.interval * k);
					if (d > until) break;
					push(d);
					if (out.length >= maxOccurrences) break;
				}
			} else {
				// ISO weeks, always from Monday: this is the recurrence rule's own
				// arithmetic, not the display's "Week starts on" (0.6.14).
				const weekStart = startOfWeek(start, 1);
				for (let k = 0; k <= MAX_STEPS; k++) {
					const block = addDays(weekStart, 7 * parsed.interval * k);
					if (block > until) break;
					for (const wd of [...parsed.weekdays].sort((a, b) => a - b)) {
						push(addDays(block, wd - 1));
					}
					if (out.length >= maxOccurrences) break;
				}
			}
			break;
		}
		case "monthly": {
			const stamp = monthStamp(start);
			const anchorDay = ymdParts(start).day;
			// k = 0 matters for a named day of the month: a later day in the
			// current month is still a future occurrence.
			for (let k = 0; k <= MAX_STEPS; k++) {
				const ym = stampToYm(stamp + parsed.interval * k);
				if (`${ym}-01` > until) break;
				const dim = daysInMonth(ym);
				if (parsed.monthDays.length === 0) {
					const day = Math.min(anchorDay, dim);
					push(`${ym}-${String(day).padStart(2, "0")}`);
				} else {
					const days = parsed.monthDays
						.map((md) => (md === "last" ? dim : Math.min(md, dim)))
						.sort((a, b) => a - b);
					for (const day of days) push(`${ym}-${String(day).padStart(2, "0")}`);
				}
				if (out.length >= maxOccurrences) break;
			}
			break;
		}
		case "yearly": {
			const p = ymdParts(start);
			for (let k = 1; k <= MAX_STEPS; k++) {
				const year = p.year + parsed.interval * k;
				if (`${year}-01-01` > until) break;
				const ym = `${year}-${String(p.month).padStart(2, "0")}`;
				// 29 February only exists in leap years; skip the others outright
				// rather than silently moving the anniversary to the 28th.
				if (p.day > daysInMonth(ym)) continue;
				push(`${ym}-${String(p.day).padStart(2, "0")}`);
				if (out.length >= maxOccurrences) break;
			}
			break;
		}
		case "whenDone":
		case "unknown":
			return [];
	}

	out.sort();
	return out.slice(0, maxOccurrences);
}

/** `true` when the rule can be projected forward for display. */
export function isExpandable(rule: string): boolean {
	const kind = parseRecurrence(rule).kind;
	return kind !== "unknown" && kind !== "whenDone";
}
