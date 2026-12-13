/** Lam's own done marks on events: `settings.doneEvents` in data.json. */

import { toggleDoneEvent } from "./done";
import { eventState as eventRowState, type EventState } from "./passed";
import type { CalendarEvent } from "./types";
import type LamPlugin from "./main";

export async function toggleEventDone(plugin: LamPlugin, event: CalendarEvent): Promise<void> {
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
