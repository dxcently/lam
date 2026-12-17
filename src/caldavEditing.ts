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
	setIconInIcs,
	updateEventInCalendar,
	type OwnEventDraft,
} from "./own";
import { renameableCalendars, serverWriteRefusal } from "./sources";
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
	// Checked here, not only by the UI that offered the button: a read-only
	// collection, and Lam's own mirror, are never deleted from.
	const refusal = serverWriteRefusal(plugin.settings.calendars, event.calendarPath, publishing.publishKey(plugin));
	if (refusal !== "") {
		new Notice(`Lam: ${refusal}`);
		return;
	}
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

export async function saveServerEvent(
	plugin: LamPlugin,
	draft: OwnEventDraft,
	calendarKey: string,
	uid: string | null,
): Promise<SaveOutcome> {
	const refusal = serverWriteRefusal(plugin.settings.calendars, calendarKey, publishing.publishKey(plugin));
	if (refusal !== "") {
		new Notice(`Lam: ${refusal}`);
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

/** Set or clear one server event's emoji (`""` clears it) with a `PUT` that carries
 *  the resource's `If-Match`, so a body changed elsewhere is never overwritten. */
export async function setServerEventIcon(
	plugin: LamPlugin,
	event: CalendarEvent,
	icon: string,
): Promise<void> {
	const refusal = serverWriteRefusal(
		plugin.settings.calendars,
		event.calendarPath,
		publishing.publishKey(plugin),
	);
	if (refusal !== "") {
		new Notice(`Lam: ${refusal}`);
		return;
	}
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
	const body = setIconInIcs(resource.data, event.uid, icon);
	if (body === null) {
		new Notice("Lam: that event is not readable iCalendar — nothing was changed.");
		return;
	}
	const request = updateEventRequest(
		target.server.url,
		resource.href,
		body,
		resource.etag,
		target.server.username,
		target.password,
	);
	// No UID: a conflict refreshes the calendar, it does not reopen a form.
	await sendWrite(plugin, request, event.calendarPath, null, "Saving the emoji");
}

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

export async function updateLinkedNotes(plugin: LamPlugin, oldPath: string, newPath: string): Promise<void> {
	// The own calendar is ONE file, so one rewrite covers every event in it.
	const changed = await ownSync.renameOwnNote(plugin, oldPath, newPath);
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
	// Only a note that IS in the vault is followed, and only onto a collection that
	// granted write: a read-only calendar, and the one-way mirror, are never written.
	if (plugin.app.vault.getAbstractFileByPath(newPath) === null) return { failed: false, changed: false };
	const mayWrite = new Set(renameableCalendars(plugin.settings.calendars, publishing.publishKey(plugin)));

	let failed = false;
	let changed = false;
	for (const [key, resources] of plugin.serverResources) {
		if (!mayWrite.has(key)) continue;
		const target = serverCalendars.serverFor(plugin, key);
		if (!target) continue;
		for (const [uid, resource] of resources) {
			const next = renameNoteInIcs(resource.data, oldPath, newPath, ownSync.vaultName(plugin));
			if (next === null) continue;
			const reply = await putResource(target, resource, next);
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
async function putResource(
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
