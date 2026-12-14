/** The few Tasks plugin settings Lam reads out of its `data.json`.
 *
 *  `taskFormat` says which notation Tasks itself writes — Lam follows it for a
 *  line that carries no fields at all — and `recurrenceOnNextLine` says where a
 *  repeat's next occurrence goes, which Lam matches when it has to write one. */

import type { TaskFormat } from "./types";

export interface TasksSettings {
	/** The notation Tasks itself writes, from its `taskFormat` setting. */
	format: TaskFormat;
	/** True when a repeat's next occurrence is written BELOW the done line. */
	recurrenceOnNextLine: boolean;
}

/** What Lam falls back on: no Tasks plugin, or an unreadable file. */
export const TASKS_SETTINGS_DEFAULTS: TasksSettings = { format: "emoji", recurrenceOnNextLine: false };

/** The parts of a Tasks `data.json` (or of its live settings object) Lam reads. */
export function readTasksSettings(data: unknown): TasksSettings {
	if (!data || typeof data !== "object") return { ...TASKS_SETTINGS_DEFAULTS };
	const entry = data as { taskFormat?: unknown; recurrenceOnNextLine?: unknown };
	return {
		// Tasks spells the emoji notation `tasksPluginEmoji`; anything that is not
		// `dataview` is the emoji Lam has always read.
		format: entry.taskFormat === "dataview" ? "dataview" : "emoji",
		recurrenceOnNextLine: entry.recurrenceOnNextLine === true,
	};
}
