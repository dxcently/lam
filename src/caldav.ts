/**
 * CalDAV client for Lam — the OPTIONAL second source.
 *
 * This module is only ever reached when the user has added a server in
 * Settings → Sources. With no server configured there is no client, no timer
 * and no request: the vault `.ics` folder stays the default source and Lam is
 * exactly the offline viewer it was.
 *
 * The requests, all through Obsidian's `requestUrl`:
 *
 *  - `PROPFIND Depth: 1` on the principal collection to discover calendars
 *    (displayname, calendar-color, supported components, and the
 *    `current-user-privilege-set` that decides whether Lam may write one);
 *  - `PROPFIND Depth: 0` on one collection to re-read that privilege set on a
 *    refresh;
 *  - `REPORT calendar-query` with a `time-range` filter to pull the objects of
 *    one calendar for the visible window — `calendar-data` AND `getetag`, because
 *    an edit starts from the resource's own text and is guarded by its etag.
 *
 * Writes:
 *
 *  - the optional publish mirror (`publish.ts`) `PUT`s/`DELETE`s `<uid>.ics` in
 *    ONE collection the user picks, and only ever resources it published itself;
 *  - since 0.6.0, a collection whose privilege set grants `write` is editable in
 *    place: `PUT`/`DELETE` of a resource's own href, `If-Match`ed against the etag
 *    the last fetch saw (`caldavWrite.ts` builds those requests and reads their
 *    status). The collection the own calendar is published to stays excluded.
 *
 * Everything goes through Obsidian's `requestUrl`, so the plugin works on
 * mobile (no `fetch`, no Node APIs). The password is passed in by the caller and
 * only ever lives in an Authorization header — never in plugin data.
 *
 * The request bodies and the reply parsing are in `caldavXml.ts`, and the write
 * requests in `caldavWrite.ts`; neither has an Obsidian import, so both are
 * unit-testable outside Obsidian.
 */

import { requestUrl } from "obsidian";
import {
	authHeaders,
	calendarUrl,
	grantsWrite,
	icsDate,
	mergeResources,
	normalizeServerUrl,
	parseCalendarResources,
	parseDiscovery,
	principalPath,
	principalUrl,
	PrincipalAccessError,
	type CalendarResource,
	type DiscoveredCalendar,
} from "./caldavXml";
import type { HttpRequest } from "./caldavWrite";

export type { DiscoveredCalendar, CalendarResource } from "./caldavXml";
export type { HttpRequest } from "./caldavWrite";
export {
	authHeaders,
	base64Utf8,
	calendarUrl,
	hrefToPath,
	icsDate,
	mergeCalendarData,
	normalizeServerUrl,
	parseDiscovery,
	principalPath,
	principalUrl,
	PrincipalAccessError,
	responseBlocks,
	calendarDataBlocks,
} from "./caldavXml";

const DISCOVER_BODY = `<?xml version="1.0" encoding="utf-8" ?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://apple.com/ns/ical/">
  <d:prop>
    <d:displayname/>
    <d:resourcetype/>
    <d:current-user-privilege-set/>
    <c:supported-calendar-component-set/>
    <cs:calendar-color/>
  </d:prop>
</d:propfind>`;

const PRIVILEGE_BODY = `<?xml version="1.0" encoding="utf-8" ?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:current-user-privilege-set/>
  </d:prop>
</d:propfind>`;

/** Absolute URL of one object inside a collection. */
function objectUrl(serverUrl: string, collectionPath: string, name: string): string {
	const collection = calendarUrl(serverUrl, collectionPath).replace(/\/+$/, "");
	return `${collection}/${encodeURIComponent(name)}`;
}

/**
 * Write one event into a collection (`PUT`). Idempotent on purpose: several
 * devices publishing the same state put identical bytes, and a re-put of an
 * unchanged event is harmless. Throws with a readable message on any refusal.
 */
export async function putCalendarObject(
	serverUrl: string,
	username: string,
	password: string,
	collectionPath: string,
	name: string,
	body: string,
): Promise<void> {
	const response = await requestUrl({
		url: objectUrl(serverUrl, collectionPath, name),
		method: "PUT",
		headers: {
			"Content-Type": "text/calendar; charset=utf-8",
			...authHeaders(username, password),
		},
		body,
		throw: false,
	});

	if (response.status === 401 || response.status === 403) {
		throw new Error("CalDAV refused the credentials (HTTP 401/403).");
	}
	if (response.status < 200 || response.status >= 300) {
		throw new Error(`Publishing ${name} failed with HTTP ${response.status}.`);
	}
}

/**
 * Remove one event from a collection (`DELETE`). A `404` counts as done: the
 * resource is already gone, which is exactly the state Lam wanted, and it is what
 * makes several devices publishing the same deletion harmless.
 */
export async function deleteCalendarObject(
	serverUrl: string,
	username: string,
	password: string,
	collectionPath: string,
	name: string,
): Promise<void> {
	const response = await requestUrl({
		url: objectUrl(serverUrl, collectionPath, name),
		method: "DELETE",
		headers: authHeaders(username, password),
		throw: false,
	});

	if (response.status === 404) return;
	if (response.status === 401 || response.status === 403) {
		throw new Error("CalDAV refused the credentials (HTTP 401/403).");
	}
	if (response.status < 200 || response.status >= 300) {
		throw new Error(`Removing ${name} failed with HTTP ${response.status}.`);
	}
}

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

	if (response.status === 401) {
		throw new Error("CalDAV refused the credentials (HTTP 401). Check the username and password.");
	}
	// 403/404 on the principal path is nearly always a path that does not exist:
	// a hand-typed owner whose capitals a phone keyboard changed, or an owner
	// segment that is simply wrong. Name the path that was tried.
	if (response.status === 403 || response.status === 404) {
		throw new PrincipalAccessError(principalPath(serverUrl, username, owner));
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
 * Fetch the objects of one calendar between two instants. Each `calendar-data`
 * block is a full VCALENDAR, so they are merged into a single body for parsing
 * (ical.js resolves each block's TZIDs), AND kept one per resource — href, etag
 * and text — because that trio is exactly what an edit or a delete needs.
 */
export async function fetchCalendarObjects(
	serverUrl: string,
	username: string,
	password: string,
	calendarPath: string,
	start: Date,
	end: Date,
): Promise<{ ics: string; resources: CalendarResource[] }> {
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

	const resources = parseCalendarResources(response.text);
	return { ics: mergeResources(resources), resources };
}

/**
 * Re-read one collection's `DAV:current-user-privilege-set` (`PROPFIND
 * Depth: 0`) and answer whether it grants `write`/`write-content`. Anything the
 * server does not answer with a multistatus body — including a refusal — reads as
 * "not writable", which is the safe direction: Lam then stays a viewer there.
 */
export async function fetchCalendarWritable(
	serverUrl: string,
	username: string,
	password: string,
	calendarPath: string,
): Promise<boolean> {
	const response = await requestUrl({
		url: calendarUrl(serverUrl, calendarPath),
		method: "PROPFIND",
		headers: {
			Depth: "0",
			"Content-Type": "application/xml; charset=utf-8",
			...authHeaders(username, password),
		},
		body: PRIVILEGE_BODY,
		throw: false,
	});

	if (response.status !== 207 && response.status !== 200) return false;
	return grantsWrite(response.text);
}

/**
 * Send one already-built request (see `caldavWrite.ts`) and hand back its status
 * and the etag the server answered with, if any. Never throws on an HTTP status:
 * `writeOutcome` is what decides what a status means.
 */
export async function sendRequest(request: HttpRequest): Promise<{ status: number; etag: string }> {
	const response = await requestUrl({
		url: request.url,
		method: request.method,
		headers: request.headers,
		body: request.body,
		throw: false,
	});
	const headers = response.headers ?? {};
	const etag = headers["etag"] ?? headers["ETag"] ?? "";
	return { status: response.status, etag };
}
