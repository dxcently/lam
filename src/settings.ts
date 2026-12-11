/**
 * Settings.
 *
 * The password is the one thing that must never land in data.json: it lives in
 * Obsidian's secret storage (`app.secretStorage`) and data.json keeps only the
 * id of that secret (`secretId`). When secret storage is unavailable the plugin
 * refuses to store a password at all — there is no fallback.
 */

import { Notice, PluginSettingTab, SecretComponent, Setting, type SecretStorage } from "obsidian";
import { discoverCalendars, type DiscoveredCalendar } from "./caldav";
import type LamPlugin from "./main";
import type { CalendarConfig, LamData } from "./types";

export const DEFAULT_SETTINGS: Omit<LamData, "cache"> = {
	serverUrl: "",
	username: "",
	secretId: "",
	calendars: [],
	refreshMinutes: 15,
	weekStartsMonday: true,
	showDone: false,
	overdueOnToday: true,
	excludedFolders: [],
};

const PALETTE = ["#4f7cff", "#e0533d", "#2f9e6f", "#b46bff", "#e0a93d", "#27a8b5", "#d95fa0"];

/**
 * A secret *reference*, not a password: secret ids are lowercase alphanumeric
 * with optional dashes, so a value that is not one is refused rather than
 * written into data.json.
 */
function looksLikeSecretId(value: string): boolean {
	return /^[a-z0-9][a-z0-9-]*$/.test(value);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export class LamSettingTab extends PluginSettingTab {
	private readonly plugin: LamPlugin;
	private discovered: DiscoveredCalendar[] = [];
	private warnedNoSecretStorage = false;

	constructor(plugin: LamPlugin) {
		super(plugin.app, plugin);
		this.plugin = plugin;
	}

	/** Secret storage, or null when this Obsidian build does not have it. */
	private secretStorage(): SecretStorage | null {
		const storage = (this.app as unknown as { secretStorage?: SecretStorage }).secretStorage;
		return storage && typeof storage.getSecret === "function" && typeof storage.setSecret === "function"
			? storage
			: null;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl).setName("CalDAV").setHeading();

		new Setting(containerEl)
			.setName("Server URL")
			.setDesc("Base URL of the CalDAV server, e.g. https://radicale.example.com — the username is appended to it.")
			.addText((text) =>
				text
					.setPlaceholder("https://radicale.example.com")
					.setValue(this.plugin.settings.serverUrl)
					.onChange(async (value) => {
						const next = value.trim();
						if (next === this.plugin.settings.serverUrl) return;
						this.plugin.settings.serverUrl = next;
						// A different server means every cached body is suspect.
						this.plugin.settings.cache = {};
						await this.plugin.saveSettings();
						this.plugin.refreshNow();
					}),
			);

		new Setting(containerEl)
			.setName("Username")
			.setDesc("The CalDAV account the calendars live under.")
			.addText((text) =>
				text.setValue(this.plugin.settings.username).onChange(async (value) => {
					this.plugin.settings.username = value.trim();
					await this.plugin.saveSettings();
				}),
			);

		this.renderPasswordSetting(containerEl);

		const discover = new Setting(containerEl)
			.setName("Calendars")
			.setDesc("Discover the calendars published by this account, then tick the ones to show.");
		discover.addButton((button) =>
			button
				.setButtonText("Discover calendars")
				.setCta()
				.onClick(async () => {
					button.setDisabled(true);
					button.setButtonText("Discovering…");
					try {
						const calendars = await discoverCalendars(
							this.plugin.settings.serverUrl,
							this.plugin.settings.username,
							this.plugin.getPassword() ?? "",
						);
						this.discovered = calendars;
						if (calendars.length === 0) new Notice("Làm: no calendars found under that account.");
						else new Notice(`Làm: found ${calendars.length} calendar(s).`);
					} catch (error) {
						this.discovered = [];
						new Notice(`Làm: discovery failed — ${errorMessage(error)}`);
					} finally {
						button.setDisabled(false);
						button.setButtonText("Discover calendars");
						this.display();
					}
				}),
		);

		this.renderCalendarList(containerEl);

		new Setting(containerEl).setName("View").setHeading();

		new Setting(containerEl)
			.setName("Refresh interval")
			.setDesc("How often to re-fetch the calendars while the view is open, in minutes.")
			.addSlider((slider) =>
				slider
					.setLimits(1, 120, 1)
					.setValue(this.plugin.settings.refreshMinutes)
					.setDynamicTooltip()
					.onChange(async (value) => {
						this.plugin.settings.refreshMinutes = value;
						await this.plugin.saveSettings();
						this.plugin.restartRefreshTimer();
					}),
			);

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

	private renderPasswordSetting(containerEl: HTMLElement): void {
		const setting = new Setting(containerEl).setName("Password");
		const storage = this.secretStorage();

		if (!storage) {
			// Refuse — and say so, rather than quietly keeping the password elsewhere.
			if (!this.warnedNoSecretStorage) {
				this.warnedNoSecretStorage = true;
				new Notice(
					"Làm: Obsidian's secret storage is unavailable here, so no CalDAV password can be saved. " +
						"Obsidian 1.11.4 or newer is required.",
				);
			}
			setting.setDesc(
				"Secret storage is unavailable in this Obsidian version (1.11.4 or newer is required). " +
					"Làm will not store a password anywhere else, so CalDAV cannot be used here.",
			);
			setting.addButton((button) =>
				button.setButtonText("Unavailable").setDisabled(true),
			);
			return;
		}

		setting.setDesc(
			"Kept in Obsidian's secret storage. data.json only records which secret to use, never the password.",
		);
		setting.addButton((button) =>
			button.setButtonText("Clear").onClick(async () => {
				this.plugin.settings.secretId = "";
				await this.plugin.saveSettings();
				this.display();
			}),
		);
		setting.addComponent((el) => {
			const component = new SecretComponent(this.app, el);
			component.setValue(this.plugin.settings.secretId);
			component.onChange(async (value) => {
				const id = value ?? "";
				if (id !== "" && !looksLikeSecretId(id)) {
					new Notice("Làm: that is not a secret reference, so nothing was saved.");
					return;
				}
				this.plugin.settings.secretId = id;
				await this.plugin.saveSettings();
				this.plugin.refreshNow();
			});
			return component;
		});
	}

	private renderCalendarList(containerEl: HTMLElement): void {
		const included = new Map(this.plugin.settings.calendars.map((calendar) => [calendar.path, calendar]));
		const rows: { path: string; name: string; color: string; components: string[] }[] =
			this.discovered.length > 0
				? this.discovered.map((calendar) => ({
						path: calendar.path,
						name: included.get(calendar.path)?.name || calendar.name,
						color: included.get(calendar.path)?.color || calendar.color || "",
						components: calendar.components,
					}))
				: this.plugin.settings.calendars.map((calendar) => ({
						path: calendar.path,
						name: calendar.name,
						color: calendar.color,
						components: [],
					}));

		if (rows.length === 0) {
			containerEl.createDiv({ cls: "lam-settings-hint", text: "No calendars yet — run Discover calendars." });
			return;
		}

		for (const row of rows) {
			const description =
				row.components.length > 0 ? `${row.path} · ${row.components.join(", ")}` : row.path;
			const setting = new Setting(containerEl).setName(row.name).setDesc(description);
			setting.setClass("lam-settings-calendar");
			setting.addToggle((toggle) =>
				toggle.setValue(included.has(row.path)).onChange(async (value) => {
					const calendars = this.plugin.settings.calendars.filter((item) => item.path !== row.path);
					if (value) calendars.push({ ...this.toConfig(row) });
					this.plugin.settings.calendars = calendars;
					await this.plugin.saveSettings();
					this.plugin.refreshNow();
					this.display();
				}),
			);
			if (included.has(row.path)) {
				setting.addText((text) =>
					text.setValue(row.name).onChange(async (value) => {
						const calendar = this.plugin.settings.calendars.find((item) => item.path === row.path);
						if (!calendar) return;
						calendar.name = value.trim() || calendar.path;
						await this.plugin.saveSettings();
						this.plugin.renderViews();
					}),
				);
				setting.addColorPicker((picker) =>
					picker.setValue(row.color || PALETTE[0]).onChange(async (value) => {
						const calendar = this.plugin.settings.calendars.find((item) => item.path === row.path);
						if (!calendar) return;
						calendar.color = value;
						await this.plugin.saveSettings();
						this.plugin.renderViews();
					}),
				);
			}
		}
	}

	private toConfig(row: { path: string; name: string; color: string; components: string[] }): CalendarConfig {
		const index = this.plugin.settings.calendars.length;
		return {
			path: row.path,
			name: row.name,
			color: row.color || PALETTE[index % PALETTE.length],
		};
	}
}
