/** One-time data migrations: a step Lam runs once, then remembers by name.
 *
 *  0.6.31 began reading every task format in the vault, so a publish target
 *  that used to carry Lam's own tasks would suddenly carry all of them.
 *  Publishing tasks is switched off once, and said once. */

/** The name stored in `migrations` once this one has run. */
export const TASKS_PUBLISH_OFF = "tasks-publish-off-0.6.31";

/** Calendars given the same palette colour before 0.6.49 are taken apart once. */
export const COLORS_SEPARATED = "colors-separated-0.6.49";

export interface PublishTasksMigration {
	publishTasks: boolean;
	migrations: string[];
	/** True when the migration ran now, so its name has to be written back. */
	applied: boolean;
	/** True when THIS load turned publishing off — the notice is said once. */
	turnedOff: boolean;
}

/** The stored `migrations` list as strings, ignoring anything else. */
export function readMigrations(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	return raw.filter((value): value is string => typeof value === "string" && value !== "");
}

/** Keep task publishing off once, for the version that reads every format. */
export function migrateTasksPublishOff(input: {
	publishTasks: boolean;
	migrations: readonly string[];
}): PublishTasksMigration {
	if (input.migrations.includes(TASKS_PUBLISH_OFF)) {
		return {
			publishTasks: input.publishTasks,
			migrations: [...input.migrations],
			applied: false,
			turnedOff: false,
		};
	}
	return {
		publishTasks: input.publishTasks ? false : input.publishTasks,
		migrations: [...input.migrations, TASKS_PUBLISH_OFF],
		applied: true,
		turnedOff: input.publishTasks,
	};
}
