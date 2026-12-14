/** One day of a repeating task: the finished line Lam writes for a projected
 *  occurrence, and the line it removes when that day is undone.
 *
 *  A repeating task is ONE open line; its future occurrences exist only as the
 *  rule's projections. Ticking one of those days cannot go through the Tasks
 *  plugin (that would advance the line's own date), so Lam writes a finished
 *  copy for that day above the repeating line and leaves the rule untouched.
 *  A day is undone by deleting the finished line the tap was on, wherever it sits.
 *  Undoing a completion re-opens the done repeating line and removes the next
 *  occurrence completing it wrote, so the note keeps its one open line. */

import { addDays, diffDays, isValidYmd, todayYmd } from "./dates";
import { expandOccurrences, parseRecurrence } from "./recur";
import { DEFAULT_STATUSES, isDoneType, isOpenType, statusOf } from "./statuses";
import { isDone, parseTaskLine, serialiseTaskLine } from "./tasks";
import type { TaskFormat, TaskStatus, VaultTask } from "./types";

/** The date a task repeats from: Due, else Scheduled, else Start. */
export function referenceDate(task: {
	due?: string;
	scheduled?: string;
	startDate?: string;
}): string {
	return task.due ?? task.scheduled ?? task.startDate ?? "";
}

/** A description compared across lines: trimmed, its whitespace collapsed, and
 *  without a trailing `^block-id`. What is left is case-sensitive, so two tasks
 *  differing in case are two tasks. */
export function normalisedText(text: string): string {
	return text.replace(/\s*\^[^\s]+$/, "").replace(/\s+/g, " ").trim();
}

/** The day a task's leading `HH:MM`–`HH:MM` text gives, or "" when untimed. */
function timeKey(time: { start: string; end?: string } | undefined): string {
	if (!time) return "";
	return time.end ? `${time.start}-${time.end}` : time.start;
}

/** A file + description + day, which is what one finished copy identifies. */
export function copyKey(file: string, text: string, day: string): string {
	return `${file}\u0000${normalisedText(text)}\u0000${day}`;
}

/** Every day a note already holds as its own non-repeating line. A projected
 *  occurrence of those days is not drawn: the line itself is the day's task. */
export function finishedCopyKeys(tasks: readonly VaultTask[]): Set<string> {
	const keys = new Set<string>();
	for (const task of tasks) {
		// A repeating line's own days are its projections, not copies of them.
		if (task.recurrence) continue;
		const day = referenceDate(task);
		if (!isValidYmd(day)) continue;
		keys.add(copyKey(task.file, task.text, day));
	}
	return keys;
}

export interface FinishedCopy {
	/** The repeating line as it stands in the note. */
	line: string;
	/** The day being finished — the projected occurrence's own date. */
	day: string;
	/** The day the copy is stamped with, in Tasks' `✅`/`❌` field. */
	today: string;
	/** The checkbox character to write: one of the DONE or CANCELLED statuses. */
	symbol: string;
	statuses?: readonly TaskStatus[];
	/** The notation to write in when the source line has no fields at all. */
	format?: TaskFormat | null;
}

/** The notation a rewritten line is written in: the source line's own, else the
 *  one Tasks is configured to write — the copy has to stay recognisable. */
export function writtenFormat(
	parsed: { format: TaskFormat | null },
	fallback?: TaskFormat | null,
): TaskFormat {
	return parsed.format ?? fallback ?? "emoji";
}

/** The finished copy of one day: the repeating line with its 🔁 rule gone, its
 *  dates shifted so the reference date is `day`, and no `^block-id`. */
export function finishedCopyLine(input: FinishedCopy): string | null {
	const statuses = input.statuses ?? DEFAULT_STATUSES;
	const parsed = parseTaskLine(input.line, statuses);
	if (!parsed || !parsed.recurrence) return null;
	const from = referenceDate(parsed);
	if (!isValidYmd(from) || !isValidYmd(input.day)) return null;

	const symbol = input.symbol === "" ? " " : input.symbol;
	const type = statusOf(statuses, symbol).type;
	if (!isDoneType(type)) return null;

	const shift = diffDays(from, input.day);
	const moved = (date: string | undefined): string | undefined => (date ? addDays(date, shift) : undefined);
	// `^block-id` names the repeating line, so the copy never carries one.
	const description = parsed.description.replace(/\s*\^[^\s]+$/, "").trimEnd();

	return serialiseTaskLine({
		indent: parsed.indent,
		marker: parsed.marker,
		symbol,
		description,
		priority: parsed.priority,
		startDate: moved(parsed.startDate),
		scheduled: moved(parsed.scheduled),
		due: moved(parsed.due),
		doneDate: type === "DONE" ? input.today : undefined,
		cancelledDate: type === "CANCELLED" ? input.today : undefined,
		format: writtenFormat(parsed, input.format),
	});
}

/** The copy rewritten in another finished status — the status menu on the day
 *  the copy itself is drawn. `null` when the line is not a finished, non-repeating one. */
export function rewrittenCopyLine(
	line: string,
	symbol: string,
	today: string,
	statuses: readonly TaskStatus[] = DEFAULT_STATUSES,
	format?: TaskFormat | null,
): string | null {
	const parsed = parseTaskLine(line, statuses);
	if (!parsed || parsed.recurrence) return null;
	const type = statusOf(statuses, symbol).type;
	if (!isDoneType(type)) return null;
	return serialiseTaskLine({
		indent: parsed.indent,
		marker: parsed.marker,
		symbol,
		description: parsed.description,
		priority: parsed.priority,
		startDate: parsed.startDate,
		scheduled: parsed.scheduled,
		due: parsed.due,
		doneDate: type === "DONE" ? today : undefined,
		cancelledDate: type === "CANCELLED" ? today : undefined,
		format: writtenFormat(parsed, format),
	});
}

/** `line` with a finished date stamped in its own notation, when its status is
 *  finished and it carries neither a done nor a cancelled date. */
export function stampFinished(
	line: string,
	day: string,
	statuses: readonly TaskStatus[] = DEFAULT_STATUSES,
	format?: TaskFormat | null,
): string {
	const parsed = parseTaskLine(line, statuses);
	if (!parsed || !isValidYmd(day)) return line;
	if (parsed.doneDate || parsed.cancelledDate) return line;
	const done = parsed.statusType === "DONE";
	const cancelled = parsed.statusType === "CANCELLED";
	if (!done && !cancelled) return line;
	return serialiseTaskLine({
		indent: parsed.indent,
		marker: parsed.marker,
		symbol: parsed.status,
		description: parsed.description,
		priority: parsed.priority,
		startDate: parsed.startDate,
		scheduled: parsed.scheduled,
		due: parsed.due,
		recurrence: parsed.recurrence,
		doneDate: done ? day : undefined,
		cancelledDate: cancelled ? day : undefined,
		createdDate: parsed.createdDate,
		id: parsed.id,
		dependsOn: parsed.dependsOn,
		onCompletion: parsed.onCompletion,
		format: writtenFormat(parsed, format),
	});
}

/** A rule's next date: after the current reference date, or after `day` when
 *  the rule says `when done`. `null` when the rule cannot be read. */
export function nextOccurrenceDate(
	task: { recurrence?: string; due?: string; scheduled?: string; startDate?: string },
	day: string,
): string | null {
	const rule = (task.recurrence ?? "").trim();
	const anchor = referenceDate(task);
	if (!isValidYmd(anchor) || !isValidYmd(day)) return null;
	const whenDone = /\bwhen done$/i.test(rule);
	const core = whenDone ? rule.replace(/\s*\bwhen done$/i, "").trim() : rule;
	if (parseRecurrence(core).kind === "unknown") return null;
	const from = whenDone ? day : anchor;
	const [next] = expandOccurrences(core, from, addDays(from, 366 * 5), 1);
	return next ?? null;
}

/** What undoing one completion needs: the note's lines, where the done repeating
 *  line sits, and the open status to re-open it in. */
export interface UndoRepeat {
	lines: readonly string[];
	/** The done repeating line's own index. */
	index: number;
	/** The open status written into the re-opened line. */
	symbol: string;
	statuses?: readonly TaskStatus[];
	/** The notation to write in when the re-opened line has no fields of its own. */
	format?: TaskFormat | null;
	/** Today, for a `when done` rule on a line that carries no completion date. */
	today?: string;
}

/** A rule's text compared across lines: trimmed, whitespace collapsed, case-blind. */
function ruleText(rule: string | undefined): string {
	return (rule ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** The open line that completing `index` created — directly above or below it,
 *  skipping nothing, with the same text and rule and the date the rule names next.
 *  `-1` when neither neighbour is that line. */
function successorLine(
	lines: readonly string[],
	index: number,
	text: string,
	rule: string,
	next: string,
	statuses: readonly TaskStatus[],
): number {
	for (const candidate of [index - 1, index + 1]) {
		if (candidate < 0 || candidate >= lines.length) continue;
		const other = parseTaskLine(lines[candidate], statuses);
		if (!other || !isOpenType(other.statusType)) continue;
		if (normalisedText(other.text) !== text) continue;
		if (ruleText(other.recurrence) !== rule) continue;
		if (referenceDate(other) !== next) continue;
		return candidate;
	}
	return -1;
}

/** Undo a completion: the done repeating line is re-opened without its finished
 *  date, in its own notation, and the next occurrence completing it wrote beside it
 *  is thrown away — undoing must not leave two open repeating lines. `null` when the
 *  line is not a finished repeating one. */
export function undoCompletedRepeat(input: UndoRepeat): string[] | null {
	const statuses = input.statuses ?? DEFAULT_STATUSES;
	const lines = [...input.lines];
	const line = lines[input.index];
	if (line === undefined) return null;
	const parsed = parseTaskLine(line, statuses);
	if (!parsed || !parsed.recurrence || !isDoneType(parsed.statusType)) return null;

	const from = parsed.doneDate ?? parsed.cancelledDate ?? input.today ?? todayYmd();
	const next = nextOccurrenceDate(parsed, from);
	const successor =
		next === null ? -1 : successorLine(lines, input.index, normalisedText(parsed.text), ruleText(parsed.recurrence), next, statuses);
	if (successor >= 0) lines.splice(successor, 1);
	// A successor above the line moves the line up by one.
	const at = successor >= 0 && successor < input.index ? input.index - 1 : input.index;
	lines[at] = serialiseTaskLine({
		indent: parsed.indent,
		marker: parsed.marker,
		symbol: input.symbol === "" ? " " : input.symbol,
		description: parsed.description,
		priority: parsed.priority,
		startDate: parsed.startDate,
		scheduled: parsed.scheduled,
		due: parsed.due,
		recurrence: parsed.recurrence,
		createdDate: parsed.createdDate,
		id: parsed.id,
		dependsOn: parsed.dependsOn,
		onCompletion: parsed.onCompletion,
		format: writtenFormat(parsed, input.format),
	});
	return lines;
}

/** What Lam has to write where a ticked occurrence was. */
export interface CompletedRepeat {
	/** True when the rule could not be read, so no line was invented. */
	unparsed: boolean;
	/** The lines to write in the task line's place; empty means "leave it". */
	lines: string[];
}

export interface CompleteRepeat {
	/** What the toggle returned: the done line, and a new one when Tasks wrote it. */
	result: string;
	/** The line Lam parsed before handing it over — it carries the rule. */
	source: string;
	/** The day the occurrence was ticked on, stamped on the done line. */
	day: string;
	/** Tasks' `recurrenceOnNextLine`: true puts the new line below the done one. */
	nextLineBelow: boolean;
	statuses?: readonly TaskStatus[];
	/** The notation to use when the source line carries no fields of its own. */
	format?: TaskFormat | null;
}

/** A repeating task always gets its next occurrence. Tasks writes one only when
 *  its configured format matches the line's notation; when it did not, Lam
 *  writes the done stamp and the next open line itself. */
export function completeRepeatingTask(input: CompleteRepeat): CompletedRepeat {
	const statuses = input.statuses ?? DEFAULT_STATUSES;
	const parsed = parseTaskLine(input.source, statuses);
	if (!parsed || !parsed.recurrence) return { unparsed: false, lines: [] };

	const written = input.result.split("\n");
	const text = normalisedText(parsed.text);
	const time = timeKey(parsed.time);
	const tasksDidIt = written.some((line) => {
		const other = parseTaskLine(line, statuses);
		if (!other || !isOpenType(other.statusType)) return false;
		return normalisedText(other.text) === text && timeKey(other.time) === time;
	});
	if (tasksDidIt) return { unparsed: false, lines: [] };

	const next = nextOccurrenceDate(parsed, input.day);
	if (next === null) return { unparsed: true, lines: [] };

	const format = writtenFormat(parsed, input.format);
	const [first, ...rest] = written;
	const done = stampFinished(first, input.day, statuses, format);
	const shift = diffDays(referenceDate(parsed), next);
	const moved = (date: string | undefined): string | undefined => (date ? addDays(date, shift) : undefined);
	const open = serialiseTaskLine({
		indent: parsed.indent,
		marker: parsed.marker,
		// The occurrence repeats in the status the ticked line was in.
		symbol: parsed.status,
		description: parsed.description,
		priority: parsed.priority,
		recurrence: parsed.recurrence,
		createdDate: parsed.createdDate,
		id: parsed.id,
		dependsOn: parsed.dependsOn,
		onCompletion: parsed.onCompletion,
		startDate: moved(parsed.startDate),
		scheduled: moved(parsed.scheduled),
		due: moved(parsed.due),
		format,
	});
	return { unparsed: false, lines: input.nextLineBelow ? [done, ...rest, open] : [open, done, ...rest] };
}

/** The line the day's copy sits on: a finished, non-repeating line in the note
 *  with the same description and time of day and the same reference date, the
 *  nearest one above OR below the repeating line. `-1` when the note holds none. */
export function findFinishedCopy(
	lines: readonly string[],
	parentIndex: number,
	day: string,
	statuses: readonly TaskStatus[] = DEFAULT_STATUSES,
): number {
	const parent = parentIndex >= 0 && parentIndex < lines.length ? parseTaskLine(lines[parentIndex], statuses) : null;
	if (!parent || !parent.recurrence) return -1;
	const text = normalisedText(parent.text);
	const time = timeKey(parent.time);
	const isCopyOf = (index: number): boolean => {
		const parsed = parseTaskLine(lines[index], statuses);
		if (!parsed || parsed.recurrence) return false;
		if (!isDone({ statusType: parsed.statusType, doneDate: parsed.doneDate })) return false;
		if (normalisedText(parsed.text) !== text) return false;
		if (timeKey(parsed.time) !== time) return false;
		return referenceDate(parsed) === day;
	};
	// Nearest first, either side: a copy the note holds below the line counts too.
	for (let distance = 1; distance < lines.length; distance++) {
		const above = parentIndex - distance;
		if (above >= 0 && isCopyOf(above)) return above;
		const below = parentIndex + distance;
		if (below < lines.length && isCopyOf(below)) return below;
	}
	return -1;
}

/** True when `day` is one of a repeating task's projected occurrences rather than
 *  the day the line itself is drawn on (`placement`, or today when it is overdue). */
export function isProjectedDay(
	task: { recurrence?: string; placement?: string },
	day: string,
): boolean {
	if (!task.recurrence) return false;
	return day !== task.placement;
}

/** The repeating line a finished copy belongs to, or `null` when the line is an
 *  ordinary task. The copy's day has to be one that line's rule reaches. */
export function repeatingParent(tasks: readonly VaultTask[], copy: VaultTask): VaultTask | null {
	if (copy.recurrence) return null;
	const day = referenceDate(copy);
	if (!isValidYmd(day)) return null;
	const text = normalisedText(copy.text);
	const time = timeKey(copy.time);

	let best: VaultTask | null = null;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (const task of tasks) {
		if (task.file !== copy.file || !task.recurrence) continue;
		if (normalisedText(task.text) !== text || timeKey(task.time) !== time) continue;
		const from = referenceDate(task);
		if (!isValidYmd(from)) continue;
		// The copy may sit on a projected day, or on the day the line has since reached.
		if (day !== from && !expandOccurrences(task.recurrence, from, day, 400).includes(day)) continue;
		const distance = Math.abs(task.line - copy.line);
		if (distance < bestDistance) {
			best = task;
			bestDistance = distance;
		}
	}
	return best;
}

/** Where a task's line is now: at its stored line when the text still matches,
 *  else at the nearest line carrying exactly that text, else `-1`. */
export function locateTaskLine(lines: readonly string[], line: number, raw: string): number {
	if (line >= 0 && line < lines.length && lines[line] === raw) return line;
	let best = -1;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (let index = 0; index < lines.length; index++) {
		if (lines[index] !== raw) continue;
		const distance = Math.abs(index - line);
		if (distance < bestDistance) {
			best = index;
			bestDistance = distance;
		}
	}
	return best;
}

/** True when a status character is one the day write cannot use: a TODO or
 *  IN_PROGRESS one means "open", which is a removal rather than a copy. */
export function isOpenSymbol(statuses: readonly TaskStatus[], symbol: string): boolean {
	return isOpenType(statusOf(statuses, symbol).type);
}

/** The note's lines with the tapped finished line removed: that line itself, at its
 *  stored position and text — never a copy searched for near another line. `null`
 *  when the note no longer holds it. */
export function removeTappedLine(lines: readonly string[], task: { line: number; raw: string }): string[] | null {
	const index = locateTaskLine(lines, task.line, task.raw);
	if (index < 0) return null;
	const out = [...lines];
	out.splice(index, 1);
	return out;
}
