/**
 * Parsing of Obsidian Tasks lines.
 *
 * A task is a list item with a checkbox:
 *
 *   - [ ] Buy milk 📅 2026-01-12 ⏳ 2026-01-10 🔁 every week 🔺
 *
 * What is read: the emoji fields Tasks writes (🛫 start, ⏳ scheduled, 📅 due,
 * ✅ done, 🔁 recurrence, and the five priority emoji) and the checkbox
 * character. The task is placed on ⏳ when present, otherwise on 📅; a line
 * carrying neither is not a calendar task and is ignored.
 *
 * The checkbox character is NOT interpreted here by name: `statuses.ts` holds
 * the table (from the user's Tasks settings, or Tasks' defaults) and this module
 * simply asks it what `[/]`, `[w]` or `[>]` means. A character no status claims
 * is a `TODO` and is preserved, so writing the line back never loses it. A
 * `NON_TASK` symbol is not a task at all and is ignored.
 *
 * Pure — it never touches the vault, so the parser is directly testable.
 */

import type { Priority, VaultTask } from "./types";
import { isValidYmd } from "./dates";
import { DEFAULT_STATUSES, isDoneType, isOpenType, nextSymbol, statusOf } from "./statuses";
import type { TaskStatus } from "./types";

const TASK_LINE = /^(\s*)(?:[-*+]|\d+[.)])\s+\[(.|[^\]])?\]\s?(.*)$/;

const FIELDS: { emoji: string; key: "start" | "scheduled" | "due" | "done" | "recurrence" }[] = [
	{ emoji: "🛫", key: "start" },
	{ emoji: "⏳", key: "scheduled" },
	{ emoji: "📅", key: "due" },
	{ emoji: "✅", key: "done" },
	{ emoji: "🔁", key: "recurrence" },
];

/** Obsidian Tasks' five priority emoji, strongest first. */
const PRIORITIES: { emoji: string; priority: Priority }[] = [
	{ emoji: "🔺", priority: "highest" },
	{ emoji: "⏫", priority: "high" },
	{ emoji: "🔼", priority: "medium" },
	{ emoji: "🔽", priority: "low" },
	{ emoji: "⏬", priority: "lowest" },
];

export interface ParsedTaskLine {
	/** Checkbox character as written: `' '`, `x`, `-`, `/`, or a custom one. */
	status: string;
	/** What that character means — `TODO`, `IN_PROGRESS`, `DONE`, `CANCELLED`. */
	statusType: TaskStatus["type"];
	/** Its name in Tasks' settings, or "" when Lam knows none. */
	statusName: string;
	completed: boolean;
	cancelled: boolean;
	/** Description with the emoji fields and priority emoji stripped out. */
	text: string;
	startDate?: string;
	scheduled?: string;
	due?: string;
	doneDate?: string;
	recurrence?: string;
	/** `⏳` when present, else `📅`; `undefined` when the task has neither. */
	placement?: string;
	priority?: Priority;
}

function escape(emoji: string): string {
	return emoji.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function dateField(text: string, emoji: string): string | undefined {
	const m = new RegExp(`${escape(emoji)}\\s*(\\d{4}-\\d{2}-\\d{2})`).exec(text);
	if (!m) return undefined;
	return isValidYmd(m[1]) ? m[1] : undefined;
}

function recurrenceField(text: string): string | undefined {
	const idx = text.indexOf("🔁");
	if (idx === -1) return undefined;
	const value = text.slice(idx + 2).trim();
	return value === "" ? undefined : value;
}

/** The strongest priority emoji on the line — Tasks' own rule. */
function priorityField(text: string): Priority | undefined {
	for (const { emoji, priority } of PRIORITIES) {
		if (text.includes(emoji)) return priority;
	}
	return undefined;
}

/** Removes every recognised emoji field (and its value) from the description. */
function stripFields(text: string): string {
	let out = text;
	for (const { emoji, key } of FIELDS) {
		const value =
			key === "recurrence" ? `${escape(emoji)}\\s*[^\\n]*$` : `${escape(emoji)}\\s*(\\d{4}-\\d{2}-\\d{2})`;
		out = out.replace(new RegExp(value, "g"), " ");
	}
	for (const { emoji } of PRIORITIES) out = out.split(emoji).join(" ");
	return out.replace(/\s{2,}/g, " ").trim();
}

/**
 * Parse one markdown line. Returns `null` when the line is not a task (or is a
 * `NON_TASK` status), and `placement: undefined` when it is a task without a
 * date. `statuses` is the table in force; it defaults to Tasks' own defaults.
 */
export function parseTaskLine(line: string, statuses: readonly TaskStatus[] = DEFAULT_STATUSES): ParsedTaskLine | null {
	// A CRLF file leaves a carriage return on every split line; it is not text.
	const m = TASK_LINE.exec(line.replace(/\r$/, ""));
	if (!m) return null;
	const raw = (m[2] ?? " ").trim();
	const body = m[3] ?? "";
	const symbol = raw === "" ? " " : raw;
	const status = statusOf(statuses, symbol);
	if (status.type === "NON_TASK") return null;

	const startDate = dateField(body, "🛫");
	const scheduled = dateField(body, "⏳");
	const due = dateField(body, "📅");
	const doneDate = dateField(body, "✅");
	const recurrence = recurrenceField(body);

	return {
		status: symbol,
		statusType: status.type,
		statusName: status.name ?? "",
		completed: status.type === "DONE",
		cancelled: status.type === "CANCELLED",
		text: stripFields(body),
		startDate,
		scheduled,
		due,
		doneDate,
		recurrence,
		placement: scheduled ?? due,
		priority: priorityField(body),
	};
}

/** Build a `VaultTask` from a vault file's line. */
export function makeTask(
	file: string,
	line: number,
	raw: string,
	statuses: readonly TaskStatus[] = DEFAULT_STATUSES,
): VaultTask | null {
	const parsed = parseTaskLine(raw, statuses);
	if (!parsed || !parsed.placement) return null;
	return {
		file,
		line,
		raw,
		text: parsed.text || "(untitled task)",
		placement: parsed.placement,
		scheduled: parsed.scheduled,
		due: parsed.due,
		startDate: parsed.startDate,
		doneDate: parsed.doneDate,
		recurrence: parsed.recurrence,
		completed: parsed.completed,
		cancelled: parsed.cancelled,
		statusSymbol: parsed.status,
		statusType: parsed.statusType,
		statusName: parsed.statusName,
		priority: parsed.priority,
	};
}

/** `true` when the task's line renders as finished (DONE, CANCELLED or ✅). */
export function isDone(task: {
	completed?: boolean;
	cancelled?: boolean;
	doneDate?: string;
	statusType?: TaskStatus["type"];
}): boolean {
	if (task.doneDate) return true;
	if (task.statusType) return isDoneType(task.statusType);
	return Boolean(task.completed) || Boolean(task.cancelled);
}

/** `true` while the task is still work: `TODO` or `IN_PROGRESS`. */
export function isOpen(task: {
	completed?: boolean;
	cancelled?: boolean;
	doneDate?: string;
	statusType?: TaskStatus["type"];
}): boolean {
	if (task.statusType) return isOpenType(task.statusType);
	return !isDone(task);
}

/** The `[` + character + `]` span of a task line, as offsets into that line. */
function checkboxRange(line: string): { start: number; end: number } | null {
	const m = TASK_LINE.exec(line.replace(/\r$/, ""));
	if (!m) return null;
	const start = line.indexOf("[", m[1].length);
	const end = line.indexOf("]", start);
	if (start === -1 || end === -1) return null;
	return { start, end };
}

/**
 * Replace ONLY the checkbox character of a task line, leaving everything else
 * byte for byte as it was. `null` when the line is not a task.
 */
export function setStatusChar(line: string, symbol: string): string | null {
	const range = checkboxRange(line);
	if (!range) return null;
	const char = symbol === "" ? " " : symbol[0];
	return `${line.slice(0, range.start + 1)}${char}${line.slice(range.end)}`;
}

/** The checkbox character of a task line, or `null` when it is not one. */
export function statusChar(line: string): string | null {
	const range = checkboxRange(line);
	if (!range) return null;
	return line.slice(range.start + 1, range.end) || " ";
}

/**
 * Step a checkbox to its next status, leaving everything else untouched. The
 * cycle is the status table's own `nextStatusSymbol`, so it is the user's Tasks
 * cycle and not one Lam made up.
 */
export function toggleTaskLine(
	line: string,
	statuses: readonly TaskStatus[] = DEFAULT_STATUSES,
): string | null {
	const range = checkboxRange(line);
	if (!range) return null;
	const symbol = line.slice(range.start + 1, range.end) || " ";
	return setStatusChar(line, nextSymbol(statuses, symbol));
}
