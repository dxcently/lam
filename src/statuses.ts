/**
 * The task status table — Obsidian Tasks' own statuses, never Lam's.
 *
 * A task's checkbox character means whatever the user's Tasks settings say it
 * means. Tasks keeps them as `coreStatuses` plus `customStatuses`, each
 *
 *   { symbol: ">", name: "Forwarded", nextStatusSymbol: "x", type: "TODO" }
 *
 * with `type` one of `TODO` / `IN_PROGRESS` / `DONE` / `CANCELLED` / `NON_TASK`.
 * Lam reads that list (from the running plugin, else from its `data.json`, see
 * `main.ts`) and everything downstream — the row's marker, its title styling,
 * the "when" label, the tap and the right-click menu — works off the TYPE, not
 * off a character Lam recognises by name.
 *
 * `normaliseStatuses` is pure and defensive: a hand-edited `data.json` must not
 * break the plugin, so a record that is not a plausible status is skipped, an
 * unknown type reads as `TODO`, and a missing `nextStatusSymbol` gets the one
 * Tasks itself would use for that type. A symbol Lam has never heard of is
 * still a status — `TODO` — and its character is preserved when the line is
 * written back.
 *
 * With Tasks absent, `DEFAULT_STATUSES` is what Lam uses: the four statuses
 * Tasks ships with (` ` Todo, `x` Done, `/` In Progress, `-` Cancelled).
 */

import type { TaskStatus, TaskStatusType } from "./types";

/** Tasks' own four defaults, in its order: Todo, Done, In Progress, Cancelled. */
export const DEFAULT_STATUSES: readonly TaskStatus[] = [
	{ symbol: " ", name: "Todo", nextStatusSymbol: "x", type: "TODO" },
	{ symbol: "x", name: "Done", nextStatusSymbol: " ", type: "DONE" },
	{ symbol: "/", name: "In Progress", nextStatusSymbol: "x", type: "IN_PROGRESS" },
	{ symbol: "-", name: "Cancelled", nextStatusSymbol: " ", type: "CANCELLED" },
];

/**
 * The status names Tasks ships with. A status carrying one of these needs no
 * name of its own on the row: "Todo" beside a title that is plainly a task says
 * nothing. Any OTHER name is shown, which is how a custom "Waiting" reads.
 */
const CORE_STATUS_NAMES: readonly string[] = ["todo", "done", "in progress", "cancelled"];

const STATUS_TYPES: readonly TaskStatusType[] = ["TODO", "IN_PROGRESS", "DONE", "CANCELLED", "NON_TASK"];

/** The next symbol a status of this type gets when its own is unusable. */
function fallbackNext(type: TaskStatusType): string {
	return type === "TODO" || type === "IN_PROGRESS" ? "x" : " ";
}

/** One character, which is all a `[ ]` checkbox holds. */
function symbolOf(value: unknown): string {
	return typeof value === "string" && value.length === 1 ? value : "";
}

function typeOf(value: unknown): TaskStatusType {
	const upper = typeof value === "string" ? value.toUpperCase() : "";
	return (STATUS_TYPES as readonly string[]).includes(upper) ? (upper as TaskStatusType) : "TODO";
}

/** One record of Tasks' settings as a status, or `null` when it is not one. */
function readStatus(value: unknown): TaskStatus | null {
	if (!value || typeof value !== "object") return null;
	const entry = value as Record<string, unknown>;
	const symbol = symbolOf(entry.symbol);
	if (symbol === "") return null;
	const type = typeOf(entry.type);
	const next = symbolOf(entry.nextStatusSymbol);
	return {
		symbol,
		name: typeof entry.name === "string" ? entry.name.trim() : "",
		nextStatusSymbol: next === "" ? fallbackNext(type) : next,
		type,
	};
}

/** A list of status records, in their own order, skipping what is not one. */
function readList(raw: unknown): TaskStatus[] {
	if (!Array.isArray(raw)) return [];
	const out: TaskStatus[] = [];
	for (const value of raw) {
		const status = readStatus(value);
		if (status) out.push(status);
	}
	return out;
}

/**
 * Tasks' raw status settings → the table Lam uses.
 *
 * Accepts what `data.json` (or the running plugin's settings) holds: an object
 * with `coreStatuses` and `customStatuses`, or a bare array of status records.
 * Core statuses come first, then the custom ones, and the first record for a
 * symbol wins — two statuses cannot both own `[x]`. An empty result means
 * nothing usable was read, so the defaults stand in.
 */
export function normaliseStatuses(raw: unknown): TaskStatus[] {
	const source = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
	const records = source
		? [...readList(source.coreStatuses), ...readList(source.customStatuses)]
		: readList(raw);

	const out: TaskStatus[] = [];
	const seen = new Set<string>();
	for (const status of records) {
		if (seen.has(status.symbol)) continue;
		seen.add(status.symbol);
		out.push(status);
	}
	return out.length > 0 ? out : DEFAULT_STATUSES.map((status) => ({ ...status }));
}

/**
 * The status a checkbox character means. A character no status claims is a
 * `TODO` with no name — it is a to-do task whose meaning Lam does not know, and
 * its character is kept so the line can be written back unchanged.
 */
export function statusOf(statuses: readonly TaskStatus[], symbol: string): TaskStatus {
	const exact = statuses.find((status) => status.symbol === symbol);
	if (exact) return exact;
	// `[X]` is the same status as `[x]` in every Tasks setup.
	const lower = symbol.toLowerCase();
	const folded = statuses.find((status) => status.symbol.toLowerCase() === lower);
	if (folded) return folded;
	return { symbol, name: "", nextStatusSymbol: "x", type: "TODO" };
}

/** The character written into the line after a tap. */
export function nextSymbol(statuses: readonly TaskStatus[], symbol: string): string {
	const status = statusOf(statuses, symbol);
	const next = status.nextStatusSymbol;
	return next === "" ? fallbackNext(status.type) : next;
}

/** True for the two types that are still work: `TODO` and `IN_PROGRESS`. */
export function isOpenType(type: TaskStatusType): boolean {
	return type === "TODO" || type === "IN_PROGRESS";
}

/** True for the two types a finished task carries: `DONE` and `CANCELLED`. */
export function isDoneType(type: TaskStatusType): boolean {
	return type === "DONE" || type === "CANCELLED";
}

/** True when a status name is one Tasks itself ships with, so it needs no label. */
export function isCoreStatusName(name: string): boolean {
	return CORE_STATUS_NAMES.includes(name.trim().toLowerCase());
}
