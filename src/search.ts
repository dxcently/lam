/**
 * The header search: one pure matcher, and the two helpers that narrow what a
 * view draws with it.
 *
 * Both views carry a search icon next to the filter icon (0.6.5). Tapping it
 * reveals one text field under the header; while that field has text, EVERY
 * view shows only matching items — the sidebar's month dots, agenda and
 * Upcoming list, and the panel's Year, Month, Week, Day and Agenda. The query
 * is VIEW-LEVEL: each view holds its own, it is never written to `data.json`,
 * and it is dropped when that view closes.
 *
 * The rules, and nothing beyond them:
 *
 *  - case-insensitive, and every whitespace-separated term must match (an AND);
 *  - events match on title, location, description, calendar name, their
 *    `CATEGORIES`, and — when the occurrence is marked done here (0.6.13) — the
 *    word `done`, so one term finds the finished work of both kinds;
 *  - tasks match on their line text (so `#tags` are searchable as plain text
 *    too), on the name of the note they live in, and on their STATE — the
 *    status's own name as Obsidian Tasks defines it ("waiting"), plus the plain
 *    word for its type ("doing", "done", "cancelled");
 *  - a term starting with `#` matches TAGS ONLY, by prefix: `#sch` finds
 *    `#school` on a task and the `school` category on an event.
 *
 * Everything here is pure — no DOM, no Obsidian — so the matching rules are
 * directly testable (`search.test.ts`), and the views only decide *when* to
 * rebuild with it.
 */

import { EventIndex } from "./model";
import type { CalendarEvent, TaskInstance, VaultTask } from "./types";

/** A parsed search field: lowercase terms, in the order they were typed. */
export interface SearchQuery {
	terms: string[];
}

/** Split a search field into terms. Empty text is the empty query. */
export function parseQuery(text: string): SearchQuery {
	return { terms: text.toLowerCase().split(/\s+/).filter((term) => term !== "") };
}

/** True when nothing is being searched for — the view draws everything. */
export function isEmptyQuery(query: SearchQuery): boolean {
	return query.terms.length === 0;
}

/** `#tag`, lowercased, always with its `#` — however the value was written. */
function tagOf(value: string): string {
	const trimmed = value.trim().toLowerCase();
	const tag = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
	return tag.length > 1 ? tag : "";
}

/**
 * The `#tags` a task line carries — the same `#school` style Obsidian Tasks and
 * Lam both read. Only the line's own text is scanned.
 */
export function taskTags(task: VaultTask): string[] {
	const tags: string[] = [];
	for (const match of task.text.matchAll(/#[^\s#,.;:!?()[\]{}]+/gu)) tags.push(match[0].toLowerCase());
	return tags;
}

/** An event's `CATEGORIES`, as tags — an event has no `#` text of its own. */
export function eventTags(event: CalendarEvent): string[] {
	const tags: string[] = [];
	for (const category of event.categories ?? []) {
		const tag = tagOf(category);
		if (tag !== "") tags.push(tag);
	}
	return tags;
}

/**
 * A note's file name, both as written and without its `.md` — so "errands" and
 * "errands.md" both find `Notes/Errands.md`.
 */
function noteNames(path: string): string[] {
	const name = path.split("/").pop() ?? "";
	const bare = name.replace(/\.md$/i, "");
	return bare === name ? [name] : [name, bare];
}

/** Split the terms into the `#tag` ones and the free-text ones. */
function splitTerms(terms: string[]): { tags: string[]; text: string[] } {
	const tags: string[] = [];
	const text: string[] = [];
	for (const term of terms) {
		if (term.startsWith("#")) tags.push(term);
		else text.push(term);
	}
	return { tags, text };
}

/** Every free term must appear somewhere in `haystack`. */
function matchesText(terms: string[], haystack: string): boolean {
	for (const term of terms) if (!haystack.includes(term)) return false;
	return true;
}

/** Every tag term must be a PREFIX of one of the tags — `#sch` finds `#school`. */
function matchesTags(terms: string[], tags: string[]): boolean {
	for (const term of terms) if (!tags.some((tag) => tag.startsWith(term))) return false;
	return true;
}

/**
 * True when the event should stay on screen for this query.
 *
 * `done` says the OCCURRENCE is marked done (0.6.13), which adds the word `done`
 * to what it can be found by — so `done` lists the finished work of both kinds,
 * events and tasks, with one term. It is a parameter rather than a field of the
 * event because the mark is Lam's own data, not part of the calendar.
 */
export function matchesEvent(query: SearchQuery, event: CalendarEvent, done = false): boolean {
	if (isEmptyQuery(query)) return true;
	const { tags, text } = splitTerms(query.terms);
	if (!matchesTags(tags, eventTags(event))) return false;
	const haystack = [
		event.title,
		event.location,
		event.description,
		event.calendarName,
		...(event.categories ?? []),
		...(done ? ["done"] : []),
	]
		.join("\n")
		.toLowerCase();
	return matchesText(text, haystack);
}

/**
 * The words a task's STATE can be found by: the status's name in the user's
 * Tasks settings ("Waiting", "In Progress", …) and the plain word for its type,
 * so `waiting`, `doing` and `cancelled` all find what they should.
 */
export function taskStateWords(task: VaultTask): string[] {
	const words: string[] = [];
	const name = (task.statusName ?? "").trim().toLowerCase();
	if (name !== "") words.push(name);
	switch (task.statusType) {
		case "TODO":
			words.push("todo", "to do");
			break;
		case "IN_PROGRESS":
			words.push("in progress", "doing");
			break;
		case "DONE":
			words.push("done");
			break;
		case "CANCELLED":
			words.push("cancelled", "canceled");
			break;
		default:
			break;
	}
	return words;
}

/** True when the task occurrence should stay on screen for this query. */
export function matchesTask(query: SearchQuery, instance: TaskInstance): boolean {
	if (isEmptyQuery(query)) return true;
	const { tags, text } = splitTerms(query.terms);
	if (!matchesTags(tags, taskTags(instance.task))) return false;
	const haystack = [
		instance.task.text,
		...noteNames(instance.task.file),
		...taskStateWords(instance.task),
	]
		.join("\n")
		.toLowerCase();
	return matchesText(text, haystack);
}

/**
 * The events of `index` that match — the same index when nothing is searched.
 * `done` answers whether one occurrence is marked done, so `done` finds a done
 * event exactly as it finds a done task (0.6.13).
 */
export function filterEvents(
	index: EventIndex,
	query: SearchQuery,
	done: (event: CalendarEvent) => boolean = () => false,
): EventIndex {
	if (isEmptyQuery(query)) return index;
	return new EventIndex(index.all().filter((event) => matchesEvent(query, event, done(event))));
}

/**
 * The task index narrowed to what matches. A day whose every task was filtered
 * out loses its entry, so it reads exactly like a day with no tasks at all.
 */
export function filterTasks(
	tasks: Map<string, TaskInstance[]>,
	query: SearchQuery,
): Map<string, TaskInstance[]> {
	if (isEmptyQuery(query)) return tasks;
	const out = new Map<string, TaskInstance[]>();
	for (const [day, instances] of tasks) {
		const matched = instances.filter((instance) => matchesTask(query, instance));
		if (matched.length > 0) out.set(day, matched);
	}
	return out;
}
