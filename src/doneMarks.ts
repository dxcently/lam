/** Lam's own done marks on events: `settings.doneEvents` in data.json. */

import { toggleDoneEvent } from "./done";
import { eventState as eventRowState, type EventState } from "./passed";
import type { CalendarEvent } from "./types";
import type LamPlugin from "./main";

/**
 * LamHost: the checkbox on an event row, and the button in its details modal.
 *
 * The mark is Lam's OWN data — `settings.doneEvents`, in data.json, synced with
 * the vault — and never touches the calendar. That is what makes it work for a
 * read-only `.ics` file, for a server calendar Lam may not write, and for an
 * event two calendars both list (one UID, so one mark). Publishing ignores it:
 * what goes to the server is the event as it stands.
 *
 * `new Date().toISOString()` is the value: when the user marked it, not when
 * the occurrence is — the occurrence's own day is in the key.
 */
export async function toggleEventDone(plugin: LamPlugin, event: CalendarEvent): Promise<void> {
	// The tap contradicts what the row SHOWS, not what the map stores (0.6.17):
	// a passed event reads done with nothing stored, so tapping it has to store
	// the "not done" that keeps it un-crossed.
	plugin.settings.doneEvents = toggleDoneEvent(
		plugin.settings.doneEvents,
		event,
		new Date().toISOString(),
		eventState(plugin, event).done,
	);
	await plugin.saveSettings();
	plugin.renderViews();
}

/** LamHost: the state one event OCCURRENCE is drawn in — see `passed.ts`. */
export function eventState(plugin: LamPlugin, event: CalendarEvent): EventState {
	return eventRowState(event, plugin.settings.calendars, plugin.settings.doneEvents, new Date());
}

/** LamHost: true when this occurrence is drawn crossed out — done, or passed. */
export function isEventDone(plugin: LamPlugin, event: CalendarEvent): boolean {
	return eventState(plugin, event).done;
}
