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
