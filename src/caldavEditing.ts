/** Editing a server calendar whose collection grants write. */

import { Notice } from "obsidian";
import { sendRequest } from "./caldav";
import {
	createEventRequest,
	deleteEventRequest,
	updateEventRequest,
	writeOutcome,
	type HttpRequest,
} from "./caldavWrite";
import {
	createEventIcs,
	newUid,
	parseOwnEvent,
	renameNoteInIcs,
	renameNoteInOwnCalendar,
	updateEventInCalendar,
	type OwnEventDraft,
} from "./own";
import { EventFormModal, type SaveOutcome } from "./ui/eventForm";
import * as ownSync from "./ownSync";
import * as publishing from "./publishing";
import * as serverCalendars from "./serverCalendars";
import type { CalDavServer } from "./types";
import type { CalendarEvent } from "./types";
import type { ServerResource } from "./serverCalendars";
import type LamPlugin from "./main";

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Read a server resource and open the form on it. */
export async function openServerEventForm(
	plugin: LamPlugin,
	key: string,
	uid: string,
	event: CalendarEvent | null = null,
): Promise<void> {
	// The publish target is Lam's own mirror: never edited in place.
	if (plugin.settings.calendars[key]?.writable !== true || key === publishing.publishKey(plugin)) return;
	const resource = await serverCalendars.ensureResource(plugin, key, uid);
	const draft = resource ? parseOwnEvent(resource.data) : null;
	if (!resource || !draft) {
		new Notice("Lam: could not read that event from the server.");
		return;
	}
	new EventFormModal(plugin, draft, { kind: "server", calendarKey: key, uid }, key, event).open();
}

/** LamHost: the Delete button, after the modal asked for confirmation. */
export async function deleteEvent(plugin: LamPlugin, event: CalendarEvent): Promise<void> {
	if (event.source === "own") {
		await ownSync.deleteOwnEvent(plugin, event);
		return;
	}
	if (event.source !== "caldav") return;
	const target = serverCalendars.serverFor(plugin, event.calendarPath);
	if (!target) {
		new Notice("Lam: that calendar is not connected — check its server and password.");
		return;
	}
	const resource = await serverCalendars.ensureResource(plugin, event.calendarPath, event.uid);
	if (!resource) {
		new Notice("Lam: could not find that event on the server.");
		await serverCalendars.refreshServerCalendar(plugin, event.calendarPath);
		return;
	}
	// Deleting the resource removes every occurrence of a series, which is what
	// the modal's "Delete series" confirmation says.
	const request = deleteEventRequest(
		target.server.url,
		resource.href,
		resource.etag,
		target.server.username,
		target.password,
	);
	// No UID: a conflict must not reopen a form for an event that is gone.
	await sendWrite(plugin, request, event.calendarPath, null, "Deleting the event");
}

/**
 * OwnCalendarHost: write one draft to a server collection — the other calendar
 * Lam may edit. A new event is `PUT <collection>/<uid>.ics` with a fresh UID
 * and `If-None-Match: *`; an edit starts from the resource's own fetched text,
 * changes only the managed fields and `PUT`s it back with `If-Match`.
 */
export async function saveServerEvent(
	plugin: LamPlugin,
	draft: OwnEventDraft,
	calendarKey: string,
	uid: string | null,
): Promise<SaveOutcome> {
	if (calendarKey === publishing.publishKey(plugin)) {
		new Notice("Lam: that collection is Lam's own mirror — edit the event in the vault calendar instead.");
		return "failed";
	}
	if (plugin.settings.calendars[calendarKey]?.writable !== true) {
		new Notice("Lam: that calendar is read-only — the server did not grant write access.");
		return "failed";
	}
	const target = serverCalendars.serverFor(plugin, calendarKey);
	if (!target) {
		new Notice("Lam: that calendar is not connected — check its server and password.");
		return "failed";
	}

	if (uid === null) {
		const created: OwnEventDraft = { ...draft, uid: draft.uid || newUid(), notes: [...draft.notes] };
		const request = createEventRequest(
			target.server.url,
			target.path,
			created.uid,
			createEventIcs(created, ownSync.vaultName(plugin)),
			target.server.username,
			target.password,
		);
		return sendWrite(plugin, request, calendarKey, null, "Creating the event");
	}

	const resource = await serverCalendars.ensureResource(plugin, calendarKey, uid);
	if (!resource) {
		new Notice("Lam: could not find that event on the server.");
		return "failed";
	}
	const body = updateEventInCalendar(resource.data, draft, ownSync.vaultName(plugin));
	if (body === null) {
		new Notice("Lam: that event is not readable iCalendar — nothing was changed.");
		return "failed";
	}
	const request = updateEventRequest(
		target.server.url,
		resource.href,
		body,
		resource.etag,
		target.server.username,
		target.password,
	);
	return sendWrite(plugin, request, calendarKey, uid, "Saving the event");
}

/**
 * Send one write and behave the same way whatever comes back:
 *
 *  - success refetches that one calendar at once, so the view shows the change
 *    without waiting for the interval;
 *  - `412` means the event changed elsewhere: refetch, say so, and reopen the
 *    fresh version (an edit), never overwrite it;
 *  - `401`/`403` marks the calendar read-only until the next Discover;
 *  - anything else only says so — nothing local changes on a failure.
 */
async function sendWrite(plugin: LamPlugin,
	request: HttpRequest,
	key: string,
	uid: string | null,
	what: string,
): Promise<SaveOutcome> {
	let status: number;
	try {
		status = (await sendRequest(request)).status;
	} catch (error) {
		new Notice(`Lam: could not reach the server — ${message(error)}`);
		return "failed";
	}

	const outcome = writeOutcome(status, what);
	if (outcome.ok) {
		await serverCalendars.refreshServerCalendar(plugin, key);
		return "saved";
	}

	new Notice(outcome.notice);
	if (outcome.kind === "conflict") {
		await serverCalendars.refreshServerCalendar(plugin, key);
		// An edit reopens on the fresh version; a create or a delete has no
		// version to reopen, so its form stays as it is with nothing written.
		if (uid === null) return "failed";
		await openServerEventForm(plugin, key, uid);
		return "conflict";
	}
	if (outcome.kind === "forbidden") await markReadOnly(plugin, key);
	return "failed";
}

/** A refused write turns the calendar read-only until the next Discover. */
async function markReadOnly(plugin: LamPlugin, key: string): Promise<void> {
	plugin.writeDenied.add(key);
	const settings = plugin.settings.calendars[key];
	if (!settings || settings.writable === false) return;
	plugin.settings.calendars[key] = { ...settings, writable: false };
	await plugin.saveSettings();
	plugin.renderViews();
}

/**
 * Rewrite every event that links to a note (or folder) that moved, in both
 * calendars Lam may write. The vault files are rewritten in place; a server
 * event is `PUT` back with `If-Match`, and if that fails the rename is queued
 * and retried after the next refresh — a rename in the vault is never blocked
 * by a server.
 */
export async function updateLinkedNotes(plugin: LamPlugin, oldPath: string, newPath: string): Promise<void> {
	let changed = false;
	// The own calendar is ONE file, so one rewrite covers every event in it.
	const source = await ownSync.readOwnSource(plugin);
	const next = source === "" ? null : renameNoteInOwnCalendar(source, oldPath, newPath, ownSync.vaultName(plugin));
	if (next !== null) {
		try {
			await ownSync.writeOwnBody(plugin, next);
			changed = true;
		} catch (error) {
			console.error("Lam: could not follow a moved note", error);
		}
	}
	if (changed) {
		await plugin.syncCalendars(true);
		plugin.schedulePublish();
	}

	const result = await renameNotesOnServers(plugin, oldPath, newPath);
	// A failure is retried after the next refresh, which carries fresh bodies;
	// the rename in the vault has already happened either way.
	if (result.failed) plugin.pendingNoteRenames.push({ oldPath, newPath });
}

/** Follow one note rename on every fetched server resource. */
async function renameNotesOnServers(plugin: LamPlugin,
	oldPath: string,
	newPath: string,
): Promise<{ failed: boolean; changed: boolean }> {
	let failed = false;
	let changed = false;
	for (const [key, resources] of plugin.serverResources) {
		const target = serverCalendars.serverFor(plugin, key);
		if (!target) continue;
		for (const [uid, resource] of resources) {
			const next = renameNoteInIcs(resource.data, oldPath, newPath, ownSync.vaultName(plugin));
			if (next === null) continue;
			const reply = await putResource(plugin, target, resource, next);
			if (!reply.ok) {
				failed = true;
				continue;
			}
			resources.set(uid, {
				...resource,
				data: next,
				etag: reply.etag || resource.etag,
				notes: parseOwnEvent(next)?.notes ?? [],
			});
			changed = true;
		}
	}
	if (changed) {
		plugin.invalidateEvents();
		plugin.renderViews();
	}
	return { failed, changed };
}

/**
 * Retry note renames whose PUT failed, against the bodies a refresh just
 * fetched. Runs as part of a refresh round; returns true when something was
 * written. A failure is queued again for the next round.
 */
export async function retryNoteRenames(plugin: LamPlugin): Promise<boolean> {
	if (plugin.pendingNoteRenames.length === 0) return false;
	const queue = plugin.pendingNoteRenames;
	plugin.pendingNoteRenames = [];
	let changed = false;
	for (const pair of queue) {
		const result = await renameNotesOnServers(plugin, pair.oldPath, pair.newPath);
		if (result.failed) plugin.pendingNoteRenames.push(pair);
		if (result.changed) changed = true;
	}
	return changed;
}

/** `PUT` one resource body back, guarded by its etag. Never throws on a status. */
async function putResource(plugin: LamPlugin,
	target: { server: CalDavServer; password: string },
	resource: ServerResource,
	body: string,
): Promise<{ ok: boolean; etag: string }> {
	const request = updateEventRequest(
		target.server.url,
		resource.href,
		body,
		resource.etag,
		target.server.username,
		target.password,
	);
	try {
		const reply = await sendRequest(request);
		return { ok: writeOutcome(reply.status, "Saving the event").ok, etag: reply.etag };
	} catch (error) {
		console.error("Lam: could not follow a moved note on the server", resource.href, error);
		return { ok: false, etag: "" };
	}
}
