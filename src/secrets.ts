/** Where a CalDAV password lives: Obsidian's secret storage, never data.json. */

import type { SecretStorage } from "obsidian";
import type { CalDavServer } from "./types";
import type LamPlugin from "./main";

/** Obsidian's secret storage, or null when this build does not have it. */
export function secretStorage(plugin: LamPlugin): SecretStorage | null {
	const storage = (plugin.app as unknown as { secretStorage?: SecretStorage }).secretStorage;
	return storage && typeof storage.getSecret === "function" ? storage : null;
}

/**
 * A server's password, read from secret storage — never from data.json.
 * `null` when no secret is named, the secret is gone, or this Obsidian build
 * has no secret storage at all.
 */
export function serverPassword(plugin: LamPlugin, server: CalDavServer): string | null {
	const storage = secretStorage(plugin);
	if (!storage || server.secretId === "") return null;
	try {
		return storage.getSecret(server.secretId);
	} catch {
		return null;
	}
}
