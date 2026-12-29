/** Parsing and rewriting one Obsidian Tasks line. */

import type { Priority, TaskFormat, TaskTime, TaskTimeKind, VaultTask } from "./types";
import { readIcon } from "./icon";
import { addDays, isValidYmd } from "./dates";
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

/** A leading `start`, `end` or `due` keyword, case-insensitive, before one time. */
const LEADING_TIME_KEYWORD = /^(start|end|due)\s+/i;

/** The two digits each half of a clock value is written with. */
const CLOCK_PARTS = /^(\d{1,2}):(\d{2})$/;

/** One clock value as `HH:MM`, or `null` when it is not a time of day. */
function clockValue(value: string): string | null {
	const m = CLOCK_PARTS.exec(value);
	return m ? `${m[1].padStart(2, "0")}:${m[2]}` : null;
}

/** The longest a range that passes midnight may be, in minutes: past it `9:30-1:15`
 *  is a slip of the pen, and the task simply has a start. */
const OVERNIGHT_MAX = 12 * 60;

/** True when two clock values make a range, the end on the next day if need be. */
function isTaskRange(start: string, end: string): boolean {
	if (end > start) return true;
	const minutes = (value: string): number => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
	return end < start && 24 * 60 - minutes(start) + minutes(end) <= OVERNIGHT_MAX;
}

/** The day a task's range ends on: its own, or the next when it passes midnight. */
export function taskEndDay(day: string, time: TaskTime): string {
	return time.end !== undefined && time.end < time.start ? addDays(day, 1) : day;
}

/** A time of day read from the START of a task's text, and the text without it.
 *  Untimed is the ordinary case, so this answers `null` for anything else. */
export function leadingTaskTime(text: string): { time: TaskTime; text: string } | null {
	// `start 9:30` names what the time means; a keyword before a range is ignored.
	const keyword = LEADING_TIME_KEYWORD.exec(text);
	const body = keyword ? text.slice(keyword[0].length) : text;
	const m = LEADING_TIME.exec(body);
	if (!m) return null;
	const start = clockValue(m[1]);
	if (start === null) return null;
	const endText = m[2];
	const end = endText === undefined ? null : clockValue(endText);
	// The keyword names a single time; before a range it is ignored, as now.
	const kind = keyword && endText === undefined ? (keyword[1].toLowerCase() as TaskTimeKind) : null;
	return {
		time: end !== null && isTaskRange(start, end) ? { start, end } : kind !== null ? { start, kind } : { start },
		text: body.slice(m[0].length).replace(/^\s+/, ""),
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
	/** Description with the fields gone, a leading time still on it. */
	description: string;
	/** Description with the fields and a leading time out. */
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
	/** The notation the line's fields are written in, or `null` when it has none. */
	format: TaskFormat | null;
	createdDate?: string;
	id?: string;
	dependsOn?: string;
	onCompletion?: string;
	/** The task's own emoji, from its `[icon:: …]` field. */
	icon?: string;
}

/** A field name Lam reads, whichever notation writes it. */
type FieldName =
	| "due"
	| "scheduled"
	| "start"
	| "created"
	| "completion"
	| "cancelled"
	| "repeat"
	| "priority"
	| "id"
	| "dependsOn"
	| "onCompletion"
	| "icon";

/** One field found on a line, in either notation, as offsets into the body. */
interface FieldMark {
	field: FieldName;
	notation: TaskFormat;
	/** Offset of the field's opening: the emoji, or the `[`/`(`. */
	start: number;
	/** Where removing this field from the text stops. */
	stripEnd: number;
	/** The value, trimmed: `2026-12-15`, or `every month on the 15th`. */
	value: string;
}

/** The emoji fields, and the name each stands for. */
const EMOJI_FIELDS: Record<string, FieldName> = {
	"📅": "due",
	"⏳": "scheduled",
	"🛫": "start",
	"➕": "created",
	"✅": "completion",
	"❌": "cancelled",
	"🔁": "repeat",
	"🆔": "id",
	"⛔": "dependsOn",
};

/** The Dataview field names Tasks reads and writes, exactly as it spells them. */
const DATAVIEW_FIELDS: Record<string, FieldName> = {
	due: "due",
	scheduled: "scheduled",
	start: "start",
	created: "created",
	completion: "completion",
	cancelled: "cancelled",
	repeat: "repeat",
	priority: "priority",
	id: "id",
	dependsOn: "dependsOn",
	onCompletion: "onCompletion",
	// Lam's own field, not Tasks': the emoji this task wears. It is written in the
	// Dataview style in both notations, so this map is what reads it everywhere.
	icon: "icon",
};

/** Fields whose value is free text: removing one takes its whole value with it. */
const TEXT_FIELDS = new Set<FieldName>(["repeat", "id", "dependsOn", "onCompletion"]);

/** A `[key:: value]` field. The key is exact: an unknown one stays in the title. */
const DATAVIEW_SQUARE = /\[([A-Za-z][\w-]*)::\s*([^\]]*)\]/g;

/** A `(key:: value)` field — the other notation Tasks reads. */
const DATAVIEW_ROUND = /\(([A-Za-z][\w-]*)::\s*([^)]*)\)/g;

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

/** Every `[key:: value]` and `(key:: value)` field whose key Tasks knows. */
function dataviewMarks(body: string): FieldMark[] {
	const marks: FieldMark[] = [];
	for (const pattern of [DATAVIEW_SQUARE, DATAVIEW_ROUND]) {
		pattern.lastIndex = 0;
		let match = pattern.exec(body);
		while (match !== null) {
			const field = DATAVIEW_FIELDS[match[1]];
			// `[[a:: b]]` and `![[embed]]` are links, not fields.
			const before = match.index > 0 ? body[match.index - 1] : "";
			if (field !== undefined && before !== "[" && before !== "!") {
				marks.push({
					field,
					notation: "dataview",
					start: match.index,
					stripEnd: match.index + match[0].length,
					value: match[2].trim(),
				});
			}
			match = pattern.exec(body);
		}
	}
	return marks;
}

/** Every emoji field, its value bounded by the next field whichever notation that is. */
function emojiMarks(body: string, others: readonly FieldMark[]): FieldMark[] {
	const found: { emoji: string; start: number }[] = [];
	for (const emoji of FIELD_EMOJI) {
		let at = body.indexOf(emoji);
		while (at !== -1) {
			found.push({ emoji, start: at });
			at = body.indexOf(emoji, at + emoji.length);
		}
	}
	if (found.length === 0) return [];
	found.sort((a, b) => a.start - b.start);

	const starts = [...found.map((entry) => entry.start), ...others.map((mark) => mark.start)].sort((a, b) => a - b);
	const marks: FieldMark[] = [];
	for (const { emoji, start } of found) {
		const field = EMOJI_FIELDS[emoji];
		const end = start + emoji.length;
		if (field === undefined) {
			// A priority emoji is a field of its own: it takes no value.
			marks.push({ field: "priority", notation: "emoji", start, stripEnd: end, value: emoji });
			continue;
		}
		const limit = starts.find((position) => position > start) ?? body.length;
		const value = valueEnd(body, end, limit);
		const stripEnd = TEXT_FIELDS.has(field) ? value : leadingDateEnd(body, end, value);
		marks.push({ field, notation: "emoji", start, stripEnd, value: body.slice(end, value).trim() });
	}
	return marks;
}

/** Where a date field's removal stops: after its `YYYY-MM-DD`, so the words
 *  that follow it stay in the description. */
function leadingDateEnd(body: string, from: number, limit: number): number {
	const date = /^\s*(\d{4}-\d{2}-\d{2})/.exec(body.slice(from, limit));
	return date ? from + date[0].length : from;
}

/** Both notations' fields, in the order they appear on the line. */
function fieldMarks(body: string): FieldMark[] {
	const dataview = dataviewMarks(body);
	return [...emojiMarks(body, dataview), ...dataview].sort((a, b) => a.start - b.start);
}

/** The first occurrence of one field on the line — either notation, first wins. */
function fieldValue(marks: readonly FieldMark[], field: FieldName): string | undefined {
	const mark = marks.find((candidate) => candidate.field === field);
	if (!mark || mark.value === "") return undefined;
	return mark.value;
}

/** A field holding one `YYYY-MM-DD` date, or `undefined` when it holds none. */
function dateField(marks: readonly FieldMark[], field: FieldName): string | undefined {
	const value = fieldValue(marks, field);
	if (value === undefined) return undefined;
	const match = /^(\d{4}-\d{2}-\d{2})/.exec(value);
	if (!match) return undefined;
	return isValidYmd(match[1]) ? match[1] : undefined;
}

/** One of Tasks' five words — `none` is the absence of a priority, as is any
 *  word Lam does not know. */
function readPriority(value: string): Priority | undefined {
	const word = value.trim().toLowerCase();
	return PRIORITIES.find((entry) => entry.priority === word)?.priority;
}

/** The strongest priority emoji on the line — Tasks' own rule — unless a
 *  Dataview field comes first, which then wins as every field does. */
function priorityField(marks: readonly FieldMark[]): Priority | undefined {
	const candidates = marks.filter((mark) => mark.field === "priority");
	const first = candidates[0];
	if (!first) return undefined;
	if (first.notation === "dataview") return readPriority(first.value);
	let strongest: Priority | undefined;
	for (const { emoji, priority } of PRIORITIES) {
		if (candidates.some((mark) => mark.value === emoji)) {
			strongest = priority;
			break;
		}
	}
	return strongest;
}

/** Removes every recognised field (and its value) from the description. */
function stripFields(text: string, marks = fieldMarks(text)): string {
	let out = "";
	let cursor = 0;
	for (const mark of marks) {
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

	const marks = fieldMarks(body);
	const startDate = dateField(marks, "start");
	const scheduled = dateField(marks, "scheduled");
	const due = dateField(marks, "due");
	const doneDate = dateField(marks, "completion");
	const cancelledDate = dateField(marks, "cancelled");
	const recurrence = fieldValue(marks, "repeat");
	// The time is read from the start of what is left once the fields are gone,
	// so a `📅` before the text cannot be read as part of the title either.
	const description = stripFields(body, marks);
	const timed = leadingTaskTime(description);
	// The icon field is Lam's own and is written the same way in both notations, so
	// it never decides which notation a line is rewritten in.
	const format = marks.some((mark) => mark.notation === "dataview" && mark.field !== "icon")
		? "dataview"
		: marks.length > 0
			? "emoji"
			: null;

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
		priority: priorityField(marks),
		format,
		createdDate: dateField(marks, "created"),
		id: fieldValue(marks, "id"),
		dependsOn: fieldValue(marks, "dependsOn"),
		onCompletion: fieldValue(marks, "onCompletion"),
		icon: readIcon(fieldValue(marks, "icon")),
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
		format: parsed.format,
		icon: parsed.icon,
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
	/** The description, with a leading time of day kept and no fields on it. */
	description: string;
	priority?: Priority;
	startDate?: string;
	scheduled?: string;
	due?: string;
	doneDate?: string;
	cancelledDate?: string;
	recurrence?: string;
	createdDate?: string;
	id?: string;
	dependsOn?: string;
	onCompletion?: string;
	/** The task's emoji: written as an `[icon:: …]` field whichever notation this is. */
	icon?: string;
	/** The notation to write in; emoji unless the line says Dataview. */
	format?: TaskFormat | null;
}

function priorityEmoji(priority: Priority | undefined): string {
	if (!priority) return "";
	const found = PRIORITIES.find((entry) => entry.priority === priority);
	return found ? found.emoji : "";
}

/** The emoji notation: the priority, the 🔁 rule, then the dates. */
function emojiFields(parts: TaskLineParts): string[] {
	const fields: string[] = [];
	const priority = priorityEmoji(parts.priority);
	if (priority !== "") fields.push(priority);
	if (parts.recurrence) fields.push(`🔁 ${parts.recurrence}`);
	if (parts.createdDate) fields.push(`➕ ${parts.createdDate}`);
	if (parts.startDate) fields.push(`🛫 ${parts.startDate}`);
	if (parts.scheduled) fields.push(`⏳ ${parts.scheduled}`);
	if (parts.due) fields.push(`📅 ${parts.due}`);
	if (parts.doneDate) fields.push(`✅ ${parts.doneDate}`);
	if (parts.cancelledDate) fields.push(`❌ ${parts.cancelledDate}`);
	if (parts.id) fields.push(`🆔 ${parts.id}`);
	if (parts.dependsOn) fields.push(`⛔ ${parts.dependsOn}`);
	if (parts.icon) fields.push(`[icon:: ${parts.icon}]`);
	return fields;
}

/** The Dataview notation, in the order Tasks' own writer uses. */
function dataviewFields(parts: TaskLineParts): string[] {
	const pair = (key: string, value: string | undefined): string | undefined =>
		value === undefined ? undefined : `[${key}:: ${value}]`;
	return [
		pair("priority", parts.priority),
		pair("repeat", parts.recurrence),
		pair("onCompletion", parts.onCompletion),
		pair("created", parts.createdDate),
		pair("start", parts.startDate),
		pair("scheduled", parts.scheduled),
		pair("due", parts.due),
		pair("cancelled", parts.cancelledDate),
		pair("completion", parts.doneDate),
		pair("id", parts.id),
		pair("dependsOn", parts.dependsOn),
		pair("icon", parts.icon),
	].filter((field): field is string => field !== undefined);
}

/** One task line, written so `parseTaskLine` reads it back the same way. */
export function serialiseTaskLine(parts: TaskLineParts): string {
	const symbol = parts.symbol === "" ? " " : parts.symbol[0];
	const out = `${parts.indent}${parts.marker} [${symbol}]`;
	const prefix = parts.description === "" ? "" : ` ${parts.description}`;
	if (parts.format !== "dataview") {
		const fields = emojiFields(parts);
		return fields.length === 0 ? `${out}${prefix}` : `${out}${prefix} ${fields.join(" ")}`;
	}
	// Tasks writes two spaces between the text and its first Dataview field, and
	// two between every field after it.
	const fields = dataviewFields(parts);
	if (fields.length === 0) return `${out}${prefix}`;
	return `${out}${prefix}${prefix === "" ? " " : "  "}${fields.join("  ")}`;
}

/** The `[icon:: …]` field on a line, either bracket style, with the space before it. */
const ICON_FIELD = / ?\[icon::[^\]]*\]| ?\(icon::[^)]*\)/g;

/** One task line with its emoji set — or cleared, when `icon` is empty — and every
 *  other character left as it was. The field goes last, spaced as its notation spaces
 *  fields; `null` when the line is not a task. */
export function withTaskIcon(
	line: string,
	icon: string,
	statuses: readonly TaskStatus[] = DEFAULT_STATUSES,
): string | null {
	const parsed = parseTaskLine(line, statuses);
	if (!parsed) return null;
	const without = line.replace(ICON_FIELD, "").replace(/\s+$/, "");
	const value = readIcon(icon);
	if (value === undefined) return without;
	// Tasks writes two spaces before a Dataview field and one between emoji fields.
	return `${without}${parsed.format === "dataview" ? "  " : " "}[icon:: ${value}]`;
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
