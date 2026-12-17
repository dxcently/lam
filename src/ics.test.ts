import { describe, expect, it } from "vitest";
import { IcsCalendar, parseCalendarData } from "./ics";

const FILE = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Lam test//EN
BEGIN:VTIMEZONE
TZID:Europe/Berlin
BEGIN:DAYLIGHT
DTSTART:19700329T020000
TZOFFSETFROM:+0100
TZOFFSETTO:+0200
TZNAME:CEST
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU
END:DAYLIGHT
BEGIN:STANDARD
DTSTART:19701025T030000
TZOFFSETFROM:+0200
TZOFFSETTO:+0100
TZNAME:CET
RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU
END:STANDARD
END:VTIMEZONE
BEGIN:VEVENT
UID:standup@example.com
SUMMARY:Standup
LOCATION:Room 1
DESCRIPTION:Daily-ish catch up
CATEGORIES:work,deep
DTSTART;TZID=Europe/Berlin:20260105T090000
DTEND;TZID=Europe/Berlin:20260105T100000
RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=6
EXDATE;TZID=Europe/Berlin:20260119T090000
END:VEVENT
BEGIN:VEVENT
UID:standup@example.com
RECURRENCE-ID;TZID=Europe/Berlin:20260112T090000
SUMMARY:Standup (moved)
DTSTART;TZID=Europe/Berlin:20260112T140000
DTEND;TZID=Europe/Berlin:20260112T153000
END:VEVENT
BEGIN:VEVENT
UID:offsite@example.com
SUMMARY:Team offsite
DTSTART;VALUE=DATE:20260108
DTEND;VALUE=DATE:20260110
END:VEVENT
END:VCALENDAR`;

describe("parseCalendarData", () => {
	const occurrences = parseCalendarData(FILE, "2026-01-01", "2026-02-28");
	const standups = occurrences.filter((item) => item.uid === "standup@example.com");
	const offsite = occurrences.find((item) => item.uid === "offsite@example.com");

	it("expands the RRULE and converts TZID to local time (UTC+1 in January)", () => {
		expect(standups.map((item) => item.start)).toEqual([
			"2026-01-05T08:00",
			"2026-01-12T13:00",
			"2026-01-26T08:00",
			"2026-02-02T08:00",
			"2026-02-09T08:00",
		]);
	});

	it("drops the EXDATE instance", () => {
		expect(standups.some((item) => item.start.startsWith("2026-01-19"))).toBe(false);
	});

	it("places the RECURRENCE-ID override at its own time and title", () => {
		const moved = standups.find((item) => item.start.startsWith("2026-01-12"));
		expect(moved).toBeDefined();
		expect(moved?.start).toBe("2026-01-12T13:00");
		expect(moved?.end).toBe("2026-01-12T14:30");
		expect(moved?.title).toBe("Standup (moved)");
	});

	it("keeps the duration of each instance", () => {
		const first = standups.find((item) => item.start.startsWith("2026-01-05"));
		expect(first?.end).toBe("2026-01-05T09:00");
	});

	it("carries location and description", () => {
		const first = standups.find((item) => item.start.startsWith("2026-01-05"));
		expect(first?.location).toBe("Room 1");
		expect(first?.description).toBe("Daily-ish catch up");
		expect(first?.recurring).toBe(true);
	});

	it("reads CATEGORIES as one value per comma-separated entry", () => {
		const first = standups.find((item) => item.start.startsWith("2026-01-05"));
		expect(first?.categories).toEqual(["work", "deep"]);
		// An event with none carries an empty list, never undefined.
		expect(offsite?.categories).toEqual([]);
	});

	it("reads a multi-day all-day event as inclusive dates", () => {
		expect(offsite).toMatchObject({
			allDay: true,
			start: "2026-01-08",
			end: "2026-01-09",
			title: "Team offsite",
		});
	});

	it("returns nothing outside the requested window", () => {
		expect(parseCalendarData(FILE, "2025-01-01", "2025-01-31")).toEqual([]);
	});

	it("parses a file once and expands it for any window", () => {
		// What the plugin does: parse on a file change, expand per render.
		const calendar = IcsCalendar.parse(FILE);
		expect(calendar).not.toBeNull();
		expect(calendar?.occurrences("2026-01-05", "2026-01-05").map((item) => item.start)).toEqual([
			"2026-01-05T08:00",
		]);
		expect(calendar?.occurrences("2026-02-02", "2026-02-02").map((item) => item.start)).toEqual([
			"2026-02-02T08:00",
		]);
	});

	it("refuses a file that is not iCalendar at all", () => {
		expect(IcsCalendar.parse("")).toBeNull();
		expect(IcsCalendar.parse("not an icalendar")).toBeNull();
		expect(IcsCalendar.parse("BEGIN:VCALENDAR\nVERSION:2.0\nEND:VCALENDAR")).toBeNull();
	});

	it("does not fall over on an empty or broken body", () => {
		expect(parseCalendarData("", "2026-01-01", "2026-01-31")).toEqual([]);
		expect(parseCalendarData("not an icalendar", "2026-01-01", "2026-01-31")).toEqual([]);
	});

	it("reads a DTSTART with no DTEND as zero-length, and an all-day one as one day (0.6.12)", () => {
		const noEnd = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:point@example.com
SUMMARY:Pick up the keys
DTSTART:20260105T160000Z
END:VEVENT
BEGIN:VEVENT
UID:allday@example.com
SUMMARY:One day
DTSTART;VALUE=DATE:20260105
END:VEVENT
END:VCALENDAR`;
		const result = parseCalendarData(noEnd, "2026-01-01", "2026-01-31");
		expect(result).toHaveLength(2);
		const point = result.find((item) => item.uid === "point@example.com");
		// Zero-length, never "16:00–16:01": the start and the end are the same instant.
		expect(point).toMatchObject({ start: "2026-01-05T16:00", end: "2026-01-05T16:00", allDay: false });
		const allDay = result.find((item) => item.uid === "allday@example.com");
		expect(allDay).toMatchObject({ start: "2026-01-05", end: "2026-01-05", allDay: true });
	});

	it("moves a single instance of an all-day series by RECURRENCE-ID", () => {
		const allDaySeries = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:holiday@example.com
SUMMARY:Holiday
DTSTART;VALUE=DATE:20260105
DTEND;VALUE=DATE:20260106
RRULE:FREQ=WEEKLY;COUNT=3
END:VEVENT
BEGIN:VEVENT
UID:holiday@example.com
RECURRENCE-ID;VALUE=DATE:20260112
SUMMARY:Holiday (moved)
DTSTART;VALUE=DATE:20260113
DTEND;VALUE=DATE:20260114
END:VEVENT
END:VCALENDAR`;
		const result = parseCalendarData(allDaySeries, "2026-01-01", "2026-01-31");
		expect(result.map((item) => `${item.start}:${item.title}`)).toEqual([
			"2026-01-05:Holiday",
			"2026-01-13:Holiday (moved)",
			"2026-01-19:Holiday",
		]);
	});

	it("keeps a cancelled event and its STATUS", () => {
		const cancelled = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:cancelled@example.com
SUMMARY:Cancelled
STATUS:CANCELLED
DTSTART:20260105T090000Z
DTEND:20260105T100000Z
END:VEVENT
END:VCALENDAR`;
		const result = parseCalendarData(cancelled, "2026-01-01", "2026-01-31");
		expect(result).toHaveLength(1);
		expect(result[0].status).toBe("cancelled");
	});

	it("reads STATUS:TENTATIVE, and no STATUS as confirmed", () => {
		const source = (summary: string, status?: string): string => `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:${summary}@example.com
SUMMARY:${summary}
${status === undefined ? "" : `STATUS:${status}`}
DTSTART:20260105T090000Z
DTEND:20260105T100000Z
END:VEVENT
END:VCALENDAR`;
		expect(parseCalendarData(source("maybe", "TENTATIVE"), "2026-01-01", "2026-01-31")[0].status).toBe(
			"tentative",
		);
		expect(parseCalendarData(source("plain"), "2026-01-01", "2026-01-31")[0].status).toBe("confirmed");
	});

	it("marks a VEVENT Lam published from a task with X-LAM-TASK (0.6.12)", () => {
		const published = (uid: string, extra: string): string => `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:${uid}
SUMMARY:Pay rent
DTSTART;VALUE=DATE:20260105
${extra}
END:VEVENT
END:VCALENDAR`;
		const task = parseCalendarData(published("lam-task-abc1234", "X-LAM-TASK:1"), "2026-01-01", "2026-01-31")[0];
		expect(task.lamTask).toBe(true);
		const event = parseCalendarData(published("rent@example.com", ""), "2026-01-01", "2026-01-31")[0];
		expect(event.lamTask).toBe(false);
	});

	it("keeps non-recurring UTC events at their local time", () => {
		const single = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:single@example.com
SUMMARY:Call
DTSTART:20260105T090000Z
DTEND:20260105T093000Z
END:VEVENT
END:VCALENDAR`;
		const result = parseCalendarData(single, "2026-01-01", "2026-01-31");
		expect(result).toHaveLength(1);
		expect(result[0]).toMatchObject({
			start: "2026-01-05T09:00",
			end: "2026-01-05T09:30",
			allDay: false,
			recurring: false,
		});
	});
});

describe("a repeat rule that can never occur", () => {
	function series(uid: string, lines: string): string {
		return `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:${uid}
SUMMARY:Hostile
${lines}
END:VEVENT
END:VCALENDAR`;
	}

	it("shows only the DTSTART instance for FREQ=DAILY;BYMONTHDAY=31;BYMONTH=2", () => {
		const source = series(
			"feb31@example.com",
			"DTSTART:20260105T090000Z\nDTEND:20260105T100000Z\nRRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=31",
		);
		const started = Date.now();
		const result = parseCalendarData(source, "2026-01-01", "2026-03-31");
		expect(Date.now() - started).toBeLessThan(1000);
		expect(result.map((item) => item.start)).toEqual(["2026-01-05T09:00"]);
		expect(result[0].recurring).toBe(false);
	});

	it("does the same for BYMONTHDAY=30 with BYMONTH=2, and keeps a real 29 possible", () => {
		const feb30 = series(
			"feb30@example.com",
			"DTSTART:20260105T090000Z\nDTEND:20260105T100000Z\nRRULE:FREQ=MONTHLY;BYMONTH=2;BYMONTHDAY=30",
		);
		expect(parseCalendarData(feb30, "2026-01-01", "2026-03-31")).toHaveLength(1);

		const feb29 = series(
			"feb29@example.com",
			"DTSTART:20240105T090000Z\nDTEND:20240105T100000Z\nRRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29",
		);
		const leap = parseCalendarData(feb29, "2028-01-01", "2028-12-31");
		expect(leap.length).toBeGreaterThan(0);
		expect(leap.every((item) => item.start.startsWith("2028-02-29"))).toBe(true);
	});

	it("refuses FREQ=SECONDLY and FREQ=MINUTELY", () => {
		for (const freq of ["SECONDLY", "MINUTELY"]) {
			const source = series(
				`${freq}@example.com`,
				`DTSTART:20260105T090000Z\nDTEND:20260105T100000Z\nRRULE:FREQ=${freq};COUNT=100000`,
			);
			const result = parseCalendarData(source, "2026-01-01", "2026-01-31");
			expect(result.map((item) => item.start)).toEqual(["2026-01-05T09:00"]);
		}
	});

	it("refuses an INTERVAL of 0, which ical.js would otherwise treat as 1", () => {
		const source = series(
			"interval@example.com",
			"DTSTART:20260105T090000Z\nDTEND:20260105T100000Z\nRRULE:FREQ=DAILY;INTERVAL=0",
		);
		expect(parseCalendarData(source, "2026-01-01", "2026-01-31").map((item) => item.start)).toEqual([
			"2026-01-05T09:00",
		]);
	});

	it("never expands a value outside its RFC 5545 range", () => {
		// ical.js refuses the whole file at parse time for most of these; the point
		// is that nothing hangs and nothing expands.
		for (const rule of [
			"FREQ=YEARLY;BYYEARDAY=400",
			"FREQ=YEARLY;BYWEEKNO=60",
			"FREQ=MONTHLY;BYDAY=MO;BYSETPOS=400",
			"FREQ=MONTHLY;BYMONTHDAY=32",
		]) {
			const source = series("bad@example.com", `DTSTART:20260105T090000Z\nDTEND:20260105T100000Z\nRRULE:${rule}`);
			expect([rule, parseCalendarData(source, "2026-01-01", "2026-01-31").length]).toEqual([rule, 0]);
		}
	});

	it("still expands a normal weekly rule with an EXDATE and a RECURRENCE-ID", () => {
		const standups = parseCalendarData(FILE, "2026-01-01", "2026-02-28").filter(
			(item) => item.uid === "standup@example.com",
		);
		expect(standups.map((item) => item.start)).toEqual([
			"2026-01-05T08:00",
			"2026-01-12T13:00",
			"2026-01-26T08:00",
			"2026-02-02T08:00",
			"2026-02-09T08:00",
		]);
	});

	it("still reaches this month for a daily series that started 20 years ago", () => {
		const source = series(
			"old@example.com",
			"DTSTART:20060105T090000Z\nDTEND:20060105T100000Z\nRRULE:FREQ=DAILY",
		);
		const today = new Date();
		const from = `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, "0")}-01`;
		const to = `${today.getUTCFullYear()}-${String(today.getUTCMonth() + 1).padStart(2, "0")}-28`;
		const result = parseCalendarData(source, from, to);
		expect(result.length).toBe(28);
		expect(result[0].start.startsWith(from)).toBe(true);
	});
});

describe("X-LAM-ICON", () => {
	const withIcon = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Lam test//EN
BEGIN:VEVENT
UID:cake@example.com
SUMMARY:Bake a cake
DTSTART;VALUE=DATE:20260108
DTEND;VALUE=DATE:20260109
X-LAM-ICON:🎂
END:VEVENT
BEGIN:VEVENT
UID:plain@example.com
SUMMARY:Nothing special
DTSTART;VALUE=DATE:20260108
DTEND;VALUE=DATE:20260109
X-LAM-ICON:cake
END:VEVENT
END:VCALENDAR`;

	it("is read as the occurrence's emoji, and a value that is not one is ignored", () => {
		const occurrences = parseCalendarData(withIcon, "2026-01-01", "2026-01-31");
		expect(occurrences.find((item) => item.uid === "cake@example.com")?.icon).toBe("🎂");
		expect(occurrences.find((item) => item.uid === "plain@example.com")?.icon).toBeUndefined();
	});
});

describe("an emoji on a series", () => {
	const series = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Lam test//EN
BEGIN:VEVENT
UID:weekly@example.com
SUMMARY:Standup
DTSTART:20260105T090000Z
DTEND:20260105T100000Z
RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=3
X-LAM-ICON:🎂
END:VEVENT
BEGIN:VEVENT
UID:weekly@example.com
RECURRENCE-ID:20260112T090000Z
SUMMARY:Standup (moved)
DTSTART:20260112T140000Z
DTEND:20260112T150000Z
END:VEVENT
END:VCALENDAR`;

	it("is worn by every occurrence, the one moved by an override too", () => {
		const occurrences = parseCalendarData(series, "2026-01-01", "2026-01-31");
		expect(occurrences.map((item) => item.start)).toEqual([
			"2026-01-05T09:00",
			"2026-01-12T14:00",
			"2026-01-19T09:00",
		]);
		expect(occurrences.every((item) => item.icon === "🎂")).toBe(true);
	});
});
