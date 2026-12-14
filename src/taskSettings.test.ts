import { describe, expect, it } from "vitest";
import { readTasksSettings, TASKS_SETTINGS_DEFAULTS } from "./taskSettings";

describe("readTasksSettings (0.6.31)", () => {
	it("reads the Dataview notation", () => {
		expect(readTasksSettings({ taskFormat: "dataview" })).toMatchObject({ format: "dataview" });
	});

	it("treats Tasks' own emoji value, and anything else, as emoji", () => {
		expect(readTasksSettings({ taskFormat: "tasksPluginEmoji" }).format).toBe("emoji");
		expect(readTasksSettings({ taskFormat: "somethingNew" }).format).toBe("emoji");
	});

	it("reads where a repeat's next occurrence goes", () => {
		expect(readTasksSettings({ recurrenceOnNextLine: true }).recurrenceOnNextLine).toBe(true);
		expect(readTasksSettings({ recurrenceOnNextLine: false }).recurrenceOnNextLine).toBe(false);
	});

	it("falls back to emoji above the line when there is no file", () => {
		expect(readTasksSettings(undefined)).toEqual(TASKS_SETTINGS_DEFAULTS);
		expect(readTasksSettings(null)).toEqual(TASKS_SETTINGS_DEFAULTS);
		expect(readTasksSettings("not an object")).toEqual(TASKS_SETTINGS_DEFAULTS);
		expect(readTasksSettings({})).toEqual(TASKS_SETTINGS_DEFAULTS);
	});
});
