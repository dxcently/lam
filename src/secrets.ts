/** Where a CalDAV password lives: Obsidian's secret storage, never data.json. */

import { Notice } from "obsidian";
import { serverSectionTitle } from "./sources";
import { serverAddress } from "./serverUrl";
import type { SecretStorage } from "obsidian";
import type { CalDavServer } from "./types";
import type LamPlugin from "./main";

/** Obsidian's secret storage, or null when this build does not have it. */
export function secretStorage(plugin: LamPlugin): SecretStorage | null {
	const storage = (plugin.app as unknown as { secretStorage?: SecretStorage }).secretStorage;
	return storage && typeof storage.getSecret === "function" ? storage : null;
}

export function serverPassword(plugin: LamPlugin, server: CalDavServer): string | null {
	const storage = secretStorage(plugin);
	if (!storage || server.secretId === "") return null;
	try {
		return storage.getSecret(server.secretId);
	} catch {
		return null;
	}
}

/** True when Lam must send this server nothing at all; the reason is said once. */
export function serverRefused(plugin: LamPlugin, server: CalDavServer): boolean {
	const refusal = serverAddress(server.url).refusal;
	if (refusal === "") return false;
	if (!plugin.urlRefusals.has(server.id)) {
		plugin.urlRefusals.add(server.id);
		new Notice(`Lam: ${serverSectionTitle(server)} — ${refusal}.`);
	}
	return true;
}
