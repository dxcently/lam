/** The vault's dated open tasks, as the VEVENTs a publish round sends: all-day,
 *  or timed when the task's text starts with a time. */

import ICAL from "ical.js";
import { isValidYmd, parseLocalDateTime } from "./dates";
import { noteUri, OWN_PRODID, contentHash } from "./own";
import { parseRecurrence, type RecurRule } from "./recur";
import { isDone, taskEndDay } from "./tasks";
import type { TaskTime, VaultTask } from "./types";

/** The `UID` prefix of every resource this module publishes. */
export const TASK_UID_PREFIX = "lam-task-";

/** The property that says "Lam published this from a task", not an event. */
const TASK_PROPERTY = "x-lam-task";

/** The category every published task carries. */
const TASKS_CATEGORY = "Tasks";

/** One resource to publish: its UID, its body and the hash the diff compares. */
interface TaskEvent {
	uid: string;
	/** Fingerprint of the body, so an unchanged task is never sent again. */
	hash: string;
	body: string;
}

const TAG = /#[^\s#,.;:!?()[\]{}]+/gu;

/** The `#tags` of a task's text, in the order they are written, without the `#`. */
export function taskTags(text: string): string[] {
	const out: string[] = [];
	for (const match of text.matchAll(TAG)) {
		const tag = match[0].slice(1);
		if (tag !== "" && !out.includes(tag)) out.push(tag);
	}
	return out;
}

/** The task's text without its tags — what goes in `SUMMARY`. */
export function taskSummary(text: string): string {
	let stripped = text;
	for (const tag of taskTags(text)) stripped = stripped.split(`#${tag}`).join(" ");
	stripped = stripped.replace(/\s{2,}/g, " ").trim();
	return stripped === "" ? "(untitled task)" : stripped;
}

/** A short, stable fingerprint of one task line's identity. */
function shortHash(key: string): string {
	let hash = 0x811c9dc5;
	for (let index = 0; index < key.length; index++) {
		hash ^= key.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash.toString(36).padStart(7, "0");
}

export function taskUidStem(file: string, text: string): string {
	return `${TASK_UID_PREFIX}${shortHash(`${file}\u0000${text.replace(/\s+/g, " ").trim()}`)}`;
}

/** ISO weekday numbers as `RRULE`'s two-letter codes, Monday first. */
const WEEKDAY_CODES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

export function rruleOf(recurrence?: string): string {
	if (!recurrence) return "";
	const rule: RecurRule = parseRecurrence(recurrence);
	let freq: string;
	switch (rule.kind) {
		case "daily":
			freq = "FREQ=DAILY";
			break;
		case "weekly":
			freq = "FREQ=WEEKLY";
			break;
		case "monthly":
			freq = "FREQ=MONTHLY";
			break;
		case "yearly":
			freq = "FREQ=YEARLY";
			break;
		default:
			return "";
	}
	const parts = [freq];
	if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
	if (rule.kind === "weekly" && rule.weekdays.length > 0) {
		const days = [...rule.weekdays].sort((a, b) => a - b).map((day) => WEEKDAY_CODES[day - 1]);
		parts.push(`BYDAY=${days.join(",")}`);
	}
	if (rule.kind === "monthly" && rule.monthDays.length > 0) {
		const days = rule.monthDays.map((day) => (day === "last" ? "-1" : String(day)));
		parts.push(`BYMONTHDAY=${days.join(",")}`);
	}
	return parts.join(";");
}

/** A time on a day, written the way every timed own event is: `own.ts` turns a
 *  local `YYYY-MM-DDTHH:mm` into the UTC value ical.js then writes. */
function localTime(day: string, clock: string): ICAL.Time | null {
	const local = parseLocalDateTime(`${day}T${clock}`);
	return local ? ICAL.Time.fromJSDate(local, true) : null;
}

function taskEventIcs(input: {
	uid: string;
	summary: string;
	description: string;
	tags: readonly string[];
	day: string;
	time?: TaskTime;
	rrule?: string;
}): string {
	const root = new ICAL.Component(["vcalendar", [], []]);
	root.updatePropertyWithValue("prodid", OWN_PRODID);
	root.updatePropertyWithValue("version", "2.0");

	const event = new ICAL.Component("vevent");
	event.updatePropertyWithValue("uid", input.uid);
	event.updatePropertyWithValue("summary", input.summary);
	event.updatePropertyWithValue("description", input.description);
	// A `start`/`end`/`due` keyword publishes at its time, as a bare time does.
	const start = input.time ? localTime(input.day, input.time.start) : null;
	if (start) {
		event.updatePropertyWithValue("dtstart", start);
		// No end: `DTSTART` alone, exactly as a no-end own event is written.
		const end = input.time?.end ? localTime(taskEndDay(input.day, input.time), input.time.end) : null;
		if (end) event.updatePropertyWithValue("dtend", end);
	} else {
		event.updatePropertyWithValue("dtstart", ICAL.Time.fromDateString(input.day));
	}
	event.updatePropertyWithValue("dtstamp", ICAL.Time.fromJSDate(new Date(`${input.day}T00:00:00Z`), true));
	// A task does not make you busy, and it says what published it.
	event.updatePropertyWithValue("transp", "TRANSPARENT");
	// `CATEGORIES` is a multi-value: `setValues` is what writes it as
	// `CATEGORIES:Tasks,home` rather than as one comma-joined string.
	const categories = new ICAL.Property("categories", event);
	categories.setValues([TASKS_CATEGORY, ...input.tags]);
	event.addProperty(categories);
	event.updatePropertyWithValue(TASK_PROPERTY, "1");
	if (input.rrule) event.updatePropertyWithValue("rrule", ICAL.Recur.fromString(input.rrule));

	root.addSubcomponent(event);
	return root.toString();
}

/** One task, ready to publish under its own (collision-free) UID. */
function taskEvent(task: VaultTask, uid: string, vaultName: string): TaskEvent {
	const body = taskEventIcs({
		uid,
		summary: taskSummary(task.text),
		description: `${task.file}\n${noteUri(vaultName, task.file)}`,
		tags: taskTags(task.text),
		day: task.placement,
		time: task.time,
		rrule: rruleOf(task.recurrence),
	});
	return { uid, hash: contentHash(body), body };
}

export function taskPublishSet(tasks: readonly VaultTask[], vaultName: string): TaskEvent[] {
	const ordered = [...tasks]
		.filter((task) => !isDone(task) && isValidYmd(task.placement))
		.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file.localeCompare(b.file)));

	const used = new Map<string, number>();
	const out: TaskEvent[] = [];
	for (const task of ordered) {
		const stem = taskUidStem(task.file, task.text);
		const seen = (used.get(stem) ?? 0) + 1;
		used.set(stem, seen);
		const uid = seen === 1 ? stem : `${stem}-${seen}`;
		out.push(taskEvent(task, uid, vaultName));
	}
	out.sort((a, b) => a.uid.localeCompare(b.uid));
	return out;
}

export function isPublishedTask(occurrence: { uid: string; lamTask?: boolean }): boolean {
	if (occurrence.lamTask === true) return true;
	return occurrence.uid.startsWith(TASK_UID_PREFIX);
}
