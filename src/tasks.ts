/**
 * Parsing of Obsidian Tasks lines.
 *
 * A task is a list item with a checkbox:
 *
 *   - [ ] Buy milk 📅 2026-01-12 ⏳ 2026-01-10 🔁 every week
 *
 * Only the emoji fields Tasks writes are read: 🛫 start, ⏳ scheduled,
 * 📅 due, ✅ done and 🔁 recurrence. The task is placed on ⏳ when present,
 * otherwise on 📅; a line carrying neither is not a calendar task and is
 * ignored. `[x]`, a ✅ field and the cancelled `[-]` state all mean done.
 *
 * Pure — it never touches the vault, so the parser is directly testable.
 */

import type { VaultTask } from "./types";
import { isValidYmd } from "./dates";

const TASK_LINE = /^(\s*)(?:[-*+]|\d+[.)])\s+\[(.|[^\]])?\]\s?(.*)$/;

const FIELDS: { emoji: string; key: "start" | "scheduled" | "due" | "done" | "recurrence" }[] = [
	{ emoji: "🛫", key: "start" },
	{ emoji: "⏳", key: "scheduled" },
	{ emoji: "📅", key: "due" },
	{ emoji: "✅", key: "done" },
	{ emoji: "🔁", key: "recurrence" },
];

export interface ParsedTaskLine {
	/** Checkbox state character: `' '`, `x`, `-`, `/`, … */
	status: string;
	completed: boolean;
	cancelled: boolean;
	/** Description with the emoji fields stripped out. */
	text: string;
	startDate?: string;
	scheduled?: string;
	due?: string;
	doneDate?: string;
	recurrence?: string;
	/** `⏳` when present, else `📅`; `undefined` when the task has neither. */
	placement?: string;
}

function dateField(text: string, emoji: string): string | undefined {
	const escaped = emoji.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const m = new RegExp(`${escaped}\\s*(\\d{4}-\\d{2}-\\d{2})`).exec(text);
	if (!m) return undefined;
	return isValidYmd(m[1]) ? m[1] : undefined;
}

function recurrenceField(text: string): string | undefined {
	const idx = text.indexOf("🔁");
	if (idx === -1) return undefined;
	const value = text.slice(idx + 2).trim();
	return value === "" ? undefined : value;
}

/** Removes every recognised emoji field (and its value) from the description. */
function stripFields(text: string): string {
	let out = text;
	for (const { emoji, key } of FIELDS) {
		const escaped = emoji.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const value =
			key === "recurrence" ? `${escaped}\\s*[^\\n]*$` : `${escaped}\\s*(\\d{4}-\\d{2}-\\d{2})`;
		out = out.replace(new RegExp(value, "g"), " ");
	}
	return out.replace(/\s{2,}/g, " ").trim();
}

/**
 * Parse one markdown line. Returns `null` when the line is not a task, and
 * `placement: undefined` when it is a task without a date.
 */
export function parseTaskLine(line: string): ParsedTaskLine | null {
	// A CRLF file leaves a carriage return on every split line; it is not text.
	const m = TASK_LINE.exec(line.replace(/\r$/, ""));
	if (!m) return null;
	const status = (m[2] ?? " ").trim();
	const body = m[3] ?? "";

	const startDate = dateField(body, "🛫");
	const scheduled = dateField(body, "⏳");
	const due = dateField(body, "📅");
	const doneDate = dateField(body, "✅");
	const recurrence = recurrenceField(body);
	const statusChar = status === "" ? " " : status;
	const completed = statusChar.toLowerCase() === "x";
	const cancelled = statusChar === "-";

	return {
		status: statusChar,
		completed,
		cancelled,
		text: stripFields(body),
		startDate,
		scheduled,
		due,
		doneDate,
		recurrence,
		placement: scheduled ?? due,
	};
}

/** Build a `VaultTask` from a vault file's line. */
export function makeTask(file: string, line: number, raw: string): VaultTask | null {
	const parsed = parseTaskLine(raw);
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
	};
}

/** `true` when the task's line renders as finished (checked, ✅ or cancelled). */
export function isDone(task: { completed: boolean; cancelled: boolean; doneDate?: string }): boolean {
	return task.completed || task.cancelled || Boolean(task.doneDate);
}

/**
 * Toggle a checkbox in a line, leaving everything else untouched.
 * `[ ]` ↔ `[x]`; any other state (`[-]`, `[/]`) becomes `[x]`.
 */
export function toggleTaskLine(line: string): string | null {
	const m = TASK_LINE.exec(line);
	if (!m) return null;
	const status = (m[2] ?? " ").trim();
	const next = status.toLowerCase() === "x" ? " " : "x";
	const checkboxStart = line.indexOf("[", m[1].length);
	const checkboxEnd = line.indexOf("]", checkboxStart);
	if (checkboxStart === -1 || checkboxEnd === -1) return null;
	return `${line.slice(0, checkboxStart + 1)}${next}${line.slice(checkboxEnd)}`;
}
