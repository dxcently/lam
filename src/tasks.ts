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
 * EVERY field's value ends at the next field emoji, whatever the order of the
 * fields on the line, and at a trailing `#tag` / `^block-id` — never at the end
 * of the line (0.6.12). Tasks' own field order puts the 🔁 rule BEFORE the
 * dates, so the old "run to the end of the line" rule gave `🔁` the value
 * `every month on the 15th 📅 2026-12-15 #home`: the rule read as unknown (the
 * task never repeated) and `every week on Monday, Wednesday` only matched its
 * first weekday. The tags stay in the task's TEXT, which is what search reads.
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

/**
 * Every emoji that OPENS a field — the five Lam reads (🛫 start, ⏳ scheduled,
 * 📅 due, ✅ done, 🔁 recurrence) plus the four it does not (➕ created,
 * ❌ cancelled, 🆔 depends-on, ⛔ on-hold) and the five priority emoji — because a
 * field's value ends at the next one of these, whichever field comes first
 * (0.6.12).
 */
const FIELD_EMOJI = ["📅", "⏳", "🛫", "✅", "❌", "➕", "🆔", "⛔", "🔁", "🔺", "⏫", "🔼", "🔽", "⏬"];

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

/** One emoji field marker found on a line, as offsets into the line's body. */
interface FieldMark {
	emoji: string;
	/** Offset of the emoji itself. */
	start: number;
	/**
	 * Where this field's VALUE ends: the start of the next field emoji, or of a
	 * trailing `#tag` / `^block-id` — never the end of the line, unless the field
	 * really is the last thing on it (0.6.12).
	 */
	end: number;
	/** Where removing this field from the text stops — see `stripEnds`. */
	stripEnd: number;
	/** The value, trimmed: `2026-12-15`, or `every month on the 15th`. */
	value: string;
}

/**
 * Fields whose value is free text, so all of it belongs to the field: a `🔁` rule
 * and a `🆔` depends-on id. Every other field holds a date, and only the date is
 * the field's — text after it on the same line is the task's own.
 */
const TEXT_FIELDS = new Set(["🔁", "🆔"]);

/** The five priority emoji, which stand alone and hold no value. */
const PRIORITY_EMOJI = new Set(PRIORITIES.map((entry) => entry.emoji));

/**
 * Where a field's value stops, walking back over any trailing `#tag` and
 * `^block-id` tokens: they belong to the task, not to the field, and the task's
 * text keeps them (search matches them).
 */
function valueEnd(body: string, from: number, limit: number): number {
	let end = limit;
	for (;;) {
		const value = body.slice(from, end);
		const match = /(?:^|\s)(?:#[^\s#]+|\^\S+)\s*$/.exec(value);
		if (!match) return end;
		// `match.index` is the whitespace before the token, or 0 when the value IS it.
		end = from + match.index;
	}
}

/**
 * Every emoji field on a line, in the order they appear, with the span each one
 * owns. A value ends at the NEXT field emoji whatever its order, so the normal
 * Obsidian Tasks line — the `🔁` rule BEFORE the dates — reads its rule as
 * `every month on the 15th` rather than swallowing `📅 2026-12-15 #home` (0.6.12).
 *
 * A priority emoji is a field with no value of its own, so its span is the emoji
 * alone: what follows it is the task's text, not a priority.
 */
function fieldMarks(body: string): FieldMark[] {
	const marks: FieldMark[] = [];
	for (const emoji of FIELD_EMOJI) {
		let at = body.indexOf(emoji);
		while (at !== -1) {
			marks.push({ emoji, start: at, end: at + emoji.length, stripEnd: at + emoji.length, value: "" });
			at = body.indexOf(emoji, at + emoji.length);
		}
	}
	if (marks.length === 0) return marks;
	marks.sort((a, b) => a.start - b.start);

	for (let index = 0; index < marks.length; index++) {
		const mark = marks[index];
		const next = marks[index + 1];
		// A priority emoji takes no value; it only ends the previous field's.
		if (PRIORITY_EMOJI.has(mark.emoji)) continue;
		const limit = next ? next.start : body.length;
		const valueFrom = mark.start + mark.emoji.length;
		mark.end = valueEnd(body, valueFrom, limit);
		mark.value = body.slice(valueFrom, mark.end).trim();

		if (TEXT_FIELDS.has(mark.emoji)) {
			mark.stripEnd = mark.end;
		} else {
			// A date field owns its date and nothing else, so "about the deck" after
			// it stays in the description.
			const date = /^\s*(\d{4}-\d{2}-\d{2})/.exec(body.slice(valueFrom, mark.end));
			mark.stripEnd = date ? valueFrom + date[0].length : valueFrom;
		}
	}
	return marks;
}

/** The value of one emoji field, bounded by the next field and any trailing tag. */
function fieldValue(body: string, emoji: string): string | undefined {
	const mark = fieldMarks(body).find((candidate) => candidate.emoji === emoji);
	if (!mark || mark.value === "") return undefined;
	return mark.value;
}

/** A field holding one `YYYY-MM-DD` date, or `undefined` when it holds none. */
function dateField(body: string, emoji: string): string | undefined {
	const value = fieldValue(body, emoji);
	if (value === undefined) return undefined;
	const match = /^(\d{4}-\d{2}-\d{2})/.exec(value);
	if (!match) return undefined;
	return isValidYmd(match[1]) ? match[1] : undefined;
}

function recurrenceField(body: string): string | undefined {
	return fieldValue(body, "🔁");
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
	let out = "";
	let cursor = 0;
	for (const mark of fieldMarks(text)) {
		out += text.slice(cursor, mark.start);
		cursor = mark.stripEnd;
	}
	out += text.slice(cursor);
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
