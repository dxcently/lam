/** The CalDAV side: fetching a window, remembering resources and privileges. */

import { Notice } from "obsidian";
import {
	fetchCalendarObjects,
	fetchCalendarWritable,
	type CalendarResource,
	type DiscoveredCalendar,
} from "./caldav";
import { addDays, diffDays, pad2 } from "./dates";
import { IcsCalendar } from "./ics";
import { OWN_CALENDAR_NAME, parseOwnEvent } from "./own";
import { OWN_KEY, caldavKeyParts, sameOccurrence, serverSectionTitle } from "./sources";
import { DEFAULT_REFRESH_MINUTES } from "./ui/settings";
import * as publishing from "./publishing";
import * as secrets from "./secrets";
import * as taskSync from "./taskSync";
import type { CalendarChoice } from "./ui/eventForm";
import type { CalDavCacheEntry, CalDavServer } from "./types";
import type LamPlugin from "./main";

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Never request more than a year of one calendar at a time. */
const MAX_FETCH_DAYS = 366;

/** Never re-attempt the same window within this long. */
const RETRY_QUIET_MS = 60_000;

/**
 * One calendar object on a server as the last fetch returned it: the href an
 * edit or delete is sent to, the etag that guards it, the body an edit starts
 * from, and the note links it carries. Keyed by the event's UID.
 */
export interface ServerResource {
	href: string;
	etag: string;
	data: string;
	notes: string[];
}

/**
 * True when the last server round failed — the cache is what is on screen — or
 * when the last publish round did (the mirror will be retried).
 */
export function isOffline(plugin: LamPlugin): boolean {
	return plugin.offline || plugin.publishFailed;
}

/** `last synced HH:MM`, or "" before the first successful fetch or publish. */
export function lastSyncLabel(plugin: LamPlugin): string {
	if (plugin.lastSyncAt === 0) return "";
	const date = new Date(plugin.lastSyncAt);
	return `last synced ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * A view asked for a range. Fetch only when a server calendar's cache does
 * not cover it, and never re-attempt the same window within a minute —
 * otherwise an offline server would be hit once per render.
 */
export function ensureRange(plugin: LamPlugin, range: { from: string; to: string }): void {
	plugin.lastRange = range;
	if (plugin.settings.servers.length === 0) return;
	const window = fetchWindow(plugin, range);
	if (!needsFetch(plugin, window)) return;
	const key = `${window.from}..${window.to}`;
	const now = Date.now();
	if (
		plugin.lastServerAttempt &&
		plugin.lastServerAttempt.window === key &&
		now - plugin.lastServerAttempt.at < RETRY_QUIET_MS
	) {
		return;
	}
	void refreshServers(plugin, false, range);
}

/** Start a round for any server whose own refresh interval has elapsed. */
export function tickServers(plugin: LamPlugin): void {
	const now = Date.now();
	// The Tasks plugin's status settings may have changed under us (statuses
	// edited, the plugin enabled or disabled): re-read them on this tick.
	void taskSync.refreshStatuses(plugin, true);
	const due = plugin.settings.servers.some((server) => {
		const last = plugin.serverAttempts.get(server.id) ?? 0;
		const minutes = Math.max(1, Math.round(server.refreshMinutes) || DEFAULT_REFRESH_MINUTES);
		return now - last >= minutes * 60_000;
	});
	if (due) void refreshServers(plugin, true);

	// The published mirror runs on the same cadence as the server it publishes
	// to, so a device that made no local change still repairs a missed round.
	const target = publishing.publishTarget(plugin);
	if (target) {
		const minutes = Math.max(1, Math.round(target.server.refreshMinutes) || DEFAULT_REFRESH_MINUTES);
		if (now - plugin.lastPublishAttempt >= minutes * 60_000) void publishing.publishOwn(plugin);
	}
}

/** The window a fetch should cover: the visible range, one month each side. */
function fetchWindow(plugin: LamPlugin, range: { from: string; to: string }): { from: string; to: string } {
	const padded = { from: addDays(range.from, -31), to: addDays(range.to, 31) };
	// Never ask for more than a year at a time; beyond that, fetch only what
	// is actually on screen.
	return diffDays(padded.from, padded.to) > MAX_FETCH_DAYS ? range : padded;
}

/** The keys of one server's ticked calendars. */
function serverCalendarKeys(plugin: LamPlugin, server: CalDavServer): string[] {
	const out: string[] = [];
	for (const key of Object.keys(plugin.settings.calendars)) {
		const parts = caldavKeyParts(key);
		if (parts && parts.serverId === server.id) out.push(key);
	}
	return out;
}

/** True when some ticked server calendar's cache does not cover `window`. */
function needsFetch(plugin: LamPlugin, window: { from: string; to: string }): boolean {
	for (const server of plugin.settings.servers) {
		for (const key of serverCalendarKeys(plugin, server)) {
			const cached = plugin.settings.cache[key];
			if (!cached || cached.from > window.from || cached.to < window.to) return true;
		}
	}
	return false;
}

/**
 * Fetch every ticked server calendar unless `force` is false and the cache
 * already covers the window. A failure keeps the previous cache — that is
 * what the faint "offline · last synced" note in the header is about.
 */
export async function refreshServers(
	plugin: LamPlugin,
	force: boolean,
	range?: { from: string; to: string },
): Promise<void> {
	// No server, no network: this returns before the first `await`.
	if (plugin.settings.servers.length === 0) {
		if (plugin.offline || plugin.lastSyncAt !== 0) {
			plugin.offline = false;
			plugin.invalidateEvents();
			plugin.renderViews();
		}
		return;
	}
	if (plugin.fetching) return;

	// Servers with nothing ticked are not worth a round: this is also what
	// keeps a freshly added, still-empty server from re-rendering every tick.
	if (!plugin.settings.servers.some((server) => serverCalendarKeys(plugin, server).length > 0)) {
		if (plugin.offline) {
			plugin.offline = false;
			plugin.renderViews();
		}
		return;
	}

	const window = fetchWindow(plugin, range ?? plugin.lastRange);
	if (!force && !needsFetch(plugin, window)) return;

	plugin.fetching = true;
	plugin.lastServerAttempt = { window: `${window.from}..${window.to}`, at: Date.now() };

	let changed = false;
	let failures = 0;
	// Only the first failing round says so; a server that stays down must not
	// raise a notice every interval.
	const announce = force || !plugin.offline;

	try {
		for (const server of plugin.settings.servers) {
			const keys = serverCalendarKeys(plugin, server);
			if (keys.length === 0) continue;
			plugin.serverAttempts.set(server.id, Date.now());
			const password = secrets.serverPassword(plugin, server);

			for (const key of keys) {
				const parts = caldavKeyParts(key);
				if (!parts) continue;
				const label = plugin.settings.calendars[key]?.name || parts.path;
				if (password === null) {
					// Either no secret is named or Obsidian's secret storage is not
					// there: refuse rather than fetch anonymously.
					failures++;
					if (announce) {
						console.warn("Lam: no password in secret storage for", server.url, parts.path);
						new Notice(`Lam: ${label} — no password is stored for ${serverSectionTitle(server)}.`);
					}
					continue;
				}
				const result = await loadCalendar(plugin, key, server, password, parts.path, window);
				if (result.ok) plugin.lastSyncAt = Date.now();
				else {
					failures++;
					if (announce) new Notice(`Lam: ${label} — ${result.error}`);
				}
				if (result.changed) changed = true;
			}
		}

		// A rename whose PUT failed is retried here, against the bodies the
		// refresh just fetched — it never held the rename in the vault back.
		if (await plugin.retryNoteRenames()) changed = true;

		plugin.offline = failures > 0;
		if (changed) await plugin.saveData(plugin.settings);
		plugin.invalidateEvents();
		plugin.renderViews();
	} finally {
		plugin.fetching = false;
	}
}

/**
 * Keep `entry` for a server calendar, rewritten only when the fetch actually
 * changed something — so a steady calendar does not rewrite data.json every
 * few minutes.
 */
function rememberFetch(plugin: LamPlugin,
	key: string,
	window: { from: string; to: string },
	events: CalDavCacheEntry["events"],
): boolean {
	const cached = plugin.settings.cache[key];
	if (
		cached &&
		cached.from === window.from &&
		cached.to === window.to &&
		cached.events.length === events.length &&
		cached.events.every((event, index) => sameOccurrence(event, events[index]))
	) {
		return false;
	}
	plugin.settings.cache[key] = {
		fetchedAt: Date.now(),
		from: window.from,
		to: window.to,
		events,
	};
	return true;
}

/* ---------------- server resources and privileges ---------------- */

/**
 * Fetch ONE server calendar into the cache and into the in-memory resources.
 *
 * The occurrences take the same `ical.js` path a vault file does — a REPORT
 * body becomes exactly the occurrences a `.ics` file would produce — and each
 * object's href, etag and verbatim body are kept, because that is what an edit
 * or a delete needs (`If-Match: <etag>` against the resource's own href).
 * The collection's privilege set is re-read here too, so a calendar that
 * gained or lost write access since the last Discover is noticed on its normal
 * refresh. Returns whether the cache changed, and what failed.
 */
async function loadCalendar(plugin: LamPlugin,
	key: string,
	server: CalDavServer,
	password: string,
	path: string,
	window: { from: string; to: string },
): Promise<{ ok: boolean; changed: boolean; error: string }> {
	const start = new Date(`${window.from}T00:00:00`);
	const end = new Date(`${window.to}T23:59:59`);
	try {
		const { ics, resources } = await fetchCalendarObjects(
			server.url,
			server.username,
			password,
			path,
			start,
			end,
		);
		const calendar = IcsCalendar.parse(ics);
		const events = calendar ? calendar.occurrences(window.from, window.to) : [];
		const changed = rememberFetch(plugin, key, window, events);
		indexResources(plugin, key, resources);
		await readPrivileges(plugin, key);
		return { ok: true, changed, error: "" };
	} catch (error) {
		console.error("Lam: calendar fetch failed", key, error);
		return { ok: false, changed: false, error: message(error) };
	}
}

/** Replace one calendar's resource index from a fetched reply. */
function indexResources(plugin: LamPlugin, key: string, resources: readonly CalendarResource[]): void {
	const map = new Map<string, ServerResource>();
	for (const resource of resources) {
		const draft = parseOwnEvent(resource.data);
		const uid = draft?.uid ?? "";
		if (uid === "") continue;
		map.set(uid, {
			href: resource.href,
			etag: resource.etag,
			data: resource.data,
			notes: draft?.notes ?? [],
		});
	}
	plugin.serverResources.set(key, map);
}

/**
 * The resource behind one event UID. A fresh session has no resources until
 * its first fetch, and a window may not have covered the event, so a miss
 * refetches that one calendar before giving up.
 */
export async function ensureResource(plugin: LamPlugin, key: string, uid: string): Promise<ServerResource | null> {
	const known = plugin.serverResources.get(key)?.get(uid);
	if (known) return known;
	await refreshServerCalendar(plugin, key);
	return plugin.serverResources.get(key)?.get(uid) ?? null;
}

/**
 * Re-read a collection's privilege set and remember whether Lam may write it.
 * A privilege read that fails — or that the server refuses — is read-only;
 * and a calendar a write was refused on stays read-only until the next
 * Discover (`writeDenied`), whatever a later read says.
 */
async function readPrivileges(plugin: LamPlugin, key: string): Promise<void> {
	const target = serverFor(plugin, key);
	if (!target) return;
	let writable = false;
	try {
		writable = await fetchCalendarWritable(
			target.server.url,
			target.server.username,
			target.password,
			target.path,
		);
	} catch (error) {
		console.warn("Lam: could not read a calendar's privilege set", key, error);
	}
	const next = plugin.writeDenied.has(key) ? false : writable;
	const settings = plugin.settings.calendars[key];
	if (!settings || settings.writable === next) return;
	plugin.settings.calendars[key] = { ...settings, writable: next };
	await plugin.saveSettings();
}

/** The server, collection and password behind a `caldav:` key; `null` when unusable. */
export function serverFor(
	plugin: LamPlugin,
	key: string,
): { server: CalDavServer; path: string; password: string } | null {
	const parts = caldavKeyParts(key);
	if (!parts) return null;
	const server = plugin.settings.servers.find((item) => item.id === parts.serverId);
	if (!server) return null;
	const password = secrets.serverPassword(plugin, server);
	return password === null ? null : { server, path: parts.path, password };
}

/**
 * Refetch ONE server calendar right away — what a successful write does, so
 * the view shows the change without waiting for the interval — and refresh the
 * in-memory resources with it.
 */
export async function refreshServerCalendar(plugin: LamPlugin, key: string): Promise<void> {
	const target = serverFor(plugin, key);
	if (!target) return;
	const window = fetchWindow(plugin, plugin.lastRange);
	const result = await loadCalendar(plugin, key, target.server, target.password, target.path, window);
	if (!result.ok) return;
	if (result.changed) await plugin.saveData(plugin.settings);
	plugin.invalidateEvents();
	plugin.renderViews();
}

/**
 * LamSettingTab: a Discover run's result. Every calendar of that server that
 * Lam is already tracking takes the privilege set it just read, and the
 * "refused" mark is cleared — a Discover is what re-opens a calendar a write
 * was refused on.
 */
export async function applyDiscovery(
	plugin: LamPlugin,
	serverId: string,
	found: readonly DiscoveredCalendar[],
): Promise<void> {
	const byPath = new Map(found.map((calendar) => [calendar.path, calendar]));
	let changed = false;
	for (const [key, settings] of Object.entries(plugin.settings.calendars)) {
		const parts = caldavKeyParts(key);
		if (!parts || parts.serverId !== serverId) continue;
		plugin.writeDenied.delete(key);
		const calendar = byPath.get(parts.path);
		if (!calendar) continue;
		const name = settings.name || calendar.name;
		if (settings.writable === calendar.writable && settings.name === name) continue;
		plugin.settings.calendars[key] = { ...settings, name, writable: calendar.writable };
		changed = true;
	}
	if (changed) await plugin.saveSettings();
	plugin.renderViews();
}

/**
 * The calendars a NEW event may go to: the own one first — always, and it is
 * in the vault — then every server calendar whose privilege set granted write.
 * The publish target is left out: that collection is Lam's own mirror, never a
 * place to edit.
 */
export function eventCalendars(plugin: LamPlugin): CalendarChoice[] {
	const choices: CalendarChoice[] = [{ key: OWN_KEY, name: `${OWN_CALENDAR_NAME} (vault)` }];
	const publishKey = publishing.publishKey(plugin);
	const server: CalendarChoice[] = [];
	for (const [key, settings] of Object.entries(plugin.settings.calendars)) {
		const parts = caldavKeyParts(key);
		if (!parts || settings.writable !== true || key === publishKey) continue;
		const name = settings.name || parts.path.replace(/\/+$/, "").split("/").pop() || parts.path;
		server.push({ key, name });
	}
	server.sort((a, b) => a.name.localeCompare(b.name));
	return [...choices, ...server];
}
