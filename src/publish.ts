/**
 * One-way publishing: the own-calendar folder → one CalDAV collection.
 *
 * The vault stays the authority. Publishing only ever mirrors it: for every
 * local event whose content changed (by hash) Lam `PUT`s `<uid>.ics`, and for
 * every event that vanished locally Lam `DELETE`s the resource it published
 * earlier. It never reads the collection back and never writes anything into the
 * vault from it.
 *
 * The one safety rule that matters: **Lam only ever deletes what it published
 * itself.** `data.json` keeps `uid → content hash` for the last successful
 * publish, and a removal is only ever produced for a UID that is in that map —
 * so someone else's event in the same collection is untouchable, however the
 * local folder changes.
 *
 * Pure: the decision is a function of (local set, published map) and nothing
 * else, so it is directly testable. `caldav.ts` does the requests.
 */

/** One own event as it stands locally. */
export interface LocalEvent {
	uid: string;
	/** Fingerprint of the file's bytes, from `contentHash`. */
	hash: string;
}

/** What to send: the resources to write, and the UIDs to remove. */
export interface PublishPlan {
	put: LocalEvent[];
	/** UIDs whose published resource should be deleted (never anyone else's). */
	remove: string[];
}

/**
 * What a publish round has to do, given the local set and the
 * `uid → hash` map of what Lam last published.
 *
 * - a local event missing from `published`, or with a different hash, is a PUT;
 * - a `published` UID with no local event is a DELETE;
 * - a UID Lam never published is never a DELETE, so the rest of the collection
 *   is left alone.
 */
export function publishDiff(
	local: readonly LocalEvent[],
	published: Readonly<Record<string, string>>,
): PublishPlan {
	const put = local
		.filter((event) => published[event.uid] !== event.hash)
		.sort((a, b) => a.uid.localeCompare(b.uid));

	const present = new Set(local.map((event) => event.uid));
	const remove = Object.keys(published)
		.filter((uid) => !present.has(uid))
		.sort((a, b) => a.localeCompare(b));

	return { put, remove };
}
