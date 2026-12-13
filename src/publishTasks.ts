/**
 * Publishing the vault's tasks WITH the own calendar (0.6.12), one-way.
 *
 * The publish mirror (`publish.ts`) is a hash-diff of a desired set against what
 * Lam last published. This module is the tasks' half of that desired set: every
 * dated, OPEN task becomes ONE all-day `VEVENT` on the day it is placed on —
 * `⏳` when it has one, else `📅` — so a calendar app subscribed to Lam's own
 * calendar sees the tasks beside the events.
 *
 * What that means, precisely:
 *
 *  - the `SUMMARY` is the task's text with its `#tags` taken OUT, and the tags
 *    ride in `CATEGORIES` together with `Tasks`, so another app can filter on
 *    them without them being part of the title;
 *  - the `DESCRIPTION` is the note's path and an `obsidian://open` link to it;
 *  - `TRANSP:TRANSPARENT` (a task does not make you busy) and `X-LAM-TASK:1`
 *    mark what it is, and `PRODID` is Lam's own `-//lam//EN`;
 *  - the `UID` is `lam-task-<short hash>` of the note path and the task's text,
 *    so it is STABLE across dates and status changes: ticking a task or moving
 *    its date rewrites the same resource instead of orphaning one. Two lines in
 *    one note that hash alike get `-2`, `-3` in line order;
 *  - an expandable `🔁` rule (anything but `when done`) becomes the equivalent
 *    `RRULE` starting at the placement date; anything else is a single event.
 *
 * Done and cancelled tasks, tasks that lose their date, deleted lines and tasks
 * in excluded folders are simply no longer in the desired set, and the existing
 * diff turns that into a `DELETE` — of a UID Lam published itself, never anyone
 * else's. Hiding the Tasks calendar in the filter changes nothing here: the
 * mirror follows the VAULT, not what is on screen.
 *
 * Lam never reads these back: `isPublishedTask` is what keeps a published task
 * from showing twice when the publish target is also ticked as a source.
 *
 * Pure — no vault, no network, no Obsidian — so every rule above is testable.
 */

import ICAL from "ical.js";
import { isValidYmd } from "./dates";
import { noteUri, OWN_PRODID, contentHash } from "./own";
import { parseRecurrence, type RecurRule } from "./recur";
import { isDone } from "./tasks";
import type { VaultTask } from "./types";

/** The `UID` prefix of every resource this module publishes. */
export const TASK_UID_PREFIX = "lam-task-";

/** The property that says "Lam published this from a task", not an event. */
export const TASK_PROPERTY = "x-lam-task";

/** The category every published task carries. */
export const TASKS_CATEGORY = "Tasks";

/** One resource to publish: its UID, its body and the hash the diff compares. */
export interface TaskEvent {
	uid: string;
	/** Fingerprint of the body, so an unchanged task is never sent again. */
	hash: string;
	body: string;
}

/**
 * A tag on a task's line. The character class is `search.ts`'s own — one rule
 * for what a `#tag` is across the plugin, so what search finds is what publishes.
 */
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

/**
 * The UID stem of one task: its note's path and its text, whitespace
 * normalised — and NOTHING else, so re-dating or ticking a task keeps its
 * resource. Two identical lines in one note collide here, and get a suffix.
 */
export function taskUidStem(file: string, text: string): string {
	return `${TASK_UID_PREFIX}${shortHash(`${file}\u0000${text.replace(/\s+/g, " ").trim()}`)}`;
}

/** ISO weekday numbers as `RRULE`'s two-letter codes, Monday first. */
const WEEKDAY_CODES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

/**
 * The `RRULE` equivalent of an expandable `🔁` rule, or `""` when there is none
 * to write — `when done` and an unrecognised rule decide their next date in
 * Obsidian, so they publish as a single event.
 *
 * The parts are `FREQ`, `INTERVAL` (only when it is more than 1), `BYDAY` for a
 * weekly rule that names weekdays and `BYMONTHDAY` for a monthly one (`last` is
 * RFC 5545's `-1`). `DTSTART` is the task's placement date, which is what the
 * rule counts from.
 */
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

/**
 * The iCalendar body of one published task: a complete `VCALENDAR` with exactly
 * one all-day `VEVENT` on `day`.
 *
 * `DTSTAMP` is the placement date at midnight UTC rather than "now", which keeps
 * the body a pure function of the task: the hash in the publish diff would
 * otherwise change on every round and every task would be `PUT` again each time.
 */
export function taskEventIcs(input: {
	uid: string;
	summary: string;
	description: string;
	tags: readonly string[];
	day: string;
	rrule?: string;
}): string {
	const root = new ICAL.Component(["vcalendar", [], []]);
	root.updatePropertyWithValue("prodid", OWN_PRODID);
	root.updatePropertyWithValue("version", "2.0");

	const event = new ICAL.Component("vevent");
	event.updatePropertyWithValue("uid", input.uid);
	event.updatePropertyWithValue("summary", input.summary);
	event.updatePropertyWithValue("description", input.description);
	event.updatePropertyWithValue("dtstart", ICAL.Time.fromDateString(input.day));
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
		rrule: rruleOf(task.recurrence),
	});
	return { uid, hash: contentHash(body), body };
}

/**
 * Every task the mirror should carry, with its UID: the OPEN tasks that have a
 * placement date, in a stable order.
 *
 * The UID is derived from the note and the text alone, so it survives a tick, a
 * re-date or a recurrence change. Two lines in one note whose text is identical
 * (a shopping list of "milk", say) get `-2`, `-3` … in LINE ORDER, which is
 * also the order this walks them in.
 */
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

/**
 * True when an occurrence read from ANY source is one Lam published from a task,
 * so it is not drawn twice: a UID with Lam's task prefix, or — for a body that
 * lost the UID but kept the property — an `X-LAM-TASK`.
 */
export function isPublishedTask(occurrence: { uid: string; lamTask?: boolean }): boolean {
	if (occurrence.lamTask === true) return true;
	return occurrence.uid.startsWith(TASK_UID_PREFIX);
}
