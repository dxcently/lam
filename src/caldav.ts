/**
 * CalDAV client for Lam — the OPTIONAL second source.
 *
 * This module is only ever reached when the user has added a server in
 * Settings → Sources. With no server configured there is no client, no timer
 * and no request: the vault `.ics` folder stays the default source and Lam is
 * exactly the offline viewer it was.
 *
 * Two requests are enough for a read-only viewer:
 *
 *  - `PROPFIND Depth: 1` on the principal collection to discover calendars
 *    (displayname, calendar-color, supported components);
 *  - `REPORT calendar-query` with a `time-range` filter to pull the VEVENTs of
 *    one calendar for the visible window.
 *
 * Everything goes through Obsidian's `requestUrl`, so the plugin works on
 * mobile (no `fetch`, no Node APIs). The password is passed in by the caller and
 * only ever lives in an Authorization header — never in plugin data.
 *
 * The request bodies and the reply parsing are in `caldavXml.ts`, which has no
 * Obsidian import, so both are unit-testable outside Obsidian.
 */

import { requestUrl } from "obsidian";
import {
	authHeaders,
	calendarUrl,
	icsDate,
	mergeCalendarData,
	normalizeServerUrl,
	parseDiscovery,
	principalUrl,
	type DiscoveredCalendar,
} from "./caldavXml";

export type { DiscoveredCalendar } from "./caldavXml";
export {
	authHeaders,
	base64Utf8,
	calendarUrl,
	hrefToPath,
	icsDate,
	mergeCalendarData,
	normalizeServerUrl,
	parseDiscovery,
	principalUrl,
	responseBlocks,
	calendarDataBlocks,
} from "./caldavXml";

const DISCOVER_BODY = `<?xml version="1.0" encoding="utf-8" ?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://apple.com/ns/ical/">
  <d:prop>
    <d:displayname/>
    <d:resourcetype/>
    <c:supported-calendar-component-set/>
    <cs:calendar-color/>
  </d:prop>
</d:propfind>`;

/**
 * Ask the server which calendars live under the principal collection of
 * `owner` (defaulting to `username`). Throws with a readable message on any
 * non-multistatus reply.
 */
export async function discoverCalendars(
	serverUrl: string,
	username: string,
	password: string,
	owner = "",
): Promise<DiscoveredCalendar[]> {
	const principal = principalUrl(serverUrl, username, owner);
	const response = await requestUrl({
		url: principal,
		method: "PROPFIND",
		headers: {
			Depth: "1",
			"Content-Type": "application/xml; charset=utf-8",
			...authHeaders(username, password),
		},
		body: DISCOVER_BODY,
		throw: false,
	});

	if (response.status === 401 || response.status === 403) {
		throw new Error("CalDAV refused the credentials (HTTP 401/403). Check the username and password.");
	}
	if (response.status !== 207 && response.status !== 200) {
		throw new Error(`Calendar discovery failed with HTTP ${response.status}.`);
	}

	return parseDiscovery(response.text, normalizeServerUrl(serverUrl), principal);
}

const reportBody = (start: string, end: string): string => `<?xml version="1.0" encoding="utf-8" ?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:getetag/>
    <c:calendar-data/>
  </d:prop>
  <c:filter>
    <c:comp-filter name="VCALENDAR">
      <c:comp-filter name="VEVENT">
        <c:time-range start="${start}" end="${end}"/>
      </c:comp-filter>
    </c:comp-filter>
  </c:filter>
</c:calendar-query>`;

/**
 * Fetch the VEVENTs of one calendar between two instants, as one iCalendar
 * body: each `calendar-data` block is a full VCALENDAR, so their components are
 * merged into a single wrapper and ical.js resolves each block's TZIDs.
 */
export async function fetchCalendarIcs(
	serverUrl: string,
	username: string,
	password: string,
	calendarPath: string,
	start: Date,
	end: Date,
): Promise<string> {
	const response = await requestUrl({
		url: calendarUrl(serverUrl, calendarPath),
		method: "REPORT",
		headers: {
			Depth: "1",
			"Content-Type": "application/xml; charset=utf-8",
			...authHeaders(username, password),
		},
		body: reportBody(icsDate(start), icsDate(end)),
		throw: false,
	});

	if (response.status === 401 || response.status === 403) {
		throw new Error("CalDAV refused the credentials (HTTP 401/403).");
	}
	if (response.status !== 207 && response.status !== 200) {
		throw new Error(`Calendar fetch failed with HTTP ${response.status}.`);
	}

	return mergeCalendarData(response.text);
}
