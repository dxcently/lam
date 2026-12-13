/**
 * Date helpers shared by the task parser, the recurrence expander and the views.
 *
 * Calendar days are plain `YYYY-MM-DD` strings. Month arithmetic is done on UTC
 * midnight so a daylight-saving jump can never shift a day, and so that a date
 * string round-trips exactly. Timed values use local `YYYY-MM-DDTHH:mm`.
 *
 * A week's first day is a NUMBER since 0.6.14 — `weekStart`, 0 = Sunday … 6 =
 * Saturday, the "Week starts on" setting — where the helpers used to take a
 * `mondayStart` boolean. Every layout of a week (the weekday headers, the month
 * grids, the Week view's range, the step "start of week") follows it, so the two
 * start days are not two code paths any more.
 */

export function pad2(n: number): string {
	return n < 10 ? `0${n}` : String(n);
}

/** A local `YYYY-MM-DD` for the given Date. */
export function formatYmd(d: Date): string {
	return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** Today, in local time. */
export function todayYmd(): string {
	return formatYmd(new Date());
}

/** UTC midnight for a `YYYY-MM-DD` string; `null` when the string is not a date. */
function toUtc(s: string): Date | null {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
	if (!m) return null;
	const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
	return Number.isNaN(d.getTime()) ? null : d;
}

export function isValidYmd(s: string): boolean {
	return toUtc(s) !== null;
}

/** Local midnight for a `YYYY-MM-DD` string. */
export function parseYmd(s: string): Date | null {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
	if (!m) return null;
	const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
	return Number.isNaN(d.getTime()) ? null : d;
}

function fromUtc(d: Date): string {
	return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

/** `days` after (or before, when negative) a calendar day. */
export function addDays(ymd: string, days: number): string {
	const d = toUtc(ymd);
	if (!d) return ymd;
	d.setUTCDate(d.getUTCDate() + days);
	return fromUtc(d);
}

/** Whole days from `a` to `b`; negative when `b` is earlier. */
export function diffDays(a: string, b: string): number {
	const da = toUtc(a);
	const db = toUtc(b);
	if (!da || !db) return 0;
	return Math.round((db.getTime() - da.getTime()) / 86400000);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekday(ymd: string): number {
	const d = toUtc(ymd);
	return d ? d.getUTCDay() : 0;
}

/**
 * First day of the week containing `ymd`. `weekStart` is the week's first day,
 * 0 = Sunday … 6 = Saturday — the "Week starts on" setting (0.6.14).
 */
export function startOfWeek(ymd: string, weekStart: number): string {
	const wd = weekday(ymd);
	return addDays(ymd, -((wd - weekStart + 7) % 7));
}

/** `YYYY-MM` key for a day. */
export function monthKey(ymd: string): string {
	return ymd.slice(0, 7);
}

/** Shifts a `YYYY-MM` key by `n` months. */
export function addMonths(ym: string, n: number): string {
	const y = Number(ym.slice(0, 4));
	const m = Number(ym.slice(5, 7));
	const total = y * 12 + (m - 1) + n;
	const ny = Math.floor(total / 12);
	const nm = total % 12;
	return `${ny}-${pad2(nm + 1)}`;
}

/** Number of days in a `YYYY-MM` month. */
export function daysInMonth(ym: string): number {
	const y = Number(ym.slice(0, 4));
	const m = Number(ym.slice(5, 7));
	return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** First day of a `YYYY-MM` month. */
export function firstOfMonth(ym: string): string {
	return `${ym}-01`;
}

/** Last day of a `YYYY-MM` month. */
export function lastOfMonth(ym: string): string {
	return `${ym}-${pad2(daysInMonth(ym))}`;
}

/**
 * The 6×7 grid of days for a month, starting on the week's first day and
 * covering the whole visible span (leading/trailing days included).
 */
export function monthGrid(ym: string, weekStart: number): string[] {
	const start = startOfWeek(firstOfMonth(ym), weekStart);
	const out: string[] = [];
	for (let i = 0; i < 42; i++) out.push(addDays(start, i));
	return out;
}

/** Local `YYYY-MM-DDTHH:mm` for a Date. */
export function formatLocalDateTime(d: Date): string {
	return `${formatYmd(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Parse a local `YYYY-MM-DDTHH:mm` value. */
export function parseLocalDateTime(s: string): Date | null {
	const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(s);
	if (!m) return null;
	const d = new Date(
		Number(m[1]),
		Number(m[2]) - 1,
		Number(m[3]),
		Number(m[4]),
		Number(m[5]),
		0,
		0,
	);
	return Number.isNaN(d.getTime()) ? null : d;
}

/** Minutes since local midnight of a timed value. */
export function minutesOfDay(s: string): number {
	const t = parseLocalDateTime(s);
	return t ? t.getHours() * 60 + t.getMinutes() : 0;
}

/** The calendar day a timed value falls on. */
export function dayOf(s: string): string {
	return s.slice(0, 10);
}

/** `HH:mm` for a timed value; `''` for an all-day value. */
export function formatTime(s: string): string {
	if (s.length <= 10) return "";
	return s.slice(11, 16);
}

const MONTH_NAMES = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
];

const WEEKDAY_NAMES = [
	"Sunday",
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
];

export function monthName(monthIndex: number): string {
	return MONTH_NAMES[monthIndex] ?? "";
}

/** e.g. `January 2026`. */
export function monthLabel(ym: string): string {
	return `${monthName(Number(ym.slice(5, 7)) - 1)} ${ym.slice(0, 4)}`;
}

/** e.g. `Mon 12` — a compact day heading. */
export function dayLabel(ymd: string): string {
	return `${WEEKDAY_NAMES[weekday(ymd)].slice(0, 3)} ${Number(ymd.slice(8, 10))}`;
}

/**
 * e.g. `Wed 16 Dec` — a day with its month, for a surface with room for one more
 * word than `dayLabel` and none for a year: the sidebar's Upcoming headings, and a
 * DEADLINE's due date in an event's popup (0.6.20).
 */
export function compactDayLabel(ymd: string): string {
	return `${dayLabel(ymd)} ${monthName(Number(ymd.slice(5, 7)) - 1).slice(0, 3)}`;
}

/** e.g. `Monday, 12 January 2026`. */
export function longDayLabel(ymd: string): string {
	return `${WEEKDAY_NAMES[weekday(ymd)]}, ${Number(ymd.slice(8, 10))} ${monthName(
		Number(ymd.slice(5, 7)) - 1,
	)} ${ymd.slice(0, 4)}`;
}

/**
 * The ISO-8601 week number: week 1 is the week holding the year's first
 * Thursday, and a week belongs to the year its Thursday falls in.
 */
function isoWeekNumber(ymd: string): number {
	const date = toUtc(ymd);
	if (!date) return 1;
	// The Thursday of this ISO week — the day that names the week's year…
	date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7) + 3);
	const thursday = date.getTime();
	// …and the year's first Thursday, 4 January always being in week 1.
	date.setUTCMonth(0, 4);
	date.setUTCDate(4 - ((date.getUTCDay() + 6) % 7) + 3);
	return 1 + Math.round((thursday - date.getTime()) / (7 * 86400000));
}

/** The first day of week 1 of `year`: the week the 1st of January sits in. */
function weekOneStart(year: number, weekStart: number): string {
	return startOfWeek(`${year}-01-01`, weekStart);
}

/**
 * The week number a day belongs to (0.6.14) — what "Show week numbers" puts in
 * the month grids, the Week view's label and the day headings.
 *
 * Two schemes, one per kind of week:
 *
 *  - Monday-start weeks are ISO-8601: week 1 holds the year's first Thursday, so
 *    a week at either end of the year belongs to the year its Thursday is in
 *    (2027-01-01 is still week 53 of 2026).
 *  - Any other start day: week 1 is the week containing 1 January, weeks begin on
 *    the chosen day, and a week that straddles New Year belongs to the year whose
 *    1 January it contains — every week gets exactly one number.
 */
export function weekNumber(ymd: string, weekStart: number): number {
	if (!isValidYmd(ymd)) return 1;
	if (weekStart === 1) return isoWeekNumber(ymd);
	const year = Number(ymd.slice(0, 4));
	let first = weekOneStart(year, weekStart);
	if (ymd < first) {
		first = weekOneStart(year - 1, weekStart);
	} else {
		const next = weekOneStart(year + 1, weekStart);
		if (ymd >= next) first = next;
	}
	// Counted between the two weeks' FIRST days, so a day in the middle of a week
	// counts that whole week once.
	return Math.round(diffDays(first, startOfWeek(ymd, weekStart)) / 7) + 1;
}

/**
 * The day of the year, 1–366 (0.6.14) — what "Show day numbers" appends to the
 * day headings. Counted on UTC midnight, so no daylight-saving hour is ever
 * counted twice or lost.
 */
export function dayOfYear(ymd: string): number {
	const date = toUtc(ymd);
	if (!date) return 1;
	const start = Date.UTC(date.getUTCFullYear(), 0, 1);
	return Math.round((date.getTime() - start) / 86400000) + 1;
}

/** Weekday header cells in display order, from the week's first day (0.6.14). */
export function weekdayHeaders(weekStart: number): string[] {
	const out: string[] = [];
	for (let i = 0; i < 7; i++) out.push(WEEKDAY_NAMES[(weekStart + i) % 7].slice(0, 3));
	return out;
}

/** A weekday's name — `0 Sunday … 6 Saturday` — for the "Week starts on" list. */
export function weekdayName(index: number): string {
	return WEEKDAY_NAMES[((index % 7) + 7) % 7] ?? "";
}

/** `HH:mm` from minutes since midnight. */
export function formatMinutes(minutes: number): string {
	return `${pad2(Math.floor(minutes / 60) % 24)}:${pad2(minutes % 60)}`;
}
