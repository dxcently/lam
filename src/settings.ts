/**
 * Settings.
 *
 * One "Sources" group holding both kinds of calendar — the vault folder (the
 * default source, and the only one until a server is added) and any number of
 * OPTIONAL CalDAV servers — plus a "Tasks" group for how vault tasks are placed.
 *
 * The password is the one thing that must never land in data.json: it lives in
 * Obsidian's secret storage (`app.secretStorage`) and data.json keeps only the
 * name of that secret (`secretId`). When secret storage is unavailable the
 * plugin refuses to store a password at all — there is no fallback, and it says
 * so.
 */

import {
	Notice,
	PluginSettingTab,
	SecretComponent,
	Setting,
	type SecretStorage,
} from "obsidian";
import { discoverCalendars, type DiscoveredCalendar } from "./caldav";
import { calendarEntries, DEFAULT_CALENDAR_FOLDER, normalizeFolder } from "./icsFiles";
import type LamPlugin from "./main";
import { caldavKey, caldavKeyParts, caldavSettings, newServerId } from "./sources";
import type { CalDavServer, LamData } from "./types";

/** How often a newly added server is re-fetched, in minutes. */
export const DEFAULT_REFRESH_MINUTES = 15;

export const DEFAULT_SETTINGS: LamData = {
	calendarFolder: DEFAULT_CALENDAR_FOLDER,
	calendars: {},
	servers: [],
	cache: {},
	weekStartsMonday: true,
	showDone: false,
	overdueOnToday: true,
	excludedFolders: [],
};

const PALETTE = ["#4f7cff", "#e0533d", "#2f9e6f", "#b46bff", "#e0a93d", "#27a8b5", "#d95fa0"];

/**
 * A secret *reference*, not a password: secret names are lowercase alphanumeric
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
	/** What the last "Discover calendars" click found, per server id. */
	private readonly discovered = new Map<string, DiscoveredCalendar[]>();
	private warnedNoSecretStorage = false;

	constructor(plugin: LamPlugin) {
		super(plugin.app, plugin);
		this.plugin = plugin;
	}

	/** Secret storage, or null when this Obsidian build does not have it. */
	private secretStorage(): SecretStorage | null {
		return this.plugin.secretStorage();
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl).setName("Sources").setHeading();

		new Setting(containerEl)
			.setName("Calendar folder")
			.setDesc(
				"Vault folder holding the .ics files. Every .ics file directly in it is one calendar, " +
					"named after the file. Làm never edits them and makes no network requests for them.",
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

		this.renderServers(containerEl);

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
				// Server calendars keep their own colours: only vault keys are reset.
				const kept = caldavSettings(this.plugin.settings.calendars);
				this.plugin.settings.calendars = { ...kept };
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

	/* ---------------- CalDAV servers ---------------- */

	/**
	 * The optional second source. A server block is a connection (URL, account,
	 * password, owner, interval) plus the calendars found on it; with no block
	 * here Làm makes no network requests at all.
	 */
	private renderServers(containerEl: HTMLElement): void {
		new Setting(containerEl)
			.setName("CalDAV servers")
			.setDesc(
				"Optional. A server is asked for its calendars with PROPFIND and for events with REPORT, " +
					"always through Obsidian's own requestUrl. With no server added, nothing is fetched.",
			)
			.setHeading();

		const servers = this.plugin.settings.servers;
		if (servers.length === 0) {
			containerEl.createDiv({
				cls: "lam-settings-hint",
				text: "No server added. Làm shows the vault's .ics files and makes no network requests.",
			});
		}

		for (const server of servers) this.renderServer(containerEl, server);

		new Setting(containerEl)
			.setName("New server")
			.setDesc("Add an empty server above the button; fill in its URL, account and password.")
			.addButton((button) =>
				button
					.setButtonText("Add server")
					.setCta()
					.onClick(async () => {
						const id = newServerId(this.plugin.settings.servers);
						this.plugin.settings.servers.push({
							id,
							name: `Server ${this.plugin.settings.servers.length + 1}`,
							url: "",
							username: "",
							owner: "",
							secretId: "",
							refreshMinutes: DEFAULT_REFRESH_MINUTES,
						});
						await this.plugin.saveSettings();
						this.display();
					}),
			);
	}

	private renderServer(containerEl: HTMLElement, server: CalDavServer): void {
		const block = containerEl.createDiv({ cls: "lam-settings-server" });
		block.createEl("h3", { text: server.name || server.url });

		new Setting(block)
			.setName("Name")
			.addText((text) =>
				text.setValue(server.name).onChange(async (value) => {
					const next = value.trim();
					if (next === server.name) return;
					server.name = next;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(block)
			.setName("Base URL")
			.setDesc("e.g. https://radicale.example.com — the owner's path is appended to it.")
			.addText((text) =>
				text
					.setPlaceholder("https://radicale.example.com")
					.setValue(server.url)
					.onChange(async (value) => {
						const next = value.trim();
						if (next === server.url) return;
						server.url = next;
						// A different server means every cached body is suspect.
						this.forgetServerCalendars(server, false);
						await this.plugin.saveSettings();
					}),
			);

		new Setting(block)
			.setName("Username")
			.setDesc("The account used to log in.")
			.addText((text) =>
				text.setValue(server.username).onChange(async (value) => {
					const next = value.trim();
					if (next === server.username) return;
					server.username = next;
					await this.plugin.saveSettings();
				}),
			);

		this.renderPassword(block, server);

		new Setting(block)
			.setName("Calendar owner")
			.setDesc(
				"Optional. The principal whose calendars are listed, when it is not the account you log in " +
					"with — logging in as magi to read khoa's calendars means owner `khoa`. Empty: the username.",
			)
			.addText((text) =>
				text
					.setPlaceholder("same as username")
					.setValue(server.owner)
					.onChange(async (value) => {
						const next = value.trim();
						if (next === server.owner) return;
						server.owner = next;
						this.forgetServerCalendars(server, false);
						await this.plugin.saveSettings();
					}),
			);

		new Setting(block)
			.setName("Refresh interval")
			.setDesc("How often this server is re-fetched, in minutes.")
			.addSlider((slider) =>
				slider
					.setLimits(1, 120, 1)
					.setValue(server.refreshMinutes)
					.setDynamicTooltip()
					.onChange(async (value) => {
						server.refreshMinutes = Math.max(1, Math.round(value));
						await this.plugin.saveSettings();
					}),
			);

		this.renderDiscovery(block, server);

		new Setting(block)
			.setName("Remove server")
			.setDesc("Drops the server and its calendars. The password is left in Obsidian's secret storage.")
			.addButton((button) =>
				button
					.setButtonText("Remove")
					.setWarning()
					.onClick(async () => {
						this.forgetServerCalendars(server, true);
						this.plugin.settings.servers = this.plugin.settings.servers.filter(
							(item) => item.id !== server.id,
						);
						this.discovered.delete(server.id);
						await this.plugin.saveSettings();
						this.plugin.renderViews();
						this.display();
					}),
			);
	}

	/**
	 * The password row. There is deliberately no fallback: without secret
	 * storage the field is disabled and a notice says why, rather than writing a
	 * password into data.json.
	 */
	private renderPassword(block: HTMLElement, server: CalDavServer): void {
		const setting = new Setting(block).setName("Password");
		const storage = this.secretStorage();

		if (!storage) {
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
			setting.addButton((button) => button.setButtonText("Unavailable").setDisabled(true));
			return;
		}

		setting.setDesc(
			"Kept in Obsidian's secret storage. data.json only records which secret to use, never the password.",
		);
		setting.addComponent((el) => {
			const component = new SecretComponent(this.app, el);
			component.setValue(server.secretId);
			component.onChange(async (value) => {
				const id = value ?? "";
				if (id !== "" && !looksLikeSecretId(id)) {
					new Notice("Làm: that is not a secret reference, so nothing was saved.");
					return;
				}
				if (id === server.secretId) return;
				server.secretId = id;
				await this.plugin.saveSettings();
				await this.plugin.refreshCalendars();
			});
			return component;
		});
	}

	/** "Discover calendars" plus the calendars it found, ticked or not. */
	private renderDiscovery(block: HTMLElement, server: CalDavServer): void {
		const found = this.discovered.get(server.id) ?? [];
		const setting = new Setting(block)
			.setName("Calendars")
			.setDesc("Discover the collections published under this principal, then tick the ones to show.");
		setting.addButton((button) =>
			button
				.setButtonText("Discover calendars")
				.setCta()
				.onClick(async () => {
					button.setDisabled(true);
					button.setButtonText("Discovering…");
					try {
						const calendars = await discoverCalendars(
							server.url,
							server.username,
							this.plugin.serverPassword(server) ?? "",
							server.owner,
						);
						this.discovered.set(server.id, calendars);
						new Notice(
							calendars.length === 0
								? "Làm: no calendars found under that principal."
								: `Làm: found ${calendars.length} calendar(s).`,
						);
					} catch (error) {
						this.discovered.delete(server.id);
						new Notice(`Làm: discovery failed — ${errorMessage(error)}`);
					} finally {
						button.setDisabled(false);
						button.setButtonText("Discover calendars");
						this.display();
					}
				}),
		);

		const rows = this.calendarRows(server, found);
		if (rows.length === 0) {
			block.createDiv({
				cls: "lam-settings-hint",
				text: "No calendars yet — run Discover calendars.",
			});
			return;
		}

		for (const row of rows) {
			const key = caldavKey(server.id, row.path);
			const known = this.plugin.settings.calendars[key];
			const rowSetting = new Setting(block)
				.setName(row.name)
				.setDesc(`${row.path}${row.components.length > 0 ? ` · ${row.components.join(", ")}` : ""}`);
			rowSetting.setClass("lam-settings-calendar");

			rowSetting.addToggle((toggle) =>
				toggle
					.setTooltip("Show this calendar")
					.setValue(!!known && known.show)
					.onChange(async (value) => {
						if (value) {
							this.plugin.settings.calendars[key] = {
								color: known?.color || row.color || this.nextPaletteColor(),
								show: true,
								name: row.name,
							};
						} else {
							delete this.plugin.settings.calendars[key];
							delete this.plugin.settings.cache[key];
						}
						await this.plugin.saveSettings();
						await this.plugin.refreshCalendars();
						this.display();
					}),
			);

			if (!known) continue;

			rowSetting.addColorPicker((picker) =>
				picker.setValue(known.color).onChange(async (value) => {
					const calendar = this.plugin.settings.calendars[key];
					if (!calendar) return;
					calendar.color = value;
					await this.plugin.saveSettings();
					this.plugin.renderViews();
				}),
			);
		}
	}

	/**
	 * What this server should list: the collections it just discovered, unioned
	 * with the ones already ticked (so a closed settings tab does not hide a
	 * calendar that is still on the agenda).
	 */
	private calendarRows(
		server: CalDavServer,
		found: readonly DiscoveredCalendar[],
	): { path: string; name: string; color: string; components: string[] }[] {
		const rows = new Map<string, { path: string; name: string; color: string; components: string[] }>();
		for (const calendar of found) {
			rows.set(calendar.path, {
				path: calendar.path,
				name: calendar.name,
				color: calendar.color,
				components: calendar.components,
			});
		}
		for (const [key, value] of Object.entries(this.plugin.settings.calendars)) {
			const parts = caldavKeyParts(key);
			if (!parts || parts.serverId !== server.id) continue;
			const path = parts.path;
			if (rows.has(path)) continue;
			rows.set(path, {
				path,
				name: value.name || path.replace(/\/+$/, "").split("/").pop() || path,
				color: value.color,
				components: [],
			});
		}
		return Array.from(rows.values()).sort((a, b) => a.name.localeCompare(b.name));
	}

	/** A palette colour no configured calendar is using yet. */
	private nextPaletteColor(): string {
		const used = new Set(Object.values(this.plugin.settings.calendars).map((calendar) => calendar.color));
		for (const color of PALETTE) if (!used.has(color)) return color;
		return PALETTE[Object.keys(this.plugin.settings.calendars).length % PALETTE.length];
	}

	/**
	 * Drop this server's calendars (and their cached occurrences) — used when the
	 * server is removed, and when its URL or owner changes so the cache cannot be
	 * trusted. With `withCalendars: false` the ticked calendars stay configured
	 * but their cache is cleared, ready for the next fetch.
	 */
	private forgetServerCalendars(server: CalDavServer, withCalendars: boolean): void {
		for (const key of Object.keys(this.plugin.settings.calendars)) {
			const parts = caldavKeyParts(key);
			if (!parts || parts.serverId !== server.id) continue;
			if (withCalendars) delete this.plugin.settings.calendars[key];
			delete this.plugin.settings.cache[key];
		}
	}
}
