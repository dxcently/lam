/** The events the user marked done from Lam, keyed by UID and start. */

import { diffDays, isValidYmd } from "./dates";
import type { CalendarEvent } from "./types";

/** `data.json`'s `doneEvents`: occurrence key → ISO timestamp when it was marked. */
export type DoneEvents = Record<string, string>;

export interface DoneOccurrence {
	uid: string;
	/** `YYYY-MM-DD` for an all-day occurrence, `YYYY-MM-DDTHH:mm` for a timed one. */
	start: string;
}

// `\u0000` because no iCalendar UID may contain one, so no key can be read two ways.
export const DONE_KEY_SEP = "\u0000";

/** How old an occurrence may be before its mark is dropped on load. */
export const DONE_KEEP_DAYS = 400;

export type DoneMark = "done" | "not";

export const NOT_DONE = "not";

export function eventDoneKey(occurrence: DoneOccurrence): string {
	return `${occurrence.uid}${DONE_KEY_SEP}${occurrence.start}`;
}

/** The mark on this occurrence: `done`, `not`, or `null` when it carries none. */
export function eventDoneMark(done: DoneEvents, occurrence: DoneOccurrence): DoneMark | null {
	const value = done[eventDoneKey(occurrence)];
	if (typeof value !== "string") return null;
	return value === NOT_DONE ? "not" : "done";
}

/** True when this occurrence is explicitly marked done. */
export function isEventDone(done: DoneEvents, occurrence: DoneOccurrence): boolean {
	return eventDoneMark(done, occurrence) === "done";
}

export function toggleDoneEvent(
	done: DoneEvents,
	occurrence: DoneOccurrence,
	at: string,
	shownDone: boolean,
): DoneEvents {
	const next: DoneEvents = { ...done };
	next[eventDoneKey(occurrence)] = shownDone ? NOT_DONE : at;
	return next;
}

export function doneKeyDay(key: string): string {
	const at = key.indexOf(DONE_KEY_SEP);
	if (at < 0) return "";
	const day = key.slice(at + 1, at + 11);
	return isValidYmd(day) ? day : "";
}

export function pruneDoneEvents(
	done: DoneEvents,
	today: string,
	keepDays = DONE_KEEP_DAYS,
): DoneEvents {
	const kept: DoneEvents = {};
	for (const [key, at] of Object.entries(done)) {
		const day = doneKeyDay(key);
		if (day !== "" && diffDays(day, today) > keepDays) continue;
		kept[key] = at;
	}
	return kept;
}

export function hideDoneEvents(
	events: readonly CalendarEvent[],
	done: DoneEvents,
	showDone: boolean,
): CalendarEvent[] {
	if (showDone) return [...events];
	return events.filter((event) => !isEventDone(done, event));
}

export function readDoneEvents(raw: unknown): DoneEvents {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: DoneEvents = {};
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		if (key === "" || typeof value !== "string" || value === "") continue;
		out[key] = value;
	}
	return out;
}
