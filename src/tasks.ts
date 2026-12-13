/** Parsing and rewriting one Obsidian Tasks line. */

import type { Priority, TaskTime, VaultTask } from "./types";
import { isValidYmd } from "./dates";
import { DEFAULT_STATUSES, isDoneType, isOpenType, nextSymbol, statusOf } from "./statuses";
import type { TaskStatus } from "./types";

const TASK_LINE = /^(\s*)([-*+]|\d+[.)])\s+\[(.|[^\]])?\]\s?(.*)$/;

const FIELD_EMOJI = ["📅", "⏳", "🛫", "✅", "❌", "➕", "🆔", "⛔", "🔁", "🔺", "⏫", "🔼", "🔽", "⏬"];

/** Obsidian Tasks' five priority emoji, strongest first. */
const PRIORITIES: { emoji: string; priority: Priority }[] = [
	{ emoji: "🔺", priority: "highest" },
	{ emoji: "⏫", priority: "high" },
	{ emoji: "🔼", priority: "medium" },
	{ emoji: "🔽", priority: "low" },
	{ emoji: "⏬", priority: "lowest" },
];

/** One clock value a task's text may start with: 24-hour, hours 0–23, minutes 00–59. */
const CLOCK = "(?:[01]?\\d|2[0-3]):[0-5]\\d";

/** A leading `HH:MM`, optionally a range — `-`, `–`, `—` or ` to ` between the two. */
const LEADING_TIME = new RegExp(`^(${CLOCK})(?:\\s*(?:-|–|—|to)\\s*(${CLOCK}))?(?=\\s|$)`);

/** The two digits each half of a clock value is written with. */
const CLOCK_PARTS = /^(\d{1,2}):(\d{2})$/;

/** One clock value as `HH:MM`, or `null` when it is not a time of day. */
function clockValue(value: string): string | null {
	const m = CLOCK_PARTS.exec(value);
	return m ? `${m[1].padStart(2, "0")}:${m[2]}` : null;
}

/** A time of day read from the START of a task's text, and the text without it.
 *  Untimed is the ordinary case, so this answers `null` for anything else. */
export function leadingTaskTime(text: string): { time: TaskTime; text: string } | null {
	const m = LEADING_TIME.exec(text);
	if (!m) return null;
	const start = clockValue(m[1]);
	if (start === null) return null;
	const end = m[2] === undefined ? null : clockValue(m[2]);
	return {
		// An end at or before the start is not a range: the task simply has a start.
		time: end !== null && end > start ? { start, end } : { start },
		text: text.slice(m[0].length).replace(/^\s+/, ""),
	};
}

interface ParsedTaskLine {
	/** Leading whitespace, kept so a line can be written back as it was found. */
	indent: string;
	/** The list marker: `-`, `*`, `+`, `1.`, `2)`. */
	marker: string;
	/** Checkbox character as written: `' '`, `x`, `-`, `/`, or a custom one. */
	status: string;
	/** What that character means — `TODO`, `IN_PROGRESS`, `DONE`, `CANCELLED`. */
	statusType: TaskStatus["type"];
	/** Its name in Tasks' settings, or "" when Lam knows none. */
	statusName: string;
	completed: boolean;
	cancelled: boolean;
	/** Description with the emoji fields gone, a leading time still on it. */
	description: string;
	/** Description with the emoji fields, the priority emoji and a leading time out. */
	text: string;
	/** The time of day the description started with, when it started with one. */
	time?: TaskTime;
	startDate?: string;
	scheduled?: string;
	due?: string;
	doneDate?: string;
	cancelledDate?: string;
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
	end: number;
	/** Where removing this field from the text stops — see `stripEnds`. */
	stripEnd: number;
	/** The value, trimmed: `2026-12-15`, or `every month on the 15th`. */
	value: string;
}

const TEXT_FIELDS = new Set(["🔁", "🆔"]);

/** The five priority emoji, which stand alone and hold no value. */
const PRIORITY_EMOJI = new Set(PRIORITIES.map((entry) => entry.emoji));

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

export function parseTaskLine(line: string, statuses: readonly TaskStatus[] = DEFAULT_STATUSES): ParsedTaskLine | null {
	// A CRLF file leaves a carriage return on every split line; it is not text.
	const m = TASK_LINE.exec(line.replace(/\r$/, ""));
	if (!m) return null;
	const raw = (m[3] ?? " ").trim();
	const body = m[4] ?? "";
	const symbol = raw === "" ? " " : raw;
	const status = statusOf(statuses, symbol);
	if (status.type === "NON_TASK") return null;

	const startDate = dateField(body, "🛫");
	const scheduled = dateField(body, "⏳");
	const due = dateField(body, "📅");
	const doneDate = dateField(body, "✅");
	const cancelledDate = dateField(body, "❌");
	const recurrence = recurrenceField(body);
	// The time is read from the start of what is left once the fields are gone,
	// so a `📅` before the text cannot be read as part of the title either.
	const description = stripFields(body);
	const timed = leadingTaskTime(description);

	return {
		indent: m[1],
		marker: m[2],
		status: symbol,
		statusType: status.type,
		statusName: status.name ?? "",
		completed: status.type === "DONE",
		cancelled: status.type === "CANCELLED",
		description,
		text: timed ? timed.text : description,
		time: timed?.time,
		startDate,
		scheduled,
		due,
		doneDate,
		cancelledDate,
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
		time: parsed.time,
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

/** The parts a task line is written back from — what `serialiseTaskLine` needs. */
export interface TaskLineParts {
	/** Leading whitespace, kept as written. */
	indent: string;
	/** The list marker: `-`, `*`, `+`, `1.`, `2)`. */
	marker: string;
	/** The checkbox character. */
	symbol: string;
	/** The description, with a leading time of day kept and no emoji fields. */
	description: string;
	priority?: Priority;
	startDate?: string;
	scheduled?: string;
	due?: string;
	doneDate?: string;
	cancelledDate?: string;
	recurrence?: string;
}

function priorityEmoji(priority: Priority | undefined): string {
	if (!priority) return "";
	const found = PRIORITIES.find((entry) => entry.priority === priority);
	return found ? found.emoji : "";
}

/** One task line, written in the order `parseTaskLine` reads it back: the
 *  description, the priority, the 🔁 rule, then the dates. */
export function serialiseTaskLine(parts: TaskLineParts): string {
	const symbol = parts.symbol === "" ? " " : parts.symbol[0];
	const out = `${parts.indent}${parts.marker} [${symbol}]`;
	const fields: string[] = [];
	if (parts.description !== "") fields.push(parts.description);
	const priority = priorityEmoji(parts.priority);
	if (priority !== "") fields.push(priority);
	if (parts.recurrence) fields.push(`🔁 ${parts.recurrence}`);
	if (parts.startDate) fields.push(`🛫 ${parts.startDate}`);
	if (parts.scheduled) fields.push(`⏳ ${parts.scheduled}`);
	if (parts.due) fields.push(`📅 ${parts.due}`);
	if (parts.doneDate) fields.push(`✅ ${parts.doneDate}`);
	if (parts.cancelledDate) fields.push(`❌ ${parts.cancelledDate}`);
	return fields.length === 0 ? out : `${out} ${fields.join(" ")}`;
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

export function toggleTaskLine(
	line: string,
	statuses: readonly TaskStatus[] = DEFAULT_STATUSES,
): string | null {
	const range = checkboxRange(line);
	if (!range) return null;
	const symbol = line.slice(range.start + 1, range.end) || " ";
	return setStatusChar(line, nextSymbol(statuses, symbol));
}
