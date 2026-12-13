import { describe, expect, it } from "vitest";
import {
	createEventRequest,
	deleteEventRequest,
	eventResourceUrl,
	resourceUrl,
	updateEventRequest,
	writeOutcome,
} from "./caldavWrite";
import { parseCalendarData } from "./ics";
import { createEventIcs, parseOwnEvent, updateEventInCalendar, type OwnEventDraft } from "./own";

/*
 * The write half of the CalDAV client. Nothing here touches the network: the
 * requests are values, and what a status MEANS is a pure decision — which is the
 * point of `caldavWrite.ts` having no Obsidian import.
 */

const SERVER = "https://radicale.example.com";
const VAULT = "My Vault";

function draft(overrides: Partial<OwnEventDraft> = {}): OwnEventDraft {
	return {
		uid: "lam-20260105T101530Z-abc123",
		title: "Dentist",
		allDay: false,
		start: "2026-01-05T09:30",
		end: "2026-01-05T10:30",
		location: "Room 1",
		description: "Bring the form",
		notes: [],
		recurring: false,
		...overrides,
	};
}

/** The property map of one VEVENT, keyed by the property line as written. */
function properties(source: string): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	for (const line of source.split(/\r?\n/)) {
		if (line.startsWith(" ") || line.startsWith("\t") || !line.includes(":")) continue;
		const colon = line.indexOf(":");
		(out[line.slice(0, colon)] ??= []).push(line.slice(colon + 1));
	}
	return out;
}

/** A resource written by another app: a time zone, an alarm, an RRULE, X- fields. */
const FETCHED = [
	"BEGIN:VCALENDAR",
	"VERSION:2.0",
	"PRODID:-//DAVx5//EN",
	"BEGIN:VTIMEZONE",
	"TZID:Europe/Berlin",
	"BEGIN:DAYLIGHT",
	"TZOFFSETFROM:+0100",
	"TZOFFSETTO:+0200",
	"DTSTART:19700329T020000",
	"RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
	"END:DAYLIGHT",
	"END:VTIMEZONE",
	"BEGIN:VEVENT",
	"UID:abc@example.com",
	"DTSTAMP:20260101T000000Z",
	"DTSTART;TZID=Europe/Berlin:20260110T090000",
	"DTEND;TZID=Europe/Berlin:20260110T100000",
	"SUMMARY:Old title",
	"LOCATION:Room 1",
	"SEQUENCE:3",
	"CATEGORIES:work,deep",
	"X-OTHER-APP:a value",
	"BEGIN:VALARM",
	"ACTION:DISPLAY",
	"TRIGGER:-PT10M",
	"DESCRIPTION:Heads up",
	"END:VALARM",
	"END:VEVENT",
	"END:VCALENDAR",
].join("\r\n");

describe("request building", () => {
	it("encodes a server-relative path without losing its slashes", () => {
		expect(resourceUrl("https://host/radicale/", "/khoa/personal/one.ics")).toBe(
			"https://host/radicale/khoa/personal/one.ics",
		);
		// A space is escaped; the sub-delimiters a path may carry are left alone,
		// so an href the server sent comes back as itself.
		expect(resourceUrl("https://host", "/khoa/personal/a b@x.ics")).toBe(
			"https://host/khoa/personal/a%20b@x.ics",
		);
		expect(resourceUrl("https://host", "/khoa/personal/a%2Fb.ics")).toBe(
			"https://host/khoa/personal/a%252Fb.ics",
		);
		expect(eventResourceUrl("https://host/radicale", "/khoa/personal/", "abc@example.com")).toBe(
			"https://host/radicale/khoa/personal/abc@example.com.ics",
		);
	});

	it("creates with PUT <collection>/<uid>.ics and If-None-Match: *", () => {
		const request = createEventRequest(SERVER, "/khoa/personal/", "abc@example.com", "BEGIN:VCALENDAR", "khoa", "pw");
		expect(request.method).toBe("PUT");
		expect(request.url).toBe(`${SERVER}/khoa/personal/abc@example.com.ics`);
		expect(request.headers["If-None-Match"]).toBe("*");
		// There is no etag to guard against on a create, and nothing is overwritten.
		expect(request.headers["If-Match"]).toBeUndefined();
		expect(request.headers["Content-Type"]).toBe("text/calendar; charset=utf-8");
		expect(request.body).toBe("BEGIN:VCALENDAR");
		expect(request.headers.Authorization).toMatch(/^Basic /);
	});

	it("updates and deletes the resource's OWN href, guarded by its etag", () => {
		const href = "/khoa/personal/abc@example.com.ics";
		const update = updateEventRequest(SERVER, href, "BEGIN:VCALENDAR", '"etag-1"', "khoa", "pw");
		expect(update.method).toBe("PUT");
		expect(update.url).toBe(`${SERVER}${href}`);
		expect(update.headers["If-Match"]).toBe('"etag-1"');
		expect(update.headers["If-None-Match"]).toBeUndefined();

		const remove = deleteEventRequest(SERVER, href, '"etag-1"', "khoa", "pw");
		expect(remove.method).toBe("DELETE");
		expect(remove.url).toBe(`${SERVER}${href}`);
		expect(remove.headers["If-Match"]).toBe('"etag-1"');
		expect(remove.body).toBeUndefined();

		// A resource fetched without an etag is still guarded, never overwritten blind.
		expect(updateEventRequest(SERVER, href, "", "", "khoa", "pw").headers["If-Match"]).toBe("*");
		expect(deleteEventRequest(SERVER, href, "", "khoa", "pw").headers["If-Match"]).toBe("*");
	});

	it("builds no auth header when no credentials are stored", () => {
		expect(deleteEventRequest(SERVER, "/khoa/x.ics", '"1"', "", "").headers.Authorization).toBeUndefined();
	});
});

describe("writeOutcome", () => {
	it("reads a 2xx as done", () => {
		for (const status of [200, 201, 204]) expect(writeOutcome(status, "Saving the event")).toEqual({ ok: true });
	});

	it("reads 412 as a conflict Lam must not overwrite", () => {
		const outcome = writeOutcome(412, "Saving the event");
		expect(outcome.ok).toBe(false);
		if (outcome.ok) return;
		expect(outcome.kind).toBe("conflict");
		expect(outcome.notice).toBe("Lam: this event changed elsewhere — reloaded.");
	});

	it("reads 401/403 as a calendar the login may not write", () => {
		for (const status of [401, 403]) {
			const outcome = writeOutcome(status, "Saving the event");
			expect(outcome.ok).toBe(false);
			if (outcome.ok) continue;
			expect(outcome.kind).toBe("forbidden");
			expect(outcome.notice).toContain("the login may not write this calendar");
		}
	});

	it("reads anything else as a failure that names the status", () => {
		const outcome = writeOutcome(507, "Saving the event");
		expect(outcome).toEqual({
			ok: false,
			kind: "failed",
			notice: "Lam: saving the event failed with HTTP 507.",
		});
	});
});

describe("editing a fetched resource", () => {
	it("changes only the managed fields, keeping VTIMEZONE, VALARM and unknown properties", () => {
		const edited = updateEventInCalendar(
			FETCHED,
			draft({ uid: "abc@example.com", title: "Dentist (moved)", start: "2026-01-10T11:00", end: "2026-01-10T12:00" }),
			VAULT,
		);
		expect(edited).not.toBeNull();
		const source = edited ?? "";
		const props = properties(source);

		// The managed fields moved…
		expect(props.SUMMARY).toEqual(["Dentist (moved)"]);
		expect(props.LOCATION).toEqual(["Room 1"]);
		// …and everything else survived untouched.
		expect(source).toContain("BEGIN:VTIMEZONE");
		expect(source).toContain("TZID:Europe/Berlin");
		expect(source).toContain("BEGIN:VALARM");
		expect(source).toContain("DESCRIPTION:Heads up");
		expect(props.CATEGORIES).toEqual(["work,deep"]);
		expect(props["X-OTHER-APP"]).toEqual(["a value"]);
		expect(props["PRODID"]).toEqual(["-//DAVx5//EN"]);

		// The revision moves, so another app sees a new version.
		expect(props.SEQUENCE).toEqual(["4"]);
		expect(props.DTSTAMP).toBeDefined();
		expect(props["LAST-MODIFIED"]).toBeDefined();

		// The edited event reads back as the form's own draft shape.
		expect(parseOwnEvent(source)).toMatchObject({
			uid: "abc@example.com",
			title: "Dentist (moved)",
			start: "2026-01-10T11:00",
			end: "2026-01-10T12:00",
		});
	});

	it("reads a series back as its master, even when an override comes first", () => {
		const series = [
			"BEGIN:VCALENDAR",
			"VERSION:2.0",
			"PRODID:-//DAVx5//EN",
			"BEGIN:VEVENT",
			"UID:series@example.com",
			"RECURRENCE-ID:20260111T090000Z",
			"DTSTART:20260111T110000Z",
			"DTEND:20260111T120000Z",
			"SUMMARY:Moved instance",
			"SEQUENCE:1",
			"END:VEVENT",
			"BEGIN:VEVENT",
			"UID:series@example.com",
			"DTSTART:20260104T090000Z",
			"DTEND:20260104T100000Z",
			"RRULE:FREQ=WEEKLY;COUNT=4",
			"SUMMARY:Standup",
			"SEQUENCE:1",
			"END:VEVENT",
			"END:VCALENDAR",
		].join("\r\n");

		const edited = updateEventInCalendar(series, draft({ uid: "series@example.com", title: "Daily standup" }), VAULT);
		expect(edited).not.toBeNull();
		const source = edited ?? "";
		// The RRULE is kept as it is; the override's own title is untouched.
		expect(source).toContain("RRULE:FREQ=WEEKLY;COUNT=4");
		expect(source).toContain("SUMMARY:Moved instance");
		expect(source).toContain("SUMMARY:Daily standup");
		// Both VEVENTs survive, and only the master's SEQUENCE moved.
		expect(source.match(/BEGIN:VEVENT/g)).toHaveLength(2);
		expect(source.match(/SEQUENCE:2/g)).toHaveLength(1);
		expect(source.match(/SEQUENCE:1/g)).toHaveLength(1);

		//…and the form is filled from the master, not from the override above it.
		expect(parseOwnEvent(series)).toMatchObject({
			title: "Standup",
			start: "2026-01-04T09:00",
			end: "2026-01-04T10:00",
			recurring: true,
		});
	});

	it("writes note links as X-LAM-NOTE + ATTACH, like an own event", () => {
		const edited = updateEventInCalendar(FETCHED, draft({ uid: "abc@example.com", notes: ["Notes/One.md"] }), VAULT);
		const props = properties(edited ?? "");
		expect(props["X-LAM-NOTE"]).toEqual(["Notes/One.md"]);
		expect(props.ATTACH).toEqual(["obsidian://open?vault=My%20Vault&file=Notes%2FOne.md"]);
	});

	it("replaces a DURATION with DTEND rather than writing both", () => {
		const withDuration = FETCHED.replace("DTEND;TZID=Europe/Berlin:20260110T100000", "DURATION:PT1H");
		const edited = updateEventInCalendar(withDuration, draft({ uid: "abc@example.com" }), VAULT);
		const props = properties(edited ?? "");
		expect(props.DURATION).toBeUndefined();
		expect(props.DTEND).toEqual(["20260105T103000Z"]);
	});

	it("refuses a body that is not iCalendar", () => {
		expect(updateEventInCalendar("nonsense", draft(), VAULT)).toBeNull();
		expect(updateEventInCalendar("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR", draft(), VAULT)).toBeNull();
	});

	it("creates the same body an own event gets: UTC timed, VALUE=DATE all-day", () => {
		const timed = properties(createEventIcs(draft(), VAULT));
		expect(timed.DTSTART).toEqual(["20260105T093000Z"]);

		const allDay = properties(createEventIcs(draft({ allDay: true, start: "2026-01-08", end: "2026-01-08" }), VAULT));
		expect(allDay["DTSTART;VALUE=DATE"]).toEqual(["20260108"]);
		// Inclusive in Lam, exclusive in the file — the same rule as a vault event.
		expect(allDay["DTEND;VALUE=DATE"]).toEqual(["20260109"]);

		// …and it is what the server's own occurrences come back as.
		const occurrences = parseCalendarData(
			createEventIcs(draft(), VAULT),
			"2026-01-01",
			"2026-01-31",
		);
		expect(occurrences.map((occurrence) => occurrence.title)).toEqual(["Dentist"]);
	});
});
