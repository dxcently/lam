/** The three CalDAV write requests, and what an HTTP status means for a write. */

import { authHeaders, calendarUrl, hrefToPath } from "./caldavXml";

/** One HTTP request, in the shape `requestUrl` takes. */
export interface HttpRequest {
	url: string;
	method: string;
	headers: Record<string, string>;
	body?: string;
}

/** Why a write did not land, as far as Lam behaves differently. */
type WriteFailure = "conflict" | "forbidden" | "failed";

/** The verdict on one write's HTTP status. */
type WriteOutcome = { ok: true } | { ok: false; kind: WriteFailure; notice: string };

// `@ : $ & + , ; =` are put back after encoding: a UID is often an email, and a
// server's href must come back as the same href.
function encodeSegment(segment: string): string {
	return encodeURIComponent(segment).replace(/%40|%3A|%24|%26|%2B|%2C|%3B|%3D/gi, (escape) =>
		decodeURIComponent(escape),
	);
}

/** The href to store for a fetched resource: a decoded path under the server base,
 *  whatever form the REPORT's `<href>` came back in — `resourceUrl` rebuilds it. */
export function storedHref(href: string, serverUrl: string): string {
	return hrefToPath(href, serverUrl);
}

export function resourceUrl(serverUrl: string, href: string): string {
	const path = href.startsWith("/") ? href : `/${href}`;
	const encoded = path.split("/").map(encodeSegment).join("/");
	return calendarUrl(serverUrl, encoded);
}

/** The URL of `<collection>/<uid>.ics` — where a NEW event is written. */
export function eventResourceUrl(serverUrl: string, collectionPath: string, uid: string): string {
	const collection = calendarUrl(serverUrl, collectionPath).replace(/\/+$/, "");
	return `${collection}/${encodeSegment(uid)}.ics`;
}

const CALENDAR_TYPE = "text/calendar; charset=utf-8";

export function createEventRequest(
	serverUrl: string,
	collectionPath: string,
	uid: string,
	body: string,
	username: string,
	password: string,
): HttpRequest {
	return {
		url: eventResourceUrl(serverUrl, collectionPath, uid),
		method: "PUT",
		headers: {
			"Content-Type": CALENDAR_TYPE,
			"If-None-Match": "*",
			...authHeaders(username, password),
		},
		body,
	};
}

export function updateEventRequest(
	serverUrl: string,
	href: string,
	body: string,
	etag: string,
	username: string,
	password: string,
): HttpRequest {
	return {
		url: resourceUrl(serverUrl, href),
		method: "PUT",
		headers: {
			"Content-Type": CALENDAR_TYPE,
			"If-Match": etag === "" ? "*" : etag,
			...authHeaders(username, password),
		},
		body,
	};
}

/** `DELETE` a resource by its own href, guarded by the etag Lam last saw. */
export function deleteEventRequest(
	serverUrl: string,
	href: string,
	etag: string,
	username: string,
	password: string,
): HttpRequest {
	return {
		url: resourceUrl(serverUrl, href),
		method: "DELETE",
		headers: {
			"If-Match": etag === "" ? "*" : etag,
			...authHeaders(username, password),
		},
	};
}

// 412 is a conflict (reload, never overwrite) and 401/403 a refusal (read-only until
// the next Discover); everything else only reports.
export function writeOutcome(status: number, what: string): WriteOutcome {
	if (status >= 200 && status < 300) return { ok: true };
	if (status === 412) {
		return {
			ok: false,
			kind: "conflict",
			notice: "Lam: this event changed elsewhere — reloaded.",
		};
	}
	if (status === 401 || status === 403) {
		return {
			ok: false,
			kind: "forbidden",
			notice: `Lam: ${what.toLowerCase()} failed — the login may not write this calendar (HTTP ${status}).`,
		};
	}
	return { ok: false, kind: "failed", notice: `Lam: ${what.toLowerCase()} failed with HTTP ${status}.` };
}
