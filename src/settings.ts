/**
 * Settings.
 *
 * Two groups: where the calendar files are (one folder, one `.ics` file per
 * calendar, each with its own colour and a show/hide toggle), and how tasks
 * from the vault are placed.
 *
 * There is nothing to log in to and no password to store: Làm reads files the
 * user (or a server-side exporter) already put in the vault.
 */

import { Notice, PluginSettingTab, Setting } from "obsidian";
import { calendarEntries, DEFAULT_CALENDAR_FOLDER, normalizeFolder } from "./icsFiles";
import type LamPlugin from "./main";
import type { LamData } from "./types";

export const DEFAULT_SETTINGS: LamData = {
	calendarFolder: DEFAULT_CALENDAR_FOLDER,
	calendars: {},
	weekStartsMonday: true,
	showDone: false,
	overdueOnToday: true,
	excludedFolders: [],
};

export class LamSettingTab extends PluginSettingTab {
	private readonly plugin: LamPlugin;

	constructor(plugin: LamPlugin) {
		super(plugin.app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl).setName("Calendar files").setHeading();

		new Setting(containerEl)
			.setName("Calendar folder")
			.setDesc(
				"Vault folder holding the .ics files. Every .ics file directly in it is one calendar, " +
					"named after the file. Làm never edits them and makes no network requests.",
			)
			.addText((text) =>
				text
					.setPlaceholder(DEFAULT_CALENDAR_FOLDER)
					.setValue(this.plugin.settings.calendarFolder)
					.onChange(async (value) => {
						const next = normalizeFolder(value) || DEFAULT_CALENDAR_FOLDER;
						if (next === this.plugin.settings.calendarFolder) return;
						this.plugin.settings.calendarFolder = next;
						await this.plugin.saveSettings();
						await this.plugin.refreshCalendars();
						this.display();
					}),
			);

		this.renderCalendarList(containerEl);

		new Setting(containerEl).setName("Tasks").setHeading();

		new Setting(containerEl)
			.setName("Week starts on Monday")
			.setDesc("Off: weeks start on Sunday.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.weekStartsMonday).onChange(async (value) => {
					this.plugin.settings.weekStartsMonday = value;
					await this.plugin.saveSettings();
					this.plugin.renderViews();
				}),
			);

		new Setting(containerEl)
			.setName("Show done tasks")
			.setDesc("Checked, ✅-dated and cancelled ([-]) tasks are hidden unless this is on.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.showDone).onChange(async (value) => {
					this.plugin.settings.showDone = value;
					await this.plugin.saveSettings();
					this.plugin.renderViews();
				}),
			);

		new Setting(containerEl)
			.setName("Overdue tasks on today")
			.setDesc("Show unfinished tasks from past days on today, marked overdue.")
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.overdueOnToday).onChange(async (value) => {
					this.plugin.settings.overdueOnToday = value;
					await this.plugin.saveSettings();
					this.plugin.renderViews();
				}),
			);

		new Setting(containerEl)
			.setName("Excluded folders")
			.setDesc("One folder per line. Tasks in these folders are ignored.")
			.addTextArea((area) => {
				area.setPlaceholder("templates\narchive/old");
				area.setValue(this.plugin.settings.excludedFolders.join("\n"));
				area.inputEl.rows = 4;
				area.onChange(async (value) => {
					this.plugin.settings.excludedFolders = value
						.split("\n")
						.map((line) => line.trim().replace(/^\/+|\/+$/g, ""))
						.filter((line) => line !== "");
					await this.plugin.saveSettings();
					await this.plugin.rebuildTasksNow();
					this.plugin.renderViews();
				});
			});
	}

	/** The `.ics` files actually found in the folder, each with colour + toggle. */
	private renderCalendarList(containerEl: HTMLElement): void {
		const entries = calendarEntries(
			this.plugin.vaultPaths(),
			this.plugin.settings.calendarFolder,
			this.plugin.settings.calendars,
		);

		if (entries.length === 0) {
			containerEl.createDiv({
				cls: "lam-settings-hint",
				text: `No .ics files in "${this.plugin.settings.calendarFolder}" yet — put one file per calendar there.`,
			});
			return;
		}

		for (const entry of entries) {
			const setting = new Setting(containerEl).setName(entry.name).setDesc(entry.path);
			setting.setClass("lam-settings-calendar");

			setting.addColorPicker((picker) =>
				picker.setValue(entry.color).onChange(async (value) => {
					const calendar = this.plugin.settings.calendars[entry.path];
					if (!calendar) return;
					calendar.color = value;
					await this.plugin.saveSettings();
					this.plugin.renderViews();
				}),
			);

			setting.addToggle((toggle) =>
				toggle
					.setTooltip("Show this calendar")
					.setValue(entry.show)
					.onChange(async (value) => {
						const calendar = this.plugin.settings.calendars[entry.path];
						if (!calendar) return;
						calendar.show = value;
						await this.plugin.saveSettings();
						this.plugin.renderViews();
					}),
			);
		}

		const reset = new Setting(containerEl).setName("Reset colours").setDesc("Hand the palette out again in file order.");
		reset.addButton((button) =>
			button.setButtonText("Reset").onClick(async () => {
				const fresh = calendarEntries(
					this.plugin.vaultPaths(),
					this.plugin.settings.calendarFolder,
					{},
				);
				this.plugin.settings.calendars = {};
				for (const entry of fresh) {
					this.plugin.settings.calendars[entry.path] = { color: entry.color, show: true };
				}
				await this.plugin.saveSettings();
				this.plugin.renderViews();
				new Notice(`Làm: ${fresh.length} calendar(s) recoloured from the palette.`);
				this.display();
			}),
		);
	}
}
