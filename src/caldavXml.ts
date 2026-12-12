/**
 * The pure half of Làm's CalDAV support: paths, dates, and reading a
 * `207 Multistatus` reply.
 *
 * Nothing here touches Obsidian or the network — `caldav.ts` is the thin client
 * that puts these functions behind `requestUrl` — so every rule below (how the
 * principal path is built, how a discovery reply is read, how the per-object
 * `calendar-data` blocks are merged into one iCalendar body) is unit-testable
 * under plain Node.
 *
 * The replies are read with a handful of local-name regexes rather than
 * `DOMParser`: a multistatus body is a flat list of `<response>` elements whose
 * text carries the iCalendar payload, so a full XML DOM buys nothing, and the
 * parsing stays available on every platform Obsidian runs on.
 */

export interface DiscoveredCalendar {
	/** Server-relative collection path, e.g. `/khoa/personal/`. */
	path: string;
	name: string;
	color: string;
	/** Reported calendar components (`VEVENT`, `VTODO`, …). */
	components: string[];
}

export function normalizeServerUrl(url: string): string {
	return url.trim().replace(/\/+$/, "");
}

function safeDecode(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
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
 * Principal collection to PROPFIND when discovering calendars.
 *
 * The principal is the OWNER, which need not be the account used to log in: a
 * household Radicale often lets one account read another's collections, so
 * `username: magi` with `owner: khoa` discovers `/khoa/`. An empty owner means
 * "the username". A server URL that already ends in that segment (some
 * deployments hand out `https://host/radicale/user/`) is used as-is rather than
 * doubled up.
 */
export function principalUrl(serverUrl: string, username: string, owner = ""): string {
	const base = normalizeServerUrl(serverUrl);
	const principal = (owner.trim() !== "" ? owner : username).trim().replace(/^\/+|\/+$/g, "");
	if (principal === "") return `${base}/`;
	const lastSegment = base.split("/").pop();
	if (lastSegment !== undefined && safeDecode(lastSegment) === principal) return `${base}/`;
	return `${base}/${encodeURIComponent(principal)}/`;
}

/**
 * A server href as a path relative to the server base URL, so that
 * `calendarUrl()` can rebuild it later.
 */
export function hrefToPath(href: string, serverUrl: string): string {
	const base = new URL(`${normalizeServerUrl(serverUrl)}/`, "http://localhost/");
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

/* ------------------------------------------------------------------ */
/* Reading a multistatus reply                                         */
/* ------------------------------------------------------------------ */

function codePoint(value: number, fallback: string): string {
	try {
		return Number.isFinite(value) ? String.fromCodePoint(value) : fallback;
	} catch {
		return fallback;
	}
}

/** XML text as its value: CDATA unwrapped, entities decoded. */
export function unescapeXml(text: string): string {
	return text
		.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&#x([0-9a-fA-F]+);/g, (whole, hex: string) => codePoint(parseInt(hex, 16), whole))
		.replace(/&#(\d+);/g, (whole, dec: string) => codePoint(Number(dec), whole))
		.replace(/&amp;/g, "&");
}

/** Every `<prefix:response>` block in the body, inner XML included. */
export function responseBlocks(xml: string): string[] {
	const out: string[] = [];
	const re = new RegExp(
		`<(?:[\\w.-]+:)?response(?=[\\s/>])[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?response\\s*>`,
		"gi",
	);
	let match: RegExpExecArray | null;
	while ((match = re.exec(xml)) !== null) out.push(match[1]);
	return out;
}

/** The text of the first `localName` element inside `block`, unescaped. */
function textOf(block: string, localName: string): string {
	const re = new RegExp(
		`<(?:[\\w.-]+:)?${localName}(?=[\\s/>])[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?${localName}\\s*>`,
		"i",
	);
	const match = re.exec(block);
	return match ? unescapeXml(match[1]).trim() : "";
}

/** True when the block carries a `<…calendar>` element (not `calendar-data`). */
function isCalendarResource(block: string): boolean {
	return /<(?:[\w.-]+:)?calendar(?=[\s/>])[^>]*>/.test(block);
}

/** Every `name="…"` attribute on a `<…comp …>` element. */
function componentsOf(block: string): string[] {
	const out: string[] = [];
	const re = new RegExp(`<(?:[\\w.-]+:)?comp(?=[\\s/>])[^>]*\\bname\\s*=\\s*"([^"]*)"`, "gi");
	let match: RegExpExecArray | null;
	while ((match = re.exec(block)) !== null) {
		const name = match[1].trim().toUpperCase();
		if (name !== "") out.push(name);
	}
	return out;
}

/** Every `<…calendar-data>` block in the body, unescaped. */
export function calendarDataBlocks(xml: string): string[] {
	const out: string[] = [];
	const re = new RegExp(
		`<(?:[\\w.-]+:)?calendar-data(?=[\\s/>])[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?calendar-data\\s*>`,
		"gi",
	);
	let match: RegExpExecArray | null;
	while ((match = re.exec(xml)) !== null) {
		const text = unescapeXml(match[1]).trim();
		if (text !== "") out.push(text);
	}
	return out;
}

/**
 * The calendars a discovery (`PROPFIND Depth: 1`) reply lists: every
 * `<response>` whose resourcetype is a calendar, skipping the principal
 * collection itself and any collection that publishes only non-event
 * components. Sorted by display name.
 */
export function parseDiscovery(xml: string, serverUrl: string, principal: string): DiscoveredCalendar[] {
	const selfPath = safeDecode(new URL(principal, "http://localhost/").pathname).replace(/\/+$/, "");
	const found: DiscoveredCalendar[] = [];

	for (const block of responseBlocks(xml)) {
		const href = textOf(block, "href");
		if (href === "") continue;
		if (!isCalendarResource(block)) continue;

		const path = hrefToPath(href, serverUrl);
		if (path.replace(/\/+$/, "") === selfPath) continue;

		const components = componentsOf(block);
		// A calendar publishing only VTODOs has no events to show.
		if (components.length > 0 && !components.includes("VEVENT")) continue;

		const color = textOf(block, "calendar-color");
		const name = textOf(block, "displayname") || safeDecode(path.replace(/\/+$/, "").split("/").pop() ?? path);
		found.push({ path: path.endsWith("/") ? path : `${path}/`, name, color, components });
	}

	found.sort((a, b) => a.name.localeCompare(b.name));
	return found;
}

/**
 * Merge every `calendar-data` block of a `calendar-query` reply into one
 * `VCALENDAR` body. Empty string when the reply holds no event data (a calendar
 * with nothing in the window answers exactly like that).
 *
 * Each block keeps its own `VTIMEZONE`s, so ical.js resolves every object's
 * TZIDs; only the wrapper's VERSION/PRODID are dropped from each.
 */
export function mergeCalendarData(xml: string): string {
	const bodies = calendarDataBlocks(xml);
	if (bodies.length === 0) return "";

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
	if (inner.length === 0) return "";

	return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Lam//Calendar//EN", ...inner, "END:VCALENDAR"].join(
		"\r\n",
	);
}
