/**
 * CalDAV (Radicale) access for Làm.
 *
 * Two requests are enough for a read-only viewer:
 *
 *  - `PROPFIND Depth: 1` on the principal collection to discover calendars
 *    (displayname, calendar-color, supported components);
 *  - `REPORT calendar-query` with a `time-range` filter to pull the VEVENTs of
 *    one calendar for the visible window.
 *
 * Everything goes through Obsidian's `requestUrl`, so the plugin works on
 * mobile (no `fetch`, no Node APIs). The password is passed in by the caller
 * and only ever lives in an Authorization header — never in plugin data.
 */

import { requestUrl } from "obsidian";

export interface DiscoveredCalendar {
	/** Server-relative collection path, e.g. `/khoa/personal/`. */
	path: string;
	name: string;
	color: string;
	/** Reported calendar components (`VEVENT`, `VTODO`, …). */
	components: string[];
}

export function normalizeServerUrl(url: string): string {
	const trimmed = url.trim().replace(/\/+$/, "");
	if (trimmed === "") return "";
	return trimmed;
}

/** Base64 of a UTF-8 string, for the Basic auth header. */
export function base64Utf8(value: string): string {
	const bytes = new TextEncoder().encode(value);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

export function authHeaders(username: string, password: string): Record<string, string> {
	if (username === "" && password === "") return {};
	return { Authorization: `Basic ${base64Utf8(`${username}:${password}`)}` };
}

/** Absolute URL of a calendar collection. */
export function calendarUrl(serverUrl: string, path: string): string {
	const base = normalizeServerUrl(serverUrl);
	const suffix = path.startsWith("/") ? path : `/${path}`;
	return `${base}${suffix}`;
}

/**
 * Principal collection to PROPFIND when discovering calendars. A server URL
 * that already ends in the username (some Radicale deployments hand out
 * `https://host/radicale/user/`) is used as-is rather than doubled up.
 */
export function principalUrl(serverUrl: string, username: string): string {
	const base = normalizeServerUrl(serverUrl);
	const user = username.trim().replace(/^\/+|\/+$/g, "");
	if (user === "") return `${base}/`;
	const lastSegment = base.split("/").pop();
	if (lastSegment !== undefined && decodeURIComponent(lastSegment) === user) return `${base}/`;
	return `${base}/${encodeURIComponent(user)}/`;
}

/**
 * A server href as a path relative to the server base URL, so that
 * `calendarUrl()` can rebuild it later.
 */
export function hrefToPath(href: string, serverUrl: string): string {
	const base = new URL(normalizeServerUrl(serverUrl) + "/", "http://localhost/");
	let path: string;
	try {
		path = decodeURIComponent(new URL(href, base).pathname);
	} catch {
		path = href;
	}
	const basePath = decodeURIComponent(base.pathname).replace(/\/+$/, "");
	if (basePath !== "" && basePath !== "/" && path.startsWith(`${basePath}/`)) {
		path = path.slice(basePath.length);
	}
	if (!path.startsWith("/")) path = `/${path}`;
	return path;
}

/** `YYYYMMDDTHHMMSSZ` as CalDAV's `time-range` wants it. */
export function icsDate(d: Date): string {
	const p = (n: number): string => (n < 10 ? `0${n}` : String(n));
	return (
		`${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
		`T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`
	);
}

function parseXml(text: string): Document | null {
	try {
		const doc = new DOMParser().parseFromString(text, "application/xml");
		if (!doc || doc.getElementsByTagName("parsererror").length > 0) return null;
		return doc;
	} catch {
		return null;
	}
}

/** All descendants with a given local name, regardless of namespace prefix. */
function byLocalName(root: Document | Element, name: string): Element[] {
	const all = root.getElementsByTagName("*");
	const out: Element[] = [];
	for (let i = 0; i < all.length; i++) {
		if (all[i].localName === name || all[i].nodeName === name) out.push(all[i]);
	}
	return out;
}

function firstByLocalName(root: Document | Element, name: string): Element | null {
	const found = byLocalName(root, name);
	return found.length > 0 ? found[0] : null;
}

function propText(response: Element, localName: string): string {
	const prop = firstByLocalName(response, localName);
	return prop ? (prop.textContent ?? "").trim() : "";
}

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
 * Ask the server which calendars live under the user's principal collection.
 * Throws with a readable message on any non-multistatus reply.
 */
export async function discoverCalendars(
	serverUrl: string,
	username: string,
	password: string,
): Promise<DiscoveredCalendar[]> {
	const url = principalUrl(serverUrl, username);
	const response = await requestUrl({
		url,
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

	const doc = parseXml(response.text);
	if (!doc) throw new Error("Calendar discovery returned unparseable XML.");

	const found: DiscoveredCalendar[] = [];
	const selfPath = new URL(url, "http://localhost/").pathname;

	for (const resp of byLocalName(doc, "response")) {
		const href = propText(resp, "href");
		if (href === "") continue;
		const resourcetype = firstByLocalName(resp, "resourcetype");
		if (!resourcetype) continue;
		const isCalendar = byLocalName(resourcetype, "calendar").length > 0;
		if (!isCalendar) continue;

		const path = hrefToPath(href, serverUrl);
		if (decodeURIComponent(path).replace(/\/+$/, "") === decodeURIComponent(selfPath).replace(/\/+$/, "")) {
			continue;
		}

		const components = byLocalName(resp, "comp")
			.map((el) => (el.getAttribute("name") ?? "").toUpperCase())
			.filter((name) => name !== "");
		// A calendar publishing only VTODOs has no events to show.
		if (components.length > 0 && !components.includes("VEVENT")) continue;

		const color = propText(resp, "calendar-color");
		const name = propText(resp, "displayname") || decodeURIComponent(path.replace(/\/+$/, "").split("/").pop() ?? path);
		found.push({ path: path.endsWith("/") ? path : `${path}/`, name, color, components });
	}

	found.sort((a, b) => a.name.localeCompare(b.name));
	return found;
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
 * Fetch the VEVENTs of one calendar between two instants. The raw iCalendar
 * bodies are concatenated with their VTIMEZONEs — the reply keeps every
 * calendar-data block intact so ical.js can resolve TZIDs per block.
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

	const doc = parseXml(response.text);
	if (!doc) throw new Error("Calendar fetch returned unparseable XML.");

	const bodies: string[] = [];
	for (const data of byLocalName(doc, "calendar-data")) {
		const text = (data.textContent ?? "").trim();
		if (text !== "") bodies.push(text);
	}
	if (bodies.length === 0) return "";

	// Each calendar-data block is a full VCALENDAR; merge their components
	// into one wrapper body so a single parse covers them all.
	const inner: string[] = [];
	for (const body of bodies) {
		const begin = body.indexOf("BEGIN:VCALENDAR");
		const end = body.lastIndexOf("END:VCALENDAR");
		if (begin === -1 || end === -1) continue;
		inner.push(
			body
				.slice(begin + "BEGIN:VCALENDAR".length, end)
				.replace(/^\s*VERSION:[^\r\n]*\r?\n/m, "")
				.replace(/^\s*PRODID:[^\r\n]*\r?\n/m, "")
				.trim(),
		);
	}
	return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Lam//Calendar//EN", ...inner, "END:VCALENDAR"].join(
		"\r\n",
	);
}
