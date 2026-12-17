/** The header search: one matcher, and the two helpers that narrow a view with it. */

import { taskOverdue } from "./filter";
import { EventIndex } from "./model";
import type { CalendarEvent, TaskInstance, VaultTask } from "./types";

export interface OccurrenceState {
	done: boolean;
	overdue: boolean;
}

/** The state of an item nothing is known about: neither done nor overdue. */
const PLAIN_STATE: OccurrenceState = { done: false, overdue: false };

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

export function taskTags(task: VaultTask): string[] {
	const tags: string[] = [];
	for (const match of task.text.matchAll(/#[^\s#,.;:!?()[\]{}]+/gu)) tags.push(match[0].toLowerCase());
	return tags;
}

/** An event's `CATEGORIES`, as tags — an event has no `#` text of its own. */
function eventTags(event: CalendarEvent): string[] {
	const tags: string[] = [];
	for (const category of event.categories ?? []) {
		const tag = tagOf(category);
		if (tag !== "") tags.push(tag);
	}
	return tags;
}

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

export function matchesEvent(query: SearchQuery, event: CalendarEvent, state = PLAIN_STATE): boolean {
	if (isEmptyQuery(query)) return true;
	const { tags, text } = splitTerms(query.terms);
	if (!matchesTags(tags, eventTags(event))) return false;
	const haystack = [
		// Both titles: what the view shows, and what the calendar says — a search
		// written before a rule existed still finds its event.
		event.title,
		event.rawTitle ?? "",
		event.location,
		event.description,
		event.calendarName,
		...(event.categories ?? []),
		...(state.done ? ["done"] : []),
		...(state.overdue ? ["overdue"] : []),
	]
		.join("\n")
		.toLowerCase();
	return matchesText(text, haystack);
}

function taskStateWords(task: VaultTask): string[] {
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

export function matchesTask(query: SearchQuery, instance: TaskInstance, today: string): boolean {
	if (isEmptyQuery(query)) return true;
	const { tags, text } = splitTerms(query.terms);
	if (!matchesTags(tags, taskTags(instance.task))) return false;
	const late = instance.overdue || taskOverdue(instance, today);
	const haystack = [
		instance.task.text,
		...noteNames(instance.task.file),
		...taskStateWords(instance.task),
		...(late ? ["overdue"] : []),
	]
		.join("\n")
		.toLowerCase();
	return matchesText(text, haystack);
}

export function filterEvents(
	index: EventIndex,
	query: SearchQuery,
	state: (event: CalendarEvent) => OccurrenceState = () => PLAIN_STATE,
): EventIndex {
	if (isEmptyQuery(query)) return index;
	return new EventIndex(index.all().filter((event) => matchesEvent(query, event, state(event))));
}

export function filterTasks(
	tasks: Map<string, TaskInstance[]>,
	query: SearchQuery,
	today: string,
): Map<string, TaskInstance[]> {
	if (isEmptyQuery(query)) return tasks;
	const out = new Map<string, TaskInstance[]>();
	for (const [day, instances] of tasks) {
		const matched = instances.filter((instance) => matchesTask(query, instance, today));
		if (matched.length > 0) out.set(day, matched);
	}
	return out;
}
