import { describe, expect, it } from "vitest";
import {
	calendarUrl,
	grantsWrite,
	hrefToPath,
	icsDate,
	mergeCalendarData,
	normalizeServerUrl,
	parseCalendarResources,
	parseDiscovery,
	principalPath,
	principalUrl,
	PrincipalAccessError,
} from "./caldavXml";
import { parseCalendarData } from "./ics";

/*
 * These are Lam's CalDAV parsing tests, restored from 0.2.0 and adapted: they
 * exercise the half of the client that has no Obsidian import (`caldavXml.ts`),
 * so they run under plain Node. `caldav.ts` only wraps these in `requestUrl`.
 */

/** A Radicale-shaped `PROPFIND Depth: 1` reply: the principal itself, an event
 * calendar, a VTODO-only calendar, and a collection that is not a calendar. */
const DISCOVERY = `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://apple.com/ns/ical/">
  <d:response>
    <d:href>/radicale/khoa/</d:href>
    <d:propstat>
      <d:prop>
        <d:displayname>khoa</d:displayname>
        <d:resourcetype><d:collection/></d:resourcetype>
      </d:prop>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/radicale/khoa/personal/</d:href>
    <d:propstat>
      <d:prop>
        <d:displayname>Personal</d:displayname>
        <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
        <c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>
        <cs:calendar-color>#4f7cff</cs:calendar-color>
        <d:current-user-privilege-set>
          <d:privilege><d:read/></d:privilege>
          <d:privilege><d:write/></d:privilege>
        </d:current-user-privilege-set>
      </d:prop>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/radicale/khoa/chores/</d:href>
    <d:propstat>
      <d:prop>
        <d:displayname>Chores</d:displayname>
        <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
        <c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>
      </d:prop>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/radicale/khoa/notes/</d:href>
    <d:propstat>
      <d:prop>
        <d:displayname>Notes</d:displayname>
        <d:resourcetype><d:collection/></d:resourcetype>
      </d:prop>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/radicale/khoa/work/</d:href>
    <d:propstat>
      <d:prop>
        <d:displayname>Work</d:displayname>
        <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
        <c:supported-calendar-component-set><c:comp name="VEVENT"/><c:comp name="VTODO"/></c:supported-calendar-component-set>
        <cs:calendar-color>#e0533d</cs:calendar-color>
      </d:prop>
    </d:propstat>
  </d:response>
</d:multistatus>`;

const VEVENT = (uid: string, summary: string, start: string, end: string): string =>
	[
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//Radicale//NONSGML Radicale Server//EN",
		"BEGIN:VEVENT",
		`UID:${uid}`,
		"DTSTAMP:20260101T000000Z",
		`DTSTART:${start}`,
		`DTEND:${end}`,
		`SUMMARY:${summary}`,
		"END:VEVENT",
		"END:VCALENDAR",
	].join("\r\n");

/** A `calendar-query` reply: two objects, each block escaped as XML text. */
const REPORT = `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/radicale/khoa/personal/one.ics</d:href>
    <d:propstat>
      <d:prop>
        <d:getetag>"1"</d:getetag>
        <c:calendar-data>${escapeXml(VEVENT("one@example.com", "Dentist", "20260110T090000Z", "20260110T100000Z"))}</c:calendar-data>
      </d:prop>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/radicale/khoa/personal/two.ics</d:href>
    <d:propstat>
      <d:prop>
        <d:getetag>"2"</d:getetag>
        <c:calendar-data><![CDATA[${VEVENT("two@example.com", "Standup", "20260111T090000Z", "20260111T091500Z")}]]></c:calendar-data>
      </d:prop>
    </d:propstat>
  </d:response>
</d:multistatus>`;

function escapeXml(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

describe("principalUrl", () => {
	it("appends the username when no owner is given", () => {
		expect(principalUrl("https://radicale.example.com", "magi")).toBe("https://radicale.example.com/magi/");
		expect(principalUrl("https://host/radicale/", "magi", "")).toBe("https://host/radicale/magi/");
	});

	it("uses the owner instead of the account that logs in", () => {
		// Logging in as `magi` to read `khoa`'s calendars.
		expect(principalUrl("https://host/radicale/", "magi", "khoa")).toBe("https://host/radicale/khoa/");
	});

	it("ignores surrounding whitespace and slashes on the owner", () => {
		expect(principalUrl("https://host/", "magi", "  /khoa/ ")).toBe("https://host/khoa/");
	});

	it("does not double up a base URL that already ends in the principal", () => {
		expect(principalUrl("https://host/radicale/khoa/", "magi", "khoa")).toBe("https://host/radicale/khoa/");
		expect(principalUrl("https://host/radicale/khoa", "khoa")).toBe("https://host/radicale/khoa/");
	});

	it("encodes a principal that needs it, and handles an empty account", () => {
		expect(principalUrl("https://host", "a b")).toBe("https://host/a%20b/");
		expect(principalUrl("https://host", "", "")).toBe("https://host/");
	});
});

describe("URLs and dates", () => {
	it("trims trailing slashes off the server URL", () => {
		expect(normalizeServerUrl("  https://host/radicale//  ")).toBe("https://host/radicale");
		expect(normalizeServerUrl("")).toBe("");
	});

	it("reduces a pasted web-calendar address to the server root", () => {
		// What the browser's address bar shows when a calendar web UI lives one
		// segment below the DAV root — pasting it must not push every path deeper.
		expect(normalizeServerUrl("https://host/radicale/.web")).toBe("https://host/radicale");
		expect(normalizeServerUrl(" https://host/radicale/.web/ ")).toBe("https://host/radicale");
		expect(normalizeServerUrl("https://host/.web//")).toBe("https://host");
		// Only that exact last segment: a collection named `.webdav` is a real path.
		expect(normalizeServerUrl("https://host/khoa/.webdav")).toBe("https://host/khoa/.webdav");
		// Case is kept everywhere else — CalDAV paths are case-sensitive, and a
		// lowercased owner is a different path.
		expect(normalizeServerUrl("https://Host/Radicale/Khoa/")).toBe("https://Host/Radicale/Khoa");
	});

	it("builds an absolute collection URL from a server-relative path", () => {
		expect(calendarUrl("https://host/radicale/", "/khoa/personal/")).toBe(
			"https://host/radicale/khoa/personal/",
		);
		expect(calendarUrl("https://host/radicale", "khoa/personal/")).toBe("https://host/radicale/khoa/personal/");
	});

	it("strips the base path off a server href", () => {
		expect(hrefToPath("/radicale/khoa/personal/", "https://host/radicale")).toBe("/khoa/personal/");
		expect(hrefToPath("https://host/radicale/khoa/work/", "https://host/radicale")).toBe("/khoa/work/");
		expect(hrefToPath("/khoa/personal/", "https://host")).toBe("/khoa/personal/");
	});

	it("formats a CalDAV time-range bound in UTC", () => {
		expect(icsDate(new Date(Date.UTC(2026, 0, 5, 7, 8, 9)))).toBe("20260105T070809Z");
	});
});

describe("principalPath", () => {
	it("names the path Discovery actually asks for, capitals included", () => {
		expect(principalPath("https://host/radicale", "magi", "Khoa")).toBe("/Khoa/");
		expect(principalPath("https://host/radicale", "magi", "")).toBe("/magi/");
		// A base URL that already ends at the principal is not folded in twice.
		expect(principalPath("https://host/radicale/Khoa", "magi", "Khoa")).toBe("/");
	});

	it("builds the notice a refused or missing owner path gets", () => {
		const error = new PrincipalAccessError("/Khoa/");
		expect(error).toBeInstanceOf(Error);
		expect(error.path).toBe("/Khoa/");
		expect(error.message).toBe("No access to /Khoa/ — check the calendar owner's spelling and capitals.");
	});
});

describe("parseDiscovery", () => {
	it("lists the event calendars, skipping the principal, VTODO-only and plain collections", () => {
		const found = parseDiscovery(DISCOVERY, "https://host/radicale", "https://host/radicale/khoa/");
		expect(found.map((calendar) => calendar.name)).toEqual(["Personal", "Work"]);
		expect(found.map((calendar) => calendar.path)).toEqual(["/khoa/personal/", "/khoa/work/"]);
		expect(found[0].color).toBe("#4f7cff");
		expect(found[0].components).toEqual(["VEVENT"]);
		expect(found[1].components).toEqual(["VEVENT", "VTODO"]);
	});

	it("marks a calendar writable only when its privilege set grants write", () => {
		const found = parseDiscovery(DISCOVERY, "https://host/radicale", "https://host/radicale/khoa/");
		// Personal grants <write/>; Chores and Work report no privilege set at all,
		// which is read-only — missing information is never permission.
		expect(found.map((calendar) => [calendar.name, calendar.writable])).toEqual([
			["Personal", true],
			["Work", false],
		]);

		const granted = (privilege: string): string => `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/khoa/shared/</d:href>
    <d:propstat>
      <d:prop>
        <d:displayname>Shared</d:displayname>
        <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
        <d:current-user-privilege-set>${privilege}</d:current-user-privilege-set>
      </d:prop>
    </d:propstat>
  </d:response>
</d:multistatus>`;

		expect(parseDiscovery(granted("<d:privilege><d:write/></d:privilege>"), "https://host", "https://host/khoa/")[0].writable).toBe(true);
		expect(
			parseDiscovery(granted("<d:privilege><d:write-content/></d:privilege>"), "https://host", "https://host/khoa/")[0]
				.writable,
		).toBe(true);
		expect(
			parseDiscovery(granted("<d:privilege><d:read/></d:privilege>"), "https://host", "https://host/khoa/")[0].writable,
		).toBe(false);
		// `write-properties` is not `write`: it must not open the calendar to events.
		expect(grantsWrite("<d:privilege><d:write-properties/></d:privilege>")).toBe(false);
		expect(grantsWrite("")).toBe(false);
	});

	it("returns nothing for a reply with no calendars", () => {
		expect(parseDiscovery("<d:multistatus xmlns:d=\"DAV:\"/>", "https://host", "https://host/khoa/")).toEqual([]);
	});
});

describe("parseCalendarResources", () => {
	it("keeps each resource's href, etag and own body for an edit", () => {
		const resources = parseCalendarResources(REPORT);
		expect(resources.map((resource) => resource.href)).toEqual([
			"/radicale/khoa/personal/one.ics",
			"/radicale/khoa/personal/two.ics",
		]);
		expect(resources.map((resource) => resource.etag)).toEqual(['"1"', '"2"']);
		// The body is the resource's own text, not the merged wrapper.
		expect(resources[0].data.startsWith("BEGIN:VCALENDAR")).toBe(true);
		expect(resources[0].data).toContain("UID:one@example.com");
		expect(resources[0].data).not.toContain("UID:two@example.com");
	});

	it("skips a response with no calendar object in it", () => {
		const empty = `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/x/</d:href></d:response></d:multistatus>`;
		expect(parseCalendarResources(empty)).toEqual([]);
	});
});

describe("mergeCalendarData", () => {
	it("merges the per-object calendar-data blocks into one parseable body", () => {
		const merged = mergeCalendarData(REPORT);
		expect(merged.startsWith("BEGIN:VCALENDAR")).toBe(true);
		expect(merged.endsWith("END:VCALENDAR")).toBe(true);
		expect(merged).toContain("UID:one@example.com");
		expect(merged).toContain("UID:two@example.com");
		// Only the wrapper's own VERSION/PRODID survive.
		expect(merged.match(/PRODID/g)).toHaveLength(1);
		expect(merged.match(/VERSION/g)).toHaveLength(1);
	});

	it("produces the same occurrences as a vault .ics file would", () => {
		const merged = mergeCalendarData(REPORT);
		const occurrences = parseCalendarData(merged, "2026-01-01", "2026-01-31");
		expect(occurrences.map((occurrence) => occurrence.title)).toEqual(["Dentist", "Standup"]);
		expect(occurrences[0].start).toBe("2026-01-10T09:00");
		expect(occurrences[0].uid).toBe("one@example.com");
	});

	it("returns nothing for a reply with no event in the window", () => {
		const empty = `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/x/</d:href></d:response></d:multistatus>`;
		expect(mergeCalendarData(empty)).toBe("");
	});
});
