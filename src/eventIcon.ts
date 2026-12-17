/** LamHost: one event's emoji, stored wherever that event can hold it. */

import { eventIconAt, pushRecentIcon, withEventIcon } from "./icon";
import { OWN_KEY } from "./sources";
import * as caldavEditing from "./caldavEditing";
import * as ownSync from "./ownSync";
import * as publishing from "./publishing";
import type { CalendarEvent } from "./types";
import type LamPlugin from "./main";

/** The `eventIcons` key of an event's calendar: the own calendar's key is `own`
 *  rather than its file's path, so renaming the file keeps its stored emoji. */
export function iconCalendarKey(event: CalendarEvent): string {
	return event.source === "own" ? OWN_KEY : event.calendarPath;
}

/** One event's emoji right now: the occurrence's own `X-LAM-ICON`, else Lam's data. */
export function eventIcon(plugin: LamPlugin, event: CalendarEvent): string {
	return event.icon ?? eventIconAt(plugin.settings.eventIcons, iconCalendarKey(event), event.uid) ?? "";
}

/** True when Lam may write this event's calendar — the own one, or a server
 *  collection that grants write. A vault `.ics` and a read-only server are not. */
export function eventIconWritable(plugin: LamPlugin, event: CalendarEvent): boolean {
	if (event.source === "own") return true;
	if (event.source !== "caldav") return false;
	if (event.calendarPath === publishing.publishKey(plugin)) return false;
	return plugin.settings.calendars[event.calendarPath]?.writable === true;
}

/** Set one event's emoji, or clear it with `""`, and redraw. A writable event keeps
 *  it as `X-LAM-ICON` on its master (every occurrence, and published with it); a
 *  read-only one keeps it in Lam's own data, keyed by calendar and UID. */
export async function setEventIcon(plugin: LamPlugin, event: CalendarEvent, icon: string): Promise<void> {
	if (eventIconWritable(plugin, event)) {
		if (event.source === "own") await ownSync.setOwnEventIcon(plugin, event, icon);
		else await caldavEditing.setServerEventIcon(plugin, event, icon);
		plugin.renderViews();
		return;
	}
	plugin.settings.eventIcons = withEventIcon(
		plugin.settings.eventIcons,
		iconCalendarKey(event),
		event.uid,
		icon,
	);
	await plugin.saveSettings();
	plugin.renderViews();
}

/** Remember an emoji in the picker's recent list. */
export async function rememberIcon(plugin: LamPlugin, icon: string): Promise<void> {
	const next = pushRecentIcon(plugin.settings.recentIcons, icon);
	if (next.length === plugin.settings.recentIcons.length && next.every((item, at) => item === plugin.settings.recentIcons[at])) return;
	plugin.settings.recentIcons = next;
	await plugin.saveSettings();
}
