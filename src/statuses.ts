/** The task status table, as Obsidian Tasks defines it. */

import type { TaskStatus, TaskStatusType } from "./types";

/** Tasks' own four defaults, in its order: Todo, Done, In Progress, Cancelled. */
export const DEFAULT_STATUSES: readonly TaskStatus[] = [
	{ symbol: " ", name: "Todo", nextStatusSymbol: "x", type: "TODO" },
	{ symbol: "x", name: "Done", nextStatusSymbol: " ", type: "DONE" },
	{ symbol: "/", name: "In Progress", nextStatusSymbol: "x", type: "IN_PROGRESS" },
	{ symbol: "-", name: "Cancelled", nextStatusSymbol: " ", type: "CANCELLED" },
];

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
