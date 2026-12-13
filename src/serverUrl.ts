/** What a server address means for a credential: its origin, and whether to use one. */

/** One server address, as far as sending a password to it is concerned. */
export interface ServerAddress {
	/** Scheme, host and port, normalised — "" when the address does not parse. */
	origin: string;
	/** Why a password must not be sent here, in words; "" when it may be. */
	refusal: string;
}

/** Hosts a credential may travel to over plain `http://`: this machine only. */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

/** A URL's host without IPv6 brackets, lowercased. */
function bareHost(hostname: string): string {
	return hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

/** Read one server address: the origin a password is bound to, and any refusal. */
export function serverAddress(url: string): ServerAddress {
	const typed = url.trim();
	// Nothing typed yet is not a misuse: there is simply nowhere to send anything.
	if (typed === "") return { origin: "", refusal: "" };

	let parsed: URL;
	try {
		parsed = new URL(typed);
	} catch {
		return { origin: "", refusal: "that is not a web address" };
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		return { origin: "", refusal: "only an http:// or https:// address works" };
	}
	// `URL` lowercases the host and drops a default port, so two spellings of one
	// server are one origin and a move to another host, port or scheme is not.
	const origin = `${parsed.protocol}//${parsed.host}`;
	if (parsed.protocol === "http:" && !LOOPBACK_HOSTS.has(bareHost(parsed.hostname))) {
		return { origin, refusal: "an http:// address would send the password unencrypted — use https://" };
	}
	return { origin, refusal: "" };
}

/** True when `next` is on a different origin than `previous` — the credential's binding. */
export function originChanged(previous: string, next: string): boolean {
	const before = serverAddress(previous).origin;
	const after = serverAddress(next).origin;
	if (before === "" && after === "") return false;
	return before !== after;
}
