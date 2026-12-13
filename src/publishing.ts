/** Mirroring the own calendar — and the vault's open tasks — to one collection. */

import { deleteCalendarObject, putCalendarObject } from "./caldav";
import { contentHash, eventIcs, ownFileName, parseOwnCalendar } from "./own";
import { publishDiff, type LocalEvent } from "./publish";
import { taskPublishSet } from "./publishTasks";
import { caldavKey } from "./sources";
import * as ownSync from "./ownSync";
import * as secrets from "./secrets";
import type { CalDavServer } from "./types";
import type LamPlugin from "./main";

/** How long after a local change the own calendar is published. */
const PUBLISH_DELAY_MS = 2_000;

/** The `caldav:` key of the publish-target collection, or "" when unset. */
export function publishKey(plugin: LamPlugin): string {
	const { publishServer, publishPath } = plugin.settings;
	return publishServer !== "" && publishPath !== "" ? caldavKey(publishServer, publishPath) : "";
}

/** The collection the own calendar is mirrored to; `null` when it is not. */
export function publishTarget(plugin: LamPlugin): { server: CalDavServer; path: string } | null {
	const serverId = plugin.settings.publishServer;
	const path = plugin.settings.publishPath;
	if (serverId === "" || path === "") return null;
	const server = plugin.settings.servers.find((item) => item.id === serverId);
	return server ? { server, path } : null;
}

/** Publish after each local change, debounced: a burst is one round. */
export function schedulePublish(plugin: LamPlugin): void {
	if (publishTarget(plugin) === null) return;
	if (plugin.publishTimer !== null) window.clearTimeout(plugin.publishTimer);
	plugin.publishTimer = window.setTimeout(() => {
		plugin.publishTimer = null;
		void publishOwn(plugin);
	}, PUBLISH_DELAY_MS);
}

/**
 * The publish set: every event of the own FILE (the vault is the authority) and,
 * since 0.6.12, every dated OPEN vault task as one all-day `VEVENT`, so the same
 * mirror carries the tasks to the same collection (`publishTasks.ts`).
 *
 * The one file is split into one body PER UID (`eventIcs`), because a published
 * resource is still one event: the hash is taken from the text that resource
 * would get, so a change to one event does not re-`PUT` the others.
 *
 * The tasks are the ones already parsed for the views, filtered by nothing:
 * hiding the Tasks calendar changes what is DRAWN, never what is published.
 * `publishTasks` off leaves them out of the set entirely, which is what turns
 * them into `DELETE`s on the next round.
 */
async function localPublishSet(plugin: LamPlugin): Promise<{ uid: string; hash: string; body: string }[]> {
	const out: { uid: string; hash: string; body: string }[] = [];
	const source = await ownSync.readOwnSource(plugin);
	if (source !== "") {
		for (const entry of parseOwnCalendar(source).entries) {
			// An event Lam cannot read is not one Lam publishes: a half-understood
			// VEVENT must not become a resource on a server.
			if (entry.uid === "" || entry.draft === null) continue;
			const body = eventIcs(source, entry.uid);
			if (body === null) continue;
			out.push({ uid: entry.uid, hash: contentHash(body), body });
		}
	}
	if (plugin.settings.publishTasks !== false) {
		out.push(...taskPublishSet(plugin.tasks, plugin.app.vault.getName()));
	}
	return out;
}

/**
 * Mirror the own file — and the tasks — to the configured collection. `PUT`s
 * what is new or changed, `DELETE`s what Lam published and no longer has, and
 * nothing else — see `publishDiff`. A failure changes nothing in `published`, so
 * the next round retries it, and the header shows the same faint "offline" note
 * a failed fetch does. Never a blocking error: the vault is the authority either
 * way, and Lam never reads any of it back.
 */
export async function publishOwn(plugin: LamPlugin): Promise<void> {
	const target = publishTarget(plugin);
	if (target === null || plugin.publishing) return;
	plugin.publishing = true;
	plugin.lastPublishAttempt = Date.now();
	let failed = false;

	try {
		const password = secrets.serverPassword(plugin, target.server);
		if (password === null) {
			console.warn("Lam: no password in secret storage for", target.server.url);
			failed = true;
		} else {
			const local = await localPublishSet(plugin);
			const plan = publishDiff(
				local.map((event): LocalEvent => ({ uid: event.uid, hash: event.hash })),
				plugin.settings.published,
			);

			let dirtied = false;
			const published = { ...plugin.settings.published };
			const bodies = new Map(local.map((event) => [event.uid, event.body]));

			for (const event of plan.put) {
				const body = bodies.get(event.uid);
				if (body === undefined) continue;
				try {
					await putCalendarObject(
						target.server.url,
						target.server.username,
						password,
						target.path,
						ownFileName(event.uid),
						body,
					);
					published[event.uid] = event.hash;
					plugin.lastSyncAt = Date.now();
					dirtied = true;
				} catch (error) {
					failed = true;
					console.error("Lam: publishing an event failed", event.uid, error);
				}
			}

			for (const uid of plan.remove) {
				try {
					await deleteCalendarObject(
						target.server.url,
						target.server.username,
						password,
						target.path,
						ownFileName(uid),
					);
					delete published[uid];
					plugin.lastSyncAt = Date.now();
					dirtied = true;
				} catch (error) {
					failed = true;
					console.error("Lam: removing a published event failed", uid, error);
				}
			}

			if (dirtied) {
				plugin.settings.published = published;
				await plugin.saveData(plugin.settings);
			}
		}
	} catch (error) {
		failed = true;
		console.error("Lam: publishing the own calendar failed", error);
	} finally {
		plugin.publishing = false;
	}

	plugin.publishFailed = failed;
	if (failed) console.warn("Lam: the own calendar could not be published — the next round retries.");
	plugin.renderViews();
}
