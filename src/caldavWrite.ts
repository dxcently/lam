/**
 * The write half of Lam's CalDAV support: the three requests it sends, and what
 * an HTTP status means — both as pure data, so they are testable without a
 * network.
 *
 * Writing to a server was introduced in 0.6.0 and is the ONE thing Lam does to a
 * collection it did not mint itself (the optional publish mirror in `publish.ts`
 * is the other, and it only ever touches resources it published). It is enabled
 * per calendar: a collection is written to only when its
 * `DAV:current-user-privilege-set` granted `write`/`write-content` at the last
 * Discover or refresh, and the collection the own calendar is mirrored to is
 * excluded — that one is Lam's own mirror, not a source to edit in place.
 *
 * Three rules the requests encode:
 *
 *  - **Create** is a `PUT` of `<collection>/<uid>.ics` guarded by
 *    `If-None-Match: *`, so it can never overwrite an object that appeared in the
 *    meantime;
 *  - **Edit** starts from the resource's own body as fetched — `VTIMEZONE`,
 *    `VALARM`, `RRULE` and unknown properties included (see
 *    `own.ts`'s `updateEventInCalendar`) — and `PUT`s it back to the resource's
 *    OWN href guarded by `If-Match: <etag>`;
 *  - **Delete** is a `DELETE` of the same href, guarded the same way.
 *
 * A `412 Precondition Failed` therefore means "someone else changed this event
 * between the fetch and the write": Lam does not overwrite it. `writeOutcome`
 * turns each status into the one sentence the user gets, and `main.ts` acts on
 * the kind — refetch and reopen, or mark the calendar read-only.
 *
 * Nothing here imports Obsidian; `caldav.ts` puts these behind `requestUrl`.
 */

import { authHeaders, calendarUrl } from "./caldavXml";

/** One HTTP request, in the shape `requestUrl` takes. */
export interface HttpRequest {
	url: string;
	method: string;
	headers: Record<string, string>;
	body?: string;
}

/** Why a write did not land, as far as Lam behaves differently. */
export type WriteFailure = "conflict" | "forbidden" | "failed";

/** The verdict on one write's HTTP status. */
export type WriteOutcome = { ok: true } | { ok: false; kind: WriteFailure; notice: string };

/**
 * One path segment, encoded but still recognisable: the sub-delimiters a URL path
 * may carry (`@ : $ & + , ; =`) are put back after `encodeURIComponent`, because
 * a UID is usually an email address and a href the server sent should come back
 * as the same href rather than as a fully escaped twin.
 */
function encodeSegment(segment: string): string {
	return encodeURIComponent(segment).replace(/%40|%3A|%24|%26|%2B|%2C|%3B|%3D/gi, (escape) =>
		decodeURIComponent(escape),
	);
}

/**
 * An absolute URL for a server-relative path (one starting `/`, as
 * `hrefToPath` returns), with each segment encoded. `hrefToPath` decodes what it
 * is given, so encoding here is what makes a name with a space work again.
 */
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

/**
 * `PUT <collection>/<uid>.ics` with a fresh `UID`, refused when anything already
 * exists at that name (`If-None-Match: *`).
 */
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

/**
 * `PUT` a changed body to the resource's OWN href, refused when the resource
 * moved on since it was fetched (`If-Match: <etag>`). With no etag the guard
 * degrades to `*` — "only if it is still there" — never to an unconditional
 * overwrite.
 */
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

/**
 * What one write's status means. `what` names the operation for the sentence, so
 * the same rules serve a save, a delete and a rename follow-up.
 *
 *  - `2xx` — done;
 *  - `412` — **conflict**: the event changed elsewhere. Lam reloads and reopens
 *    the fresh version instead of overwriting it;
 *  - `401`/`403` — **forbidden**: the login may not write this calendar, which
 *    stays read-only until the next Discover;
 *  - anything else — **failed**, reported with its status and otherwise ignored:
 *    nothing local changes.
 */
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
