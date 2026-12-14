import { describe, expect, it } from "vitest";
import { migrateTasksPublishOff, readMigrations, TASKS_PUBLISH_OFF } from "./migrations";

describe("migrateTasksPublishOff (0.6.31)", () => {
	it("turns publishing off once, and says so", () => {
		const first = migrateTasksPublishOff({ publishTasks: true, migrations: [] });
		expect(first).toEqual({
			publishTasks: false,
			migrations: [TASKS_PUBLISH_OFF],
			applied: true,
			turnedOff: true,
		});
	});

	it("leaves a re-enabled true alone on the next load", () => {
		const again = migrateTasksPublishOff({ publishTasks: true, migrations: [TASKS_PUBLISH_OFF] });
		expect(again).toEqual({
			publishTasks: true,
			migrations: [TASKS_PUBLISH_OFF],
			applied: false,
			turnedOff: false,
		});
	});

	it("leaves an already-off false alone, and says nothing", () => {
		const off = migrateTasksPublishOff({ publishTasks: false, migrations: [] });
		expect(off).toEqual({
			publishTasks: false,
			migrations: [TASKS_PUBLISH_OFF],
			applied: true,
			turnedOff: false,
		});
	});

	it("keeps the names of migrations that already ran", () => {
		const next = migrateTasksPublishOff({ publishTasks: false, migrations: ["an-earlier-one"] });
		expect(next.migrations).toEqual(["an-earlier-one", TASKS_PUBLISH_OFF]);
	});

	it("does not edit the list it was given", () => {
		const migrations: string[] = [];
		migrateTasksPublishOff({ publishTasks: true, migrations });
		expect(migrations).toEqual([]);
	});
});

describe("readMigrations", () => {
	it("keeps the strings and drops everything else", () => {
		expect(readMigrations(["a", 1, "", null, "b"])).toEqual(["a", "b"]);
		expect(readMigrations(undefined)).toEqual([]);
		expect(readMigrations("a")).toEqual([]);
	});
});
