/**
 * The events the user has marked DONE from Lam, and where that mark lives (0.6.13).
 *
 * Lam cannot write anything to an `.ics` file or to a server collection's event
 * to say "I dealt with this" — a `VEVENT` has no such field, and most of the
 * calendars Lam reads are read-only anyway. So the mark is Lam's OWN data: one
 * map, `data.json`'s `doneEvents`, synced with the vault like every other
 * setting and never sent anywhere. Publishing is unaffected: a done mark is
 * local to Lam.
 *
 * One entry per OCCURRENCE, not per event:
 *
 *   key    `<uid>\u0000<start>`  — the event's UID, then the occurrence's own
 *                                  start: the date for an all-day occurrence,
 *                                  the local date-time for a timed one
 *   value  the ISO timestamp of when it was marked
 *
 * So the 6 January copy of a weekly meeting can be done while the 13th is not,
 * and because the key holds nothing but the UID and the start, the SAME event
 * arriving from a vault `.ics` file and from a server's collection — or from two
 * calendars that list it twice — shares one mark.
 *
 * A mark outlives the occurrence for a while and then goes: `pruneDoneEvents`
 * drops anything whose occurrence is more than 400 days old, on load, so the map
 * cannot grow for a decade.
 *
 * TRI-STATE since 0.6.17: an occurrence can be marked done, marked NOT done, or
 * left alone. The third case exists because a PASSED event is drawn crossed out
 * automatically (`passed.ts`) — so the user needs a way to say "not this one"
 * that survives the next render, and a stored `NOT_DONE` is exactly that. The
 * value is the only thing that changed shape: `done` still holds the ISO
 * timestamp of the tap, `not` is the reserved marker, and a key with any other
 * value reads as done so an older data.json keeps working.
 *
 * Pure: no DOM, no Obsidian, no vault — so the key, the toggle, the prune and the
 * show-done filter are directly testable (`done.test.ts`).
 */

import { diffDays, isValidYmd } from "./dates";
import type { CalendarEvent } from "./types";

/** `data.json`'s `doneEvents`: occurrence key → ISO timestamp when it was marked. */
export type DoneEvents = Record<string, string>;

/**
 * The two fields an occurrence's mark is keyed by. A `CalendarEvent` has both, so
 * the renderers can hand a whole event, and a test can hand just these two.
 */
export interface DoneOccurrence {
	uid: string;
	/** `YYYY-MM-DD` for an all-day occurrence, `YYYY-MM-DDTHH:mm` for a timed one. */
	start: string;
}

/**
 * What sits between the UID and the start in a key. It is `\u0000` because no
 * iCalendar `UID` may contain one, so no UID and no start can ever be read as the
 * other — `<uid "a\u0000b">` and `<uid "a">` cannot produce the same key.
 */
export const DONE_KEY_SEP = "\u0000";

/** How old an occurrence may be before its mark is dropped on load. */
export const DONE_KEEP_DAYS = 400;

/**
 * What one occurrence's stored mark says: it was marked done, or marked NOT done
 * (0.6.17 — the user un-crossed it, and it stays un-crossed).
 */
export type DoneMark = "done" | "not";

/**
 * The value a "not done" mark is stored under. A tap that marks an occurrence
 * done stores its ISO timestamp instead, so any other string can be read as
 * "done" without a version field — and `not` can never be mistaken for one.
 */
export const NOT_DONE = "not";

/** The key one occurrence's mark is stored under: its UID and its start, so a
 * repeating event marks the copy it was tapped on and no other — and an all-day
 * occurrence keys on the date, a timed one on the local date-time.
 */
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

/**
 * The map with this occurrence's mark set to the OPPOSITE of what the row shows
 * right now (0.6.17): tapping a row that reads done stores `not`, and tapping one
 * that reads open stores `at` — the ISO timestamp of the tap. `shownDone` is
 * passed in rather than read from the map because a row can read done without a
 * mark at all: a PASSED event is crossed out automatically (`passed.ts`), and it
 * is the shown state, not the stored one, that a tap has to contradict. Returns a
 * NEW map: the caller swaps its `doneEvents` for it, so nothing is mutated behind
 * the settings object's back.
 */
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

/**
 * The occurrence's own day, read back out of its key: the ten characters after
 * the separator. `""` when the key holds no readable date (a hand-edited
 * data.json, or a key from some future shape).
 */
export function doneKeyDay(key: string): string {
	const at = key.indexOf(DONE_KEY_SEP);
	if (at < 0) return "";
	const day = key.slice(at + 1, at + 11);
	return isValidYmd(day) ? day : "";
}

/**
 * The map without the marks whose occurrence is more than `keepDays` old — run on
 * load, so `doneEvents` stays bounded however long Lam is used. A mark on an
 * occurrence in the future is never pruned (a recurring event may be marked
 * ahead), and a key whose date cannot be read is KEPT: dropping what cannot be
 * understood is how a hand-edited file loses marks silently.
 */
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

/**
 * The events a LIST surface draws: done ones are left out unless "Show done
 * items" is on. The grids (Month dots, the Week/Day time grid) never call this —
 * a calendar with holes in it is not a calendar, so they draw a done event faded
 * instead.
 */
export function hideDoneEvents(
	events: readonly CalendarEvent[],
	done: DoneEvents,
	showDone: boolean,
): CalendarEvent[] {
	if (showDone) return [...events];
	return events.filter((event) => !isEventDone(done, event));
}

/**
 * The stored map, cleaned entry by entry: a key must be a non-empty string and
 * its value a non-empty string, so anything else in a hand-edited data.json is
 * dropped rather than trusted.
 */
export function readDoneEvents(raw: unknown): DoneEvents {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: DoneEvents = {};
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		if (key === "" || typeof value !== "string" || value === "") continue;
		out[key] = value;
	}
	return out;
}
