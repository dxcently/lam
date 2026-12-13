/** The CalDAV client: discover collections, fetch objects, read a privilege set. */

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
