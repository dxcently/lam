/** Parsing the WebDAV XML a CalDAV server answers with. */

export interface DiscoveredCalendar {
	/** Server-relative collection path, e.g. `/khoa/personal/`. */
	path: string;
	name: string;
	color: string;
	/** Reported calendar components (`VEVENT`, `VTODO`, …). */
	components: string[];
	writable: boolean;
}

/** One calendar object (one `.ics` resource) as a `calendar-query` reply gives it. */
export interface CalendarResource {
	/** Server-relative path of the resource, e.g. `/khoa/personal/abc.ics`. */
	href: string;
	/** The resource's `getetag`, or "" when the server sent none. */
	etag: string;
	/** The resource's own iCalendar text, verbatim — the body an edit starts from. */
	data: string;
}

export function normalizeServerUrl(url: string): string {
	return url
		.trim()
		.replace(/\/+$/, "")
		.replace(/\/\.web$/i, "")
		.replace(/\/+$/, "");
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

export function principalUrl(serverUrl: string, username: string, owner = ""): string {
	const base = normalizeServerUrl(serverUrl);
	const principal = (owner.trim() !== "" ? owner : username).trim().replace(/^\/+|\/+$/g, "");
	if (principal === "") return `${base}/`;
	const lastSegment = base.split("/").pop();
	if (lastSegment !== undefined && safeDecode(lastSegment) === principal) return `${base}/`;
	return `${base}/${encodeURIComponent(principal)}/`;
}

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

export function principalPath(serverUrl: string, username: string, owner: string): string {
	return hrefToPath(principalUrl(serverUrl, username, owner), serverUrl);
}

export class PrincipalAccessError extends Error {
	constructor(readonly path: string) {
		super(`No access to ${path} — check the calendar owner's spelling and capitals.`);
		this.name = "PrincipalAccessError";
	}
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

export function grantsWrite(xml: string): boolean {
	return /<(?:[\w.-]+:)?(?:write|write-content)(?=[\s/>])/i.test(xml);
}

export function parseCalendarResources(xml: string): CalendarResource[] {
	const out: CalendarResource[] = [];
	for (const block of responseBlocks(xml)) {
		const href = textOf(block, "href");
		const data = textOf(block, "calendar-data");
		if (href === "" || data === "") continue;
		out.push({ href, etag: textOf(block, "getetag"), data });
	}
	return out;
}

/** Every resource of a reply merged into one `VCALENDAR` body, for parsing. */
export function mergeResources(resources: readonly CalendarResource[]): string {
	const inner: string[] = [];
	for (const resource of resources) {
		const body = resource.data;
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
		found.push({
			path: path.endsWith("/") ? path : `${path}/`,
			name,
			color,
			components,
			writable: grantsWrite(block),
		});
	}

	found.sort((a, b) => a.name.localeCompare(b.name));
	return found;
}

export function mergeCalendarData(xml: string): string {
	return mergeResources(parseCalendarResources(xml));
}
